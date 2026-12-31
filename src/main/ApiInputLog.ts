import { createHash } from 'crypto'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'fs'
import path from 'path'
import type { ChatAgent, ConversationTurn } from '../shared/conversation'

/**
 * What the Control API typed into each session (fb-1128 efa3932b) — so the Chat can tell a message another session
 * sent (`clim send`, `send_input`, an `open_session` prompt) from one the person typed. The agent's own record has no
 * such mark: both are plain user turns. Kept per session, newest last:
 *
 *  - only a hash of the words (normalised), when, and who sent it (the caller session's id and name, the client) —
 *    never the words themselves; the file is 0600 in userData
 *  - at most MAX_PER_SESSION entries a session; a closed session's entries go with it (forget)
 *
 * The person's own paths — Chat send, the phone, the inbox Reply (ControlApiService.typeForChat) — are not recorded.
 */

export interface ApiInputEntry {
    windowNotice?: true
    /** the words' hash (inputHash) */
    h: string
    literalHash?: string
    claudeHash?: string
    claudeNoTabsHash?: string
    photoHash?: string
    /** when it was typed (ms) */
    at: number
    /** the session that sent it (X-Caller-Session), and its name then */
    from?: string
    fromName?: string
    /** X-Client-Name / the MCP client, `autocron` for a scheduled run */
    client?: string
}

export interface ApiInputOrigin {
    windowNotice?: true
    callerId?: string
    callerName?: string
    client?: string
}

interface Saved {
    version: 1
    sessions: Record<string, ApiInputEntry[]>
}

export const MAX_PER_SESSION = 200
/**
 * A message typed while the agent works is written to its record when the agent takes it — minutes later in a long
 * turn. Past this an entry no longer matches: an entry whose words the record changed would otherwise wait forever
 * and take a later message the person typed with the same words.
 */
export const MATCH_WINDOW_MS = 6 * 60 * 60 * 1000
/**
 * The agent records a prompt while it is typed, on this same machine's clock: a little slack only. A wide one lets an
 * entry take the person's identical turn written just before it (review r2 #3: 10 s swapped the labels).
 */
export const CLOCK_SKEW_MS = 2_000
const SAVE_DELAY_MS = 500

function wordForms(text: string) {
    const legacyWords = text.replace(/\s+/g, ' ').trim()
    const literal = legacyWords.normalize('NFC')
    const continuation = literal.length > 1 && literal.endsWith('\\') && !literal.endsWith('\\\\')
    const words = continuation ? literal.slice(0, -1).trimEnd() : literal
    return { legacyWords, literal, words }
}

export function normaliseWords(text: string): string {
    return wordForms(text).words
}

function escapeClaudeTags(text: string): string {
    return text.replace(/<(?!\\)(?=\s*\/?\s*\\?pasted[-_]content(?![\w-]))/gi, '<\\')
}

/**
 * Whether an API typing is a message to remember (review r2 #2): words, submitted with Enter, and taken out of the input
 * box. Not text left in the box (`submitted: false` — the person may change or send it), not `force` (typed into a
 * question or menu, which is no prompt). Either would wait as an entry and take the person's same words later.
 */
export function isApiMessage(input: { text?: string; submit?: boolean; force?: boolean }, submitted: boolean): boolean {
    return Boolean(input.text?.trim()) && input.submit !== false && input.force !== true && submitted
}

function hashWords(words: string): string {
    return createHash('sha256').update(words).digest('hex').slice(0, 32)
}

export function inputHash(text: string): string {
    return hashWords(normaliseWords(text))
}

export function isInputPhotoPath(value: string): boolean {
    return /^\/(?!\/)[^\r\n\0<>"]+\.(?:png|jpe?g|gif|webp)$/i.test(value)
}

export function inputPhotoPathHash(value: string): string | undefined {
    if (isInputPhotoPath(value)) return hashWords(value.normalize('NFC'))
}

function photoHash(text: string, recordedPaths: readonly string[] = []): string | undefined {
    const paths = [...recordedPaths]
    const remaining = text.split(/\r?\n/).filter(line => {
        const hash = inputPhotoPathHash(line.trim())
        if (hash) paths.push(hash)
        return !hash
    })
    if (paths.length === 0) return
    return hashWords(JSON.stringify([wordForms(remaining.join('\n')).literal, paths]))
}

function recordedPhotoHash(turn: ConversationTurn): string | undefined {
    const paths = turn.inputImageHashes
    if (!paths?.length || turn.parts.some(part => part.kind !== 'image' && part.kind !== 'text')) return
    const text = turnWords(turn).trimStart()
    const markers = /^(?:\[Image #\d+\]\s*)+/.exec(text)?.[0]
    if (markers && markers.match(/\[Image #\d+\]/g)?.length !== paths.length) return
    return photoHash(markers ? text.slice(markers.length) : text, paths)
}

function photoRecordedAfter(sent: number, recorded: number): boolean {
    return sent <= recorded && recorded - sent <= CLOCK_SKEW_MS
}

const MIN_CLAUDE_CHUNK_BYTES = 1000

export function claudeSplitHash(raw: string, visible: string): string | undefined {
    if (!raw.startsWith('\n\n<pasted_content ') || raw === visible) return
    const firstEnd = raw.indexOf('\n</pasted_content ')
    if (firstEnd < 0 || Buffer.byteLength(raw.slice(raw.indexOf('>\n') + 2, firstEnd)) < MIN_CLAUDE_CHUNK_BYTES) return
    const joined = raw.replace(/\n\n<pasted_content id="([\w-]{1,64})">\n([\s\S]*?)\n<\/pasted_content id="\1">\n(?:\n(?!\n))?/g, '$2')
    if (joined === raw || joined === visible || joined.includes('<pasted_content ')) return
    const { literal } = wordForms(joined)
    if (literal === wordForms(visible).literal) return
    return hashWords(literal)
}

const TURN_HASH_CACHE_MAX = 20_000
const MAX_CACHED_WORDS_LENGTH = 128
const turnHashes = new Map<string, string[]>()
let hashesComputed = 0
/** How many turn hashes were computed (tests: a turn outside every entry's window is not hashed). */
export function turnHashCount(): number {
    return hashesComputed
}
function hashesForTurn(turn: ConversationTurn): string[] | null {
    const words = turnWords(turn)
    if (!words.trim()) return null
    const cacheable = words.length <= MAX_CACHED_WORDS_LENGTH
    const cached = cacheable ? turnHashes.get(words) : undefined
    if (cached !== undefined) return cached
    const { literal, legacyWords } = wordForms(words)
    const hashes = [hashWords(literal)]
    if (literal !== legacyWords) hashes.push(hashWords(legacyWords))
    hashesComputed += hashes.length
    if (cacheable) {
        if (turnHashes.size >= TURN_HASH_CACHE_MAX) turnHashes.clear()
        turnHashes.set(words, hashes)
    }
    return hashes
}

/**
 * A paste Claude Code recorded whole: `\n\n<pasted_content id="d93e">\n<the words>\n</pasted_content id="d93e">\n` (measured
 * 2.1.332, a 31-line `clim send`; the id 4 hex, the same on both tags). The parser's unwrapPastes already takes the words
 * out; this is the same rule here, so a record that reaches the matcher wrapped still matches. Only a wrapper around the
 * whole text — words the person typed around a paste are the person's message.
 */
const WHOLE_PASTE = /^\s*<pasted_content id="([0-9a-f]{1,64})">\r?\n([\s\S]*?)\r?\n<\/pasted_content id="\1">\s*$/

/** The person's seat words of a user turn: its text parts (the «stopped» marker is no one's message). */
function turnWords(turn: ConversationTurn): string {
    const words = turn.parts
        .flatMap((part) => (part.kind === 'text' && !/^\[Request interrupted by user(?: for tool use)?\]$/.test(part.text.trim()) ? [part.text] : []))
        .join('\n\n')
    return WHOLE_PASTE.exec(words)?.[2] ?? words
}

/**
 * Marks the user turns the API typed: each entry, in the order sent, takes the first user turn with the same words
 * written after it (within MATCH_WINDOW_MS); a turn takes one entry at most. Unmatched turns are the person's. The
 * turns given are not changed — a marked turn is a copy with `via`.
 */
export function markApiTurns(
    turns: ConversationTurn[],
    entries: readonly ApiInputEntry[],
    nameOf: (sessionId: string) => string | undefined = () => undefined,
    agent?: ChatAgent
): ConversationTurn[] {
    if (entries.length === 0) return turns
    const pending = [...entries].sort((a, b) => a.at - b.at)
    // the entries of each hash, oldest first: a turn looks only at its own words' entries
    const byHash = new Map<string, number[]>()
    function indexHash(hash: string, at: number): void {
        const indices = byHash.get(hash)
        if (indices) indices.push(at)
        else byHash.set(hash, [at])
    }
    pending.forEach((entry, at) => {
        if (agent === 'claude' || !entry.literalHash) indexHash(entry.h, at)
        if (entry.literalHash) indexHash(entry.literalHash, at)
        if (agent === 'claude') {
            if (entry.claudeHash) indexHash(entry.claudeHash, at)
            if (entry.claudeNoTabsHash) indexHash(entry.claudeNoTabsHash, at)
        }
    })
    const used = new Set<number>()
    // a turn no entry could take is not hashed at all: before the oldest send, or past the newest send's window
    const earliest = pending[0].at - CLOCK_SKEW_MS
    const latest = pending[pending.length - 1].at + MATCH_WINDOW_MS
    const photos = agent === 'claude' && pending.some(entry => entry.photoHash)
        ? turns.map(turn => turn.role === 'user' ? recordedPhotoHash(turn) : undefined) : []
    let out: ConversationTurn[] | null = null
    for (let index = 0; index < turns.length; index++) {
        const turn = turns[index]
        if (turn.role !== 'user' || turn.ts === null || used.size === pending.length) continue
        const ts = Date.parse(turn.ts)
        if (!Number.isFinite(ts) || ts < earliest || ts > latest) continue
        const photoTurn = agent === 'claude' && (turn.inputImageHashes !== undefined || turn.parts.some(part => part.kind === 'image'))
        const hashes = photoTurn ? [] : hashesForTurn(turn)
        if (!hashes) continue
        let match: number | undefined
        if (photoTurn) {
            const hash = photos[index]
            if (!hash) continue
            const eligible = pending.filter(entry => entry.photoHash === hash && photoRecordedAfter(entry.at, ts))
            if (eligible.length !== 1) continue
            if (photos.some((other, i) => i !== index && other === hash && photoRecordedAfter(eligible[0].at, Date.parse(turns[i].ts ?? '')))) continue
            match = pending.indexOf(eligible[0])
        }
        const candidateFor = (hash: string) => byHash.get(hash)?.find((at) =>
            !used.has(at) && pending[at].at <= ts + CLOCK_SKEW_MS && ts - pending[at].at <= MATCH_WINDOW_MS)
        for (const hash of hashes) {
            const candidate = candidateFor(hash)
            if (candidate !== undefined && (match === undefined || candidate < match)) match = candidate
        }
        if (match === undefined && agent === 'claude' && turn.parts.length === 1) {
            const part = turn.parts[0]
            if (part.kind === 'text' && part.claudeSplitHash) {
                match = candidateFor(part.claudeSplitHash)
            }
        }
        if (match === undefined || used.has(match)) continue
        used.add(match)
        const entry = pending[match]
        const from = (entry.from && nameOf(entry.from)) || entry.fromName
        out ??= turns.slice()
        out[index] = { ...turn, via: { kind: 'api', ...(from ? { from } : {}), ...(entry.client ? { client: entry.client } : {}) } }
    }
    return out ?? turns
}

/** Stored or sent entries, every field checked: a wrong value would reach the Chat's label (an object there breaks the view). */
export function readApiInputEntries(value: unknown): ApiInputEntry[] {
    if (!Array.isArray(value)) return []
    const optionalText = (field: unknown): boolean => field === undefined || typeof field === 'string'
    return value.filter((entry): entry is ApiInputEntry =>
        typeof entry?.h === 'string' && typeof entry?.at === 'number' && Number.isFinite(entry.at) &&
        optionalText(entry.literalHash) && optionalText(entry.claudeHash) && optionalText(entry.claudeNoTabsHash) &&
        (entry.photoHash === undefined || (typeof entry.photoHash === 'string' && /^[0-9a-f]{32}$/.test(entry.photoHash))) &&
        optionalText(entry.from) && optionalText(entry.fromName) && optionalText(entry.client)).slice(-MAX_PER_SESSION)
}

const HASH_FIELDS = ['h', 'literalHash', 'claudeHash', 'claudeNoTabsHash'] as const
const INPUT_FIELDS = new Set([...HASH_FIELDS, 'at', 'from', 'fromName', 'client'])

export function readSharedApiInput(value: unknown): ApiInputEntry | null {
    const [entry] = readApiInputEntries([value])
    if (!entry || !Number.isSafeInteger(entry.at) || entry.at <= 0) return null
    if (Object.keys(entry).some(key => !INPUT_FIELDS.has(key))) return null
    if (HASH_FIELDS.some(key => entry[key] !== undefined && !/^[0-9a-f]{32}$/.test(entry[key]))) return null
    if (entry.from !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(entry.from)) return null
    if ((entry.fromName?.length ?? 0) > 120 || (entry.client?.length ?? 0) > 60) return null
    return entry
}

function inputKey(entry: ApiInputEntry): string {
    return JSON.stringify([entry.at, entry.from, entry.client, ...HASH_FIELDS.map(key => entry[key])])
}

export class ApiInputLog {
    private readonly sessions = new Map<string, ApiInputEntry[]>()
    private saveTimer: NodeJS.Timeout | null = null

    /** `file`: where the entries are kept across restarts; null keeps them in memory (tests). */
    constructor(private readonly file: string | null, private readonly now: () => number = Date.now) {
        if (!file) return
        try {
            const saved = JSON.parse(readFileSync(file, 'utf8')) as Saved
            if (saved?.version !== 1 || typeof saved.sessions !== 'object' || saved.sessions === null) return
            for (const [sessionId, list] of Object.entries(saved.sessions)) {
                const entries = readApiInputEntries(list)
                if (entries.length > 0) this.sessions.set(sessionId, entries)
            }
        } catch {
            // no file yet, or one that cannot be read: start empty
        }
    }

    /** The API typed `text` into a session (and pressed Enter), starting at `at`. Empty words are no message. */
    note(sessionId: string, text: string, origin: ApiInputOrigin = {}, at: number = this.now()): ApiInputEntry | undefined {
        const { literal, words } = wordForms(text)
        if (!words) return
        const claudeWords = escapeClaudeTags(words)
        // Claude Code can drop tabs before checking tag boundaries in a single line (W29 N13).
        const noTabs = text.includes('\t') && !text.includes('\n')
            ? escapeClaudeTags(normaliseWords(text.replace(/\t/g, '')))
            : claudeWords
        const pictured = photoHash(text)
        const entry: ApiInputEntry = {
            ...(origin.windowNotice ? { windowNotice: true } : {}),
            h: hashWords(words),
            ...(pictured ? { photoHash: pictured } : {}),
            ...(words !== literal ? { literalHash: hashWords(literal) } : {}),
            ...(claudeWords !== words ? { claudeHash: hashWords(claudeWords) } : {}),
            ...(noTabs !== claudeWords && noTabs !== words ? { claudeNoTabsHash: hashWords(noTabs) } : {}),
            at,
            ...(origin.callerId && origin.callerId !== sessionId ? { from: origin.callerId } : {}),
            ...(origin.callerName && origin.callerId !== sessionId ? { fromName: origin.callerName.slice(0, 120) } : {}),
            ...(origin.client ? { client: origin.client.slice(0, 60) } : {})
        }
        this.append(sessionId, entry)
        return entry
    }

    receive(sessionId: string, entry: ApiInputEntry): boolean {
        const list = this.entries(sessionId)
        const key = inputKey(entry)
        if (list.some(other => inputKey(other) === key)) return false
        if (list.length >= MAX_PER_SESSION && entry.at < list[0].at) return false
        this.append(sessionId, entry)
        return true
    }

    private append(sessionId: string, entry: ApiInputEntry): void {
        const list = this.sessions.get(sessionId) ?? []
        list.push(entry)
        if (list.length > 1 && list[list.length - 2].at > entry.at) list.sort((a, b) => a.at - b.at)
        if (list.length > MAX_PER_SESSION) list.splice(0, list.length - MAX_PER_SESSION)
        this.sessions.set(sessionId, list)
        this.scheduleSave()
    }

    entries(sessionId: string): readonly ApiInputEntry[] {
        return this.sessions.get(sessionId) ?? []
    }

    /** The session's turns with the API's marked (markApiTurns); the same array when it has no entries. `hostEntries`: what the Mac it runs on noted. */
    mark(sessionId: string, turns: ConversationTurn[], nameOf?: (sessionId: string) => string | undefined, agent?: ChatAgent, hostEntries: readonly ApiInputEntry[] = []): ConversationTurn[] {
        const local = this.entries(sessionId)
        if (!hostEntries.length || !local.length) return markApiTurns(turns, local.length ? local : hostEntries, nameOf, agent)
        const here = new Set(local.map(inputKey))
        return markApiTurns(turns, [...local, ...hostEntries.filter(entry => !here.has(inputKey(entry)))], nameOf, agent)
    }

    /** The session is gone for good. */
    forget(sessionId: string): void {
        if (this.sessions.delete(sessionId)) this.scheduleSave()
    }

    /** Keep only these sessions (app start: sessions closed while the app was not running). */
    prune(liveIds: Iterable<string>): void {
        const live = new Set(liveIds)
        let changed = false
        for (const id of [...this.sessions.keys()]) {
            if (!live.has(id)) {
                this.sessions.delete(id)
                changed = true
            }
        }
        if (changed) this.scheduleSave()
    }

    /** Writes now (app quit); a pending timer is dropped. */
    flush(): void {
        if (this.saveTimer) clearTimeout(this.saveTimer)
        this.saveTimer = null
        if (!this.file) return
        const saved: Saved = { version: 1, sessions: Object.fromEntries(this.sessions) }
        try {
            mkdirSync(path.dirname(this.file), { recursive: true })
            // a crash mid-write leaves the old file whole: write beside it, then swap
            const temp = `${this.file}.tmp`
            writeFileSync(temp, JSON.stringify(saved), { mode: 0o600 })
            renameSync(temp, this.file)
        } catch (error) {
            console.error('[api-inputs] save failed', error)
        }
    }

    private scheduleSave(): void {
        if (!this.file || this.saveTimer) return
        this.saveTimer = setTimeout(() => this.flush(), SAVE_DELAY_MS)
        this.saveTimer.unref?.()
    }
}
