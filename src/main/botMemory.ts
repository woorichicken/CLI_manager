import { execFileSync } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import {
    appendFileSync,
    closeSync,
    constants as fsConstants,
    fstatSync,
    linkSync,
    lstatSync,
    mkdirSync,
    openSync,
    readFileSync,
    readSync,
    renameSync,
    rmSync,
    writeFileSync
} from 'fs'
import { join } from 'path'
import { BOT_MEMORY_FILE } from '../shared/bots'
import {
    BOT_MEMORY_ARCHIVE_FILE,
    BOT_TIDY_APPLIED_FOLDER,
    BOT_TIDY_DRAFT_FILE,
    BOT_TIDY_DRAFT_MAX_BYTES,
    BOT_TIDY_FOLDER,
    BOT_TIDY_HISTORY_FOLDER,
    BOT_TIDY_LOCK_STALE_MS,
    BOT_TIDY_LOG_FILE,
    botTidyPrompt,
    checkBotTidyDraft,
    countMemoryLines,
    readBotTidyDraft,
    sameDraftPrint,
    type BotMemoryView,
    type BotTidyDraftPrint,
    type BotTidyDraft,
    type BotTidyPlan,
    type BotTidyRefusal,
    type BotTidyRetired
} from '../shared/botMemoryTidy'
import { ControlApiError } from './ControlApiService'
import { entryExists, isPlainDirectory, isPlainFile } from './botHomes'
import { maskSecretLines } from './maskSecrets'

const PRIVATE_DIR_MODE = 0o700
const PRIVATE_FILE_MODE = 0o600
/** The tail of log.jsonl read for the memory view, Undo and the re-add guard. */
const LOG_READ_MAX_BYTES = 1_000_000
const ARCHIVE_HEADING = '# Archive'

export interface BotTidyResult {
    dry: boolean
    applied: boolean
    /** The tidy-up's id (its history file is `history/<id>.md`); absent on a dry run. */
    id?: string
    linesBefore: number
    linesAfter: number
    kept: number
    merged: { groups: number; lines: number }
    retired: string[]
    added: string[]
    /** Lines without a date that got one where they stand. */
    dated: number
    /** Lines moved into the owner section. */
    owned: number
    warnings: string[]
    /** Where the draft came from: the request, or the home's draft.json. */
    draftFrom: 'request' | 'file'
}

export interface BotUndoResult {
    undone: string
    lines: number
}

interface ApplyEntry {
    kind: 'apply'
    id: string
    at: number
    kept: number
    retired: string[]
    /** The lines merges took out — the re-add guard reads them too. */
    mergedAway: string[]
    added: number
    /** Lines dated where they stood and lines moved to the owner section (absent before 12-21). */
    dated?: number
    owned?: number
    linesBefore: number
    linesAfter: number
    history: string
    after: string
    /** Where the tidy-up's lines sit in memory/archive.md: Undo takes them out only while that stretch is unchanged. */
    archive: { existed: boolean; start: number; appended: string; prefix: string }
}
interface UndoEntry {
    kind: 'undo'
    id: string
    at: number
}
interface RefusedEntry {
    kind: 'refused'
    at: number
    code: string
    message: string
}
type LogEntry = ApplyEntry | UndoEntry | RefusedEntry

const TIDY_ID = /^\d{8}T\d{6}Z-[0-9a-f]{6}$/

const sha = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex')

export function refusedHere(path: string): ControlApiError {
    return new ControlApiError(409, 'not_plain', `${path} is a link or not a plain file/folder — a bot's memory is never read or written through one.`)
}

/** Each folder of `rel` under the home, a plain folder (made 0700 when `create`); a link anywhere is refused. */
export function homeFolder(home: string, rel: string, create: boolean): string {
    let path = home
    if (!isPlainDirectory(path)) throw refusedHere(path)
    for (const part of rel.split('/').filter(Boolean)) {
        path = join(path, part)
        if (!entryExists(path)) {
            if (!create) return path
            mkdirSync(path, { mode: PRIVATE_DIR_MODE })
        }
        if (!isPlainDirectory(path)) throw refusedHere(path)
    }
    return path
}

function parentOf(rel: string): string {
    return rel.split('/').slice(0, -1).join('/')
}

/** A home file as it is, null when it is not there. A link, or a file under a link, is refused. */
function readHomeBytes(home: string, rel: string, maxBytes?: number): Buffer | null {
    homeFolder(home, parentOf(rel), false)
    const path = join(home, rel)
    if (!entryExists(path)) return null
    if (!isPlainFile(path)) throw refusedHere(path)
    if (maxBytes !== undefined && lstatSync(path).size > maxBytes) {
        throw new ControlApiError(400, 'bad_draft', `${rel} is larger than ${maxBytes} bytes.`)
    }
    return readFileSync(path)
}

function readHomeFile(home: string, rel: string, maxBytes?: number): string | null {
    return readHomeBytes(home, rel, maxBytes)?.toString('utf-8') ?? null
}

/**
 * The text of a file that is about to be written again, null when it is not there. Refused when its bytes are not that
 * text's: what cannot be read as UTF-8 would be replaced for good, in the copy kept for Undo as well. Its owner may have
 * to say what the characters were, and a refusal is told to the bot too: it says who is to act.
 */
function readToRewrite(home: string, rel: string): string | null {
    const bytes = readHomeBytes(home, rel)
    if (bytes === null) return null
    const text = bytes.toString('utf-8')
    if (Buffer.from(text, 'utf-8').equals(bytes)) return text
    throw new ControlApiError(409, 'not_editable', `${rel} is not plain UTF-8 text — writing it again would break the characters that cannot be read, so nothing was written. Its owner has to save it as UTF-8 in an editor; the bot leaves it as it is.`)
}

/** By its bytes: two files with different characters that cannot be read decode to the same text. */
function stillIs(home: string, rel: string, text: string | null): boolean {
    const bytes = readHomeBytes(home, rel)
    return bytes === null || text === null ? bytes === null && text === null : bytes.equals(Buffer.from(text, 'utf-8'))
}

/** Writes beside the file under a new name and renames it over — a link there is replaced, never written through. */
function writeHomeFile(home: string, rel: string, body: string, mode = PRIVATE_FILE_MODE): void {
    const folder = homeFolder(home, parentOf(rel), true)
    const path = join(home, rel)
    if (entryExists(path) && !isPlainFile(path)) throw refusedHere(path)
    const keepMode = entryExists(path) ? lstatSync(path).mode & 0o777 : mode
    const temp = join(folder, `.tidy-${randomBytes(6).toString('hex')}.tmp`)
    try {
        writeFileSync(temp, body, { mode: keepMode, flag: 'wx' })
        renameSync(temp, path)
    } finally {
        rmSync(temp, { force: true })
    }
}

function readLogTail(home: string): string {
    homeFolder(home, parentOf(BOT_TIDY_LOG_FILE), false)
    const path = join(home, BOT_TIDY_LOG_FILE)
    if (!entryExists(path)) return ''
    if (!isPlainFile(path)) throw refusedHere(path)
    const fd = openSync(path, 'r')
    try {
        const size = fstatSync(fd).size
        const length = Math.min(size, LOG_READ_MAX_BYTES)
        const buffer = Buffer.alloc(length)
        readSync(fd, buffer, 0, length, size - length)
        const text = buffer.toString('utf-8')
        return size > length ? text.slice(text.indexOf('\n') + 1) : text
    } finally {
        closeSync(fd)
    }
}

function readLog(home: string): LogEntry[] {
    const entries: LogEntry[] = []
    for (const line of readLogTail(home).split('\n')) {
        if (!line.trim()) continue
        try {
            const entry = JSON.parse(line) as LogEntry
            if (entry && (entry.kind === 'apply' || entry.kind === 'undo' || entry.kind === 'refused') && typeof entry.at === 'number') entries.push(entry)
        } catch {
            continue
        }
    }
    return entries
}

function appendLog(home: string, entry: LogEntry): void {
    homeFolder(home, parentOf(BOT_TIDY_LOG_FILE), true)
    const path = join(home, BOT_TIDY_LOG_FILE)
    if (entryExists(path) && !isPlainFile(path)) throw refusedHere(path)
    appendFileSync(path, `${JSON.stringify(entry)}\n`, { mode: PRIVATE_FILE_MODE })
}

/** The tidy-up Undo would revert: the newest apply, when no undo came after it. */
function undoable(entries: LogEntry[]): ApplyEntry | null {
    const last = [...entries].reverse().find((entry) => entry.kind !== 'refused')
    return last?.kind === 'apply' && TIDY_ID.test(last.id) && last.history === `${BOT_TIDY_HISTORY_FOLDER}/${last.id}.md` ? last : null
}

/** Lines tidy-ups retired or merged away that are still gone — an undone tidy-up's lines came back. */
function retiredLines(entries: LogEntry[]): BotTidyRetired[] {
    const undone = new Set(entries.filter((entry): entry is UndoEntry => entry.kind === 'undo').map((entry) => entry.id))
    const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((line): line is string => typeof line === 'string') : [])
    return entries
        .filter((entry): entry is ApplyEntry => entry.kind === 'apply' && !undone.has(entry.id))
        .flatMap((entry) => [...list(entry.retired), ...list(entry.mergedAway)].map((line) => ({ line, at: entry.at })))
}

function readMemoryBytes(home: string): Buffer {
    return readHomeBytes(home, BOT_MEMORY_FILE) ?? Buffer.alloc(0)
}

/** A missing MEMORY.md is an empty one. */
function memoryStillIs(home: string, text: string): boolean {
    return readMemoryBytes(home).equals(Buffer.from(text, 'utf-8'))
}

export function botMemoryView(home: string): BotMemoryView {
    const memory = readMemoryBytes(home)
    const entries = readLog(home)
    const last = undoable(entries)
    const changed = last !== null && sha(memory) !== last.after
    const undone = new Set(entries.filter((entry): entry is UndoEntry => entry.kind === 'undo').map((entry) => entry.id))
    const tidied = [...entries].reverse().find((entry): entry is ApplyEntry => entry.kind === 'apply' && !undone.has(entry.id))
    const newest = entries[entries.length - 1]
    return {
        lines: countMemoryLines(memory.toString('utf-8')),
        tidiedAt: tidied?.at ?? null,
        canUndo: last !== null && !changed,
        changedSinceTidy: changed,
        lastRefusal: newest?.kind === 'refused' ? { at: newest.at, code: newest.code, message: newest.message } : null
    }
}

/** The tidy request for this home: BOT_TIDY_PROMPT with its MEMORY.md's limit and the newest refusal (botTidyPrompt). */
export function botTidyRequest(home: string): string {
    return botTidyPrompt(readMemoryBytes(home).toString('utf-8'), botMemoryView(home).lastRefusal)
}

export function looksSecret(line: string): boolean {
    return maskSecretLines([line], { joinLines: false }).masked > 0
}

function localDate(at: number): string {
    const date = new Date(at)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function tidyId(at: number): string {
    return `${new Date(at).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomBytes(3).toString('hex')}`
}

/** A refusal as it may leave the app — its message and its lines masked, for the answer and the log alike. */
function maskedRefusal(refused: BotTidyRefusal): BotTidyRefusal {
    const message = maskSecretLines(refused.message.split('\n'), { joinLines: false }).lines.join('\n')
    const lines = refused.lines ? maskSecretLines(refused.lines, { joinLines: false }).lines : undefined
    return { ...refused, message, ...(lines ? { lines } : {}) }
}

function refusal(refused: BotTidyRefusal): ControlApiError {
    return new ControlApiError(400, refused.code, refused.message, refused.lines ? { lines: refused.lines } : undefined)
}

const LOCK_FILE = `${BOT_TIDY_FOLDER}/lock`
/** This process's start, as `ps -o lstart=` gives it (to the second): with the pid it tells a reused pid apart. */
const PROCESS_STARTED = Date.now() - Math.round(process.uptime() * 1000)
/** `ps` gives start times to the second, and uptime is read a moment after the start. */
const PID_START_TOLERANCE_MS = 2_000
const PS_TIMEOUT_MS = 2_000

interface LockBody {
    token: string
    pid: number
    started: number
    at: number
}

function readLockBody(text: string | null): LockBody | null {
    if (text === null) return null
    try {
        const body = JSON.parse(text) as Partial<LockBody>
        const numbers = [body.pid, body.started, body.at].every((value) => typeof value === 'number' && Number.isFinite(value))
        return numbers && typeof body.token === 'string' && Number.isInteger(body.pid) && body.pid! > 0 ? (body as LockBody) : null
    } catch {
        return null
    }
}

function processAlive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM'
    }
}

/** When `pid` started (`ps -o lstart=`, the C locale's date), or null when ps cannot say. */
function processStartedAt(pid: number): number | null {
    try {
        const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
            encoding: 'utf-8',
            env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
            timeout: PS_TIMEOUT_MS,
            stdio: ['ignore', 'pipe', 'ignore']
        }).trim()
        const at = Date.parse(out)
        return Number.isFinite(at) ? at : null
    } catch {
        return null
    }
}

/** A lock left behind: unreadable, older than BOT_TIDY_LOCK_STALE_MS, its process gone, or its pid now another process. */
function lockIsStale(body: LockBody | null): boolean {
    if (!body) return true
    if (Date.now() - body.at > BOT_TIDY_LOCK_STALE_MS) return true
    if (!processAlive(body.pid)) return true
    const started = processStartedAt(body.pid)
    return started !== null && Math.abs(started - body.started) > PID_START_TOLERANCE_MS
}

function tidyBusy(): ControlApiError {
    return new ControlApiError(409, 'tidy_busy', "Another tidy-up or undo of this bot's memory is running. Try again in a moment.")
}

function readOrNull(path: string): string | null {
    try {
        return readFileSync(path, 'utf-8')
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
    }
}

/**
 * Moves the lock aside under a name of its own and removes it only when it is `expected`; another's lock is linked
 * back. True when `expected` was removed.
 */
function setLockAside(folder: string, path: string, expected: string): boolean {
    const aside = join(folder, `.lock-${randomBytes(6).toString('hex')}.old`)
    try {
        renameSync(path, aside)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw error
    }
    const moved = readOrNull(aside)
    if (moved !== expected) {
        try {
            linkSync(aside, path)
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
    }
    rmSync(aside, { force: true })
    return moved === expected
}

/** Test hooks for the lock's take-over race. */
export interface TidyLockHooks {
    /** Runs after a stale lock was read and before it is moved aside. */
    beforeTakeOver?: () => void
}

/**
 * Takes the home's tidy lock, so two apps sharing a bots folder never write one bot's memory at once. The lock's
 * whole body (token, pid, process start, time) is written to a file of its own first and published with link(2),
 * which fails when a lock is there — a lock is never seen empty. A stale lock (lockIsStale) is moved aside under a
 * unique name and removed only when it is still the one read; anything else is put back and this take is 409
 * tidy_busy. Returns the release, which removes the lock the same way, only while it is this one.
 */
export function takeTidyLock(home: string, hooks: TidyLockHooks = {}): () => void {
    const folder = homeFolder(home, BOT_TIDY_FOLDER, true)
    const path = join(home, LOCK_FILE)
    const body = JSON.stringify({ token: randomBytes(8).toString('hex'), pid: process.pid, started: PROCESS_STARTED, at: Date.now() })
    const publish = (): boolean => {
        const temp = stage(folder, body, PRIVATE_FILE_MODE)
        try {
            linkSync(temp, path)
            return true
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            return false
        } finally {
            rmSync(temp, { force: true })
        }
    }
    if (!publish()) {
        if (!isPlainFile(path) && entryExists(path)) throw refusedHere(path)
        const seen = readOrNull(path)
        if (seen !== null) {
            if (!lockIsStale(readLockBody(seen))) throw tidyBusy()
            hooks.beforeTakeOver?.()
            if (!setLockAside(folder, path, seen)) throw tidyBusy()
        }
        if (!publish()) throw tidyBusy()
    }
    return () => void setLockAside(folder, path, body)
}

export function withTidyLock<T>(home: string, work: () => T, hooks?: TidyLockHooks): T {
    const release = takeTidyLock(home, hooks)
    try {
        return work()
    } finally {
        release()
    }
}

function memoryChanged(): ControlApiError {
    return new ControlApiError(409, 'memory_changed', 'MEMORY.md changed while the tidy-up was being checked — nothing was written. Try again.')
}

/** A file beside its destination under a new name, for a rename into place later. */
export function stage(folder: string, body: string | Buffer, mode: number): string {
    const temp = join(folder, `.tidy-${randomBytes(6).toString('hex')}.tmp`)
    writeFileSync(temp, body, { mode, flag: 'wx' })
    return temp
}

export function fileMode(path: string, fallback: number): number {
    return entryExists(path) ? lstatSync(path).mode & 0o777 : fallback
}

/** A new file's name, free before the first write: a link there is not_plain, a file there is tidy_id_taken. */
function freeDestination(path: string): void {
    if (!entryExists(path)) return
    if (!isPlainFile(path)) throw refusedHere(path)
    throw new ControlApiError(409, 'tidy_id_taken', `${path} is already there — nothing was written. Try again.`)
}

/** A destination that may be written: absent, or a plain file. */
function plainOrAbsent(path: string): void {
    if (entryExists(path) && !isPlainFile(path)) throw refusedHere(path)
}

function isJson(text: string): boolean {
    try {
        JSON.parse(text)
        return true
    } catch {
        return false
    }
}

/** A draft file read through one descriptor that never follows a link: its text (null past the size cap) and print. */
function readDraftAt(path: string): { text: string | null; print: BotTidyDraftPrint } {
    let fd: number
    try {
        fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw refusedHere(path)
        throw error
    }
    try {
        const stat = fstatSync(fd)
        if (!stat.isFile()) throw refusedHere(path)
        const text = stat.size > BOT_TIDY_DRAFT_MAX_BYTES ? null : readFileSync(fd, 'utf-8')
        return { text, print: { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, hash: text === null ? '' : sha(text), json: text !== null && isJson(text) } }
    } finally {
        closeSync(fd)
    }
}

/** The home's draft.json as it is now, or null when there is none. */
export function botTidyDraftPrint(home: string): BotTidyDraftPrint | null {
    homeFolder(home, parentOf(BOT_TIDY_DRAFT_FILE), false)
    const path = join(home, BOT_TIDY_DRAFT_FILE)
    if (!entryExists(path)) return null
    if (!isPlainFile(path)) throw refusedHere(path)
    try {
        return readDraftAt(path).print
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
    }
}

function noDraft(): ControlApiError {
    return new ControlApiError(404, 'no_draft', `No ${BOT_TIDY_DRAFT_FILE} in the bot's home — write the draft there, or send it as draft.`)
}

/** Takes draft.json out of the bot's reach: renamed to a name of its own, so a draft the bot writes later is a new file. */
function claimDraft(home: string, folder: string): string {
    const path = join(home, BOT_TIDY_DRAFT_FILE)
    if (!entryExists(path)) throw noDraft()
    if (!isPlainFile(path)) throw refusedHere(path)
    const claimed = join(folder, `.claimed-${randomBytes(6).toString('hex')}.json`)
    try {
        renameSync(path, claimed)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw noDraft()
        throw error
    }
    return claimed
}

/** A claimed draft that was not applied goes back to draft.json — unless the bot wrote a newer one there meanwhile. */
function returnDraft(claimed: string, path: string, plain: boolean): void {
    if (plain) {
        try {
            linkSync(claimed, path)
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
    }
    rmSync(claimed, { force: true })
}

export interface BotTidyInput {
    draft?: unknown
    dry?: boolean
    now?: number
    /** Autocron's tidy run: apply only the draft file it saw settle — another one is 409 draft_changed and stays. */
    expect?: BotTidyDraftPrint
    /** Asked under the lock before anything is read: false is 409 cancelled (the run stopped waiting). */
    proceed?: () => boolean
    /** Tests: runs after the check, before the write. */
    afterCheck?: () => void
    /** Tests: the tidy-up's id (TIDY_ID), instead of one made from the time and random bytes. */
    id?: string
    lockHooks?: TidyLockHooks
}

/**
 * Checks a tidy-up draft (`draft` from the request, else the home's `.climanager/tidy/draft.json`) against MEMORY.md
 * as it is now and, unless `dry`, writes it under the home's tidy lock. A draft file is claimed first (renamed to a
 * name of its own) and only that file is read, checked, applied and kept in applied/ — normalised. Then every
 * destination is checked, `history/<id>.md` (MEMORY.md as it was) written and the new archive, MEMORY.md and the draft
 * staged; MEMORY.md is renamed into place if it is still what was checked (else 409 memory_changed), then the archive
 * and the draft, and log.jsonl gets one line. A failure after MEMORY.md moved puts it back; a claimed draft that was
 * not applied goes back to draft.json. A refused draft is logged and thrown.
 */
export function tidyBotMemory(home: string, input: BotTidyInput): BotTidyResult {
    const now = input.now ?? Date.now()
    if (input.dry === true) {
        const source = input.draft !== undefined ? { raw: input.draft } : { text: readDryDraft(home) }
        return checkDraft(home, source, now, true).result
    }
    return withTidyLock(
        home,
        () => {
            if (input.proceed && !input.proceed()) throw new ControlApiError(409, 'cancelled', 'The tidy run stopped waiting before its draft was applied.')
            if (input.draft !== undefined) {
                const { result, plan, memory, draft } = checkDraft(home, { raw: input.draft }, now, false)
                input.afterCheck?.()
                return applyPlan(home, { result, plan: plan!, memory, draft: draft!, now, id: input.id })
            }
            const folder = homeFolder(home, BOT_TIDY_FOLDER, true)
            const draftPath = join(home, BOT_TIDY_DRAFT_FILE)
            const claimed = claimDraft(home, folder)
            let applied = false
            let plain = true
            try {
                let read: ReturnType<typeof readDraftAt>
                try {
                    read = readDraftAt(claimed)
                } catch (error) {
                    plain = false
                    throw error
                }
                if (input.expect && !sameDraftPrint(read.print, input.expect)) {
                    throw new ControlApiError(409, 'draft_changed', `${BOT_TIDY_DRAFT_FILE} changed after it was seen — it was left for the next look.`)
                }
                const { result, plan, memory, draft } = checkDraft(home, { text: read.text }, now, false)
                input.afterCheck?.()
                const done = applyPlan(home, { result, plan: plan!, memory, draft: draft!, now, id: input.id })
                applied = true
                return done
            } finally {
                if (applied) removeIfPossible(claimed)
                else returnDraft(claimed, draftPath, plain)
            }
        },
        input.lockHooks
    )
}

/** A failed removal of a file that is no longer needed must not turn a finished write into an error. */
function removeIfPossible(path: string): boolean {
    try {
        rmSync(path, { force: true })
        return true
    } catch {
        return false
    }
}

function readDryDraft(home: string): string | null {
    const text = readHomeFile(home, BOT_TIDY_DRAFT_FILE, BOT_TIDY_DRAFT_MAX_BYTES)
    if (text === null) throw noDraft()
    return text
}

interface Checked {
    result: BotTidyResult
    plan?: BotTidyPlan
    memory: string
    draft?: BotTidyDraft
}

/** A request's draft as JSON, in bytes — the same cap as a draft file. Null when it cannot be written as JSON. */
function jsonBytes(value: unknown): number | null {
    try {
        const text = JSON.stringify(value)
        return text === undefined ? null : Buffer.byteLength(text, 'utf-8')
    } catch {
        return null
    }
}

/** A draft from the request (`raw`), or a file's text (`text`, null when it is past BOT_TIDY_DRAFT_MAX_BYTES). */
type DraftSource = { raw: unknown } | { text: string | null }

function checkDraft(home: string, source: DraftSource, now: number, dry: boolean): Checked {
    const draftFrom: 'request' | 'file' = 'raw' in source ? 'request' : 'file'
    const refuseAndLog = (refused: BotTidyRefusal): never => {
        const safe = maskedRefusal(refused)
        if (!dry) appendLog(home, { kind: 'refused', at: now, code: safe.code, message: safe.message })
        throw refusal(safe)
    }
    const rewritable = (rel: string): string | null => {
        try {
            return readToRewrite(home, rel)
        } catch (error) {
            if (!dry && error instanceof ControlApiError && error.code === 'not_editable') appendLog(home, { kind: 'refused', at: now, code: error.code, message: error.message })
            throw error
        }
    }
    let raw: unknown
    if ('raw' in source) {
        raw = source.raw
        const bytes = jsonBytes(raw)
        if (bytes === null || bytes > BOT_TIDY_DRAFT_MAX_BYTES) refuseAndLog({ code: 'bad_draft', message: `The draft is larger than ${BOT_TIDY_DRAFT_MAX_BYTES} bytes as JSON.` })
    } else if (source.text === null) refuseAndLog({ code: 'bad_draft', message: `${BOT_TIDY_DRAFT_FILE} is larger than ${BOT_TIDY_DRAFT_MAX_BYTES} bytes.` })
    else {
        try {
            raw = JSON.parse(source.text)
        } catch {
            refuseAndLog({ code: 'bad_draft', message: `${BOT_TIDY_DRAFT_FILE} is not JSON.` })
        }
    }
    const memory = rewritable(BOT_MEMORY_FILE) ?? ''
    const read = readBotTidyDraft(raw)
    if (!read.ok) return refuseAndLog(read.refusal)
    const checked = checkBotTidyDraft(memory, read.draft, { looksSecret, retired: retiredLines(readLog(home)), now, moveAllowed: draftFrom === 'request' })
    if (!checked.ok) return refuseAndLog(checked.refusal)
    const plan = checked.plan
    if (plan.retired.length + plan.mergedAway.length > 0) rewritable(BOT_MEMORY_ARCHIVE_FILE)
    return {
        result: {
            dry,
            applied: false,
            linesBefore: plan.linesBefore,
            linesAfter: plan.linesAfter,
            kept: plan.kept,
            merged: plan.merged,
            retired: plan.retired,
            added: plan.added,
            dated: plan.dated,
            owned: plan.owned,
            warnings: plan.warnings,
            draftFrom
        },
        plan,
        memory,
        draft: read.draft
    }
}

function applyPlan(
    home: string,
    { result, plan, memory, draft, now, id: givenId }: { result: BotTidyResult; plan: BotTidyPlan; memory: string; draft: BotTidyDraft; now: number; id?: string }
): BotTidyResult {
    if (givenId !== undefined && !TIDY_ID.test(givenId)) throw new ControlApiError(400, 'bad_request', 'A tidy-up id is YYYYMMDDTHHMMSSZ-<6 hex>.')
    const id = givenId ?? tidyId(now)
    const history = `${BOT_TIDY_HISTORY_FOLDER}/${id}.md`
    const today = localDate(now)
    const archivedLines = [...plan.retired.map((line) => `${line} · retired ${today}`), ...plan.mergedAway.map((line) => `${line} · merged ${today}`)]

    const memoryPath = join(home, BOT_MEMORY_FILE)
    const archivePath = join(home, BOT_MEMORY_ARCHIVE_FILE)
    const historyFolder = homeFolder(home, BOT_TIDY_HISTORY_FOLDER, true)
    const appliedFolder = homeFolder(home, BOT_TIDY_APPLIED_FOLDER, true)
    const historyPath = join(historyFolder, `${id}.md`)
    const historyArchivePath = join(historyFolder, `${id}.archive.md`)
    const appliedPath = join(appliedFolder, `${id}.json`)
    for (const path of [historyPath, historyArchivePath, appliedPath]) freeDestination(path)
    plainOrAbsent(memoryPath)
    plainOrAbsent(archivePath)
    const memoryFolder = archivedLines.length > 0 ? homeFolder(home, parentOf(BOT_MEMORY_ARCHIVE_FILE), true) : null
    if (!memoryStillIs(home, memory)) throw memoryChanged()

    const archiveBefore = memoryFolder ? readToRewrite(home, BOT_MEMORY_ARCHIVE_FILE) : null
    const prefix = archiveBefore === null ? `${ARCHIVE_HEADING}\n` : archiveBefore === '' || archiveBefore.endsWith('\n') ? archiveBefore : `${archiveBefore}\n`
    const appended = archivedLines.length > 0 ? `${archivedLines.join('\n')}\n` : ''

    const staged: string[] = []
    const written: string[] = []
    let memoryMoved = false
    let archiveMoved = false
    try {
        writeFileSync(historyPath, memory, { mode: PRIVATE_FILE_MODE, flag: 'wx' })
        written.push(historyPath)
        if (archiveBefore !== null) {
            writeFileSync(historyArchivePath, archiveBefore, { mode: PRIVATE_FILE_MODE, flag: 'wx' })
            written.push(historyArchivePath)
        }
        const archiveTemp = memoryFolder && appended ? stage(memoryFolder, prefix + appended, fileMode(archivePath, 0o644)) : null
        if (archiveTemp) staged.push(archiveTemp)
        const memoryTemp = stage(home, plan.text, fileMode(memoryPath, 0o644))
        staged.push(memoryTemp)
        const { date, owner, ...rest } = draft
        const keptDraft = { ...rest, ...(date.length > 0 ? { date } : {}), ...(owner.length > 0 ? { owner } : {}) }
        const appliedTemp = stage(appliedFolder, `${JSON.stringify(keptDraft, null, 2)}\n`, PRIVATE_FILE_MODE)
        staged.push(appliedTemp)

        if (!memoryStillIs(home, memory)) throw memoryChanged()
        renameSync(memoryTemp, memoryPath)
        memoryMoved = true
        if (archiveTemp) {
            if (!stillIs(home, BOT_MEMORY_ARCHIVE_FILE, archiveBefore)) throw new ControlApiError(409, 'archive_changed', 'memory/archive.md changed during the tidy-up — nothing was kept. Try again.')
            renameSync(archiveTemp, archivePath)
            archiveMoved = true
        }
        renameSync(appliedTemp, appliedPath)
        written.push(appliedPath)
        appendLog(home, {
            kind: 'apply',
            id,
            at: now,
            kept: plan.kept,
            retired: plan.retired.map((line) => line.trim()),
            mergedAway: plan.mergedAway.map((line) => line.trim()),
            added: plan.added.length,
            dated: plan.dated,
            owned: plan.owned,
            linesBefore: plan.linesBefore,
            linesAfter: plan.linesAfter,
            history,
            after: sha(plan.text),
            archive: { existed: archiveBefore !== null, start: prefix.length, appended, prefix: sha(prefix) }
        })
    } catch (error) {
        if (memoryMoved) writeHomeFile(home, BOT_MEMORY_FILE, memory, fileMode(memoryPath, 0o644))
        if (archiveMoved) {
            if (archiveBefore === null) rmSync(archivePath, { force: true })
            else writeHomeFile(home, BOT_MEMORY_ARCHIVE_FILE, archiveBefore, fileMode(archivePath, 0o644))
        }
        for (const path of written) rmSync(path, { force: true })
        throw error
    } finally {
        for (const path of staged) rmSync(path, { force: true })
    }
    return { ...result, applied: true, id }
}

/**
 * Reverts the last tidy-up under the home's tidy lock: MEMORY.md back to its history copy (byte for byte) and the
 * lines it added to the archive taken out. Refused — before anything is written — when MEMORY.md changed after it
 * (409 memory_changed), when the archive's part before or of the tidy-up's lines changed (409 archive_changed), and
 * when the last thing done was no tidy-up (409 nothing_to_undo — one step only).
 */
/** Tests: undo's two moments an edit can slip in — after its first look, and after MEMORY.md moved. */
interface UndoHooks {
    afterCheck?: () => void
    afterMemoryMoved?: () => void
}

export function undoBotMemoryTidy(home: string, now = Date.now(), hooks: UndoHooks = {}): BotUndoResult {
    return withTidyLock(home, () => undoNow(home, now, hooks))
}

function archiveChangedDuringUndo(): ControlApiError {
    return new ControlApiError(409, 'archive_changed', 'memory/archive.md changed during the undo — nothing was written.')
}

function undoNow(home: string, now: number, hooks: UndoHooks): BotUndoResult {
    const last = undoable(readLog(home))
    if (!last) throw new ControlApiError(409, 'nothing_to_undo', 'There is no tidy-up to undo (Undo goes back one tidy-up).')
    const memory = readMemoryBytes(home)
    if (sha(memory) !== last.after) {
        throw new ControlApiError(409, 'memory_changed', 'MEMORY.md changed after the tidy-up — Undo would overwrite that edit, so it is refused.')
    }
    const before = readHomeFile(home, last.history)
    if (before === null) throw new ControlApiError(409, 'history_missing', `${last.history} is gone — the tidy-up cannot be undone.`)
    const archivePath = join(home, BOT_MEMORY_ARCHIVE_FILE)
    const memoryPath = join(home, BOT_MEMORY_FILE)
    plainOrAbsent(memoryPath)
    let archive: string | null = null
    let archiveAfterUndo: string | null | undefined
    if (last.archive?.appended) {
        const { start, appended, prefix, existed } = last.archive
        archive = readToRewrite(home, BOT_MEMORY_ARCHIVE_FILE)
        const unchanged = archive !== null && archive.slice(start, start + appended.length) === appended && sha(archive.slice(0, start)) === prefix
        if (archive === null || !unchanged) {
            throw new ControlApiError(409, 'archive_changed', "memory/archive.md changed where the tidy-up wrote — Undo would lose that edit, so it is refused.")
        }
        const rest = archive.slice(start + appended.length)
        if (rest !== '') archiveAfterUndo = archive.slice(0, start) + rest
        else if (!existed) archiveAfterUndo = null
        else {
            archiveAfterUndo = readHomeFile(home, `${BOT_TIDY_HISTORY_FOLDER}/${last.id}.archive.md`)
            if (archiveAfterUndo === null) throw new ControlApiError(409, 'history_missing', `The archive's copy for ${last.id} is gone — the tidy-up cannot be undone.`)
        }
    }
    const staged: string[] = []
    let memoryMoved = false
    let archiveMoved = false
    try {
        const memoryMode = fileMode(memoryPath, 0o644)
        const memoryTemp = stage(home, before, memoryMode)
        staged.push(memoryTemp)
        const memoryBackup = stage(home, memory, memoryMode)
        staged.push(memoryBackup)
        const archiveFolder = archive !== null ? homeFolder(home, parentOf(BOT_MEMORY_ARCHIVE_FILE), false) : null
        const archiveMode = fileMode(archivePath, 0o644)
        const archiveTemp = archiveFolder && typeof archiveAfterUndo === 'string' ? stage(archiveFolder, archiveAfterUndo, archiveMode) : null
        if (archiveTemp) staged.push(archiveTemp)
        const archiveBackup = archiveFolder && archive !== null ? stage(archiveFolder, archive, archiveMode) : null
        if (archiveBackup) staged.push(archiveBackup)
        hooks.afterCheck?.()
        if (sha(readMemoryBytes(home)) !== last.after) throw new ControlApiError(409, 'memory_changed', 'MEMORY.md changed during the undo — nothing was written.')
        const archiveAsChecked = (): boolean => archive === null || stillIs(home, BOT_MEMORY_ARCHIVE_FILE, archive)
        if (!archiveAsChecked()) throw archiveChangedDuringUndo()
        try {
            renameSync(memoryTemp, memoryPath)
            memoryMoved = true
            hooks.afterMemoryMoved?.()
            if (archive !== null && !archiveAsChecked()) throw archiveChangedDuringUndo()
            if (archiveTemp) {
                renameSync(archiveTemp, archivePath)
                archiveMoved = true
            } else if (archiveAfterUndo === null) {
                rmSync(archivePath, { force: true })
                archiveMoved = true
            }
            appendLog(home, { kind: 'undo', id: last.id, at: now })
        } catch (error) {
            if (memoryMoved) renameSync(memoryBackup, memoryPath)
            if (archiveMoved && archiveBackup) renameSync(archiveBackup, archivePath)
            throw error
        }
    } finally {
        for (const path of staged) rmSync(path, { force: true })
    }
    return { undone: last.id, lines: countMemoryLines(before) }
}

/**
 * Where a tidy run stands since `since` (Autocron's tidy task): a tidy-up was applied or refused another way
 * (`clim bot tidy apply`), or draft.json is there and is not the file that was there before the wake (`before`), or
 * nothing yet. Whether the new draft is finished is the caller's to judge, from its print over time.
 */
export function tidyRunState(
    home: string,
    since: number,
    before: BotTidyDraftPrint | null
): 'pending' | { draft: BotTidyDraftPrint } | { applied: number } | { refused: { code: string; message: string } } {
    const view = botMemoryView(home)
    if (view.tidiedAt !== null && view.tidiedAt >= since) return { applied: view.tidiedAt }
    if (view.lastRefusal && view.lastRefusal.at >= since) return { refused: view.lastRefusal }
    const print = botTidyDraftPrint(home)
    if (print === null || sameDraftPrint(print, before)) return 'pending'
    return { draft: print }
}
