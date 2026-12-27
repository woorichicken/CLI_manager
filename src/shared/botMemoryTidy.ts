/**
 * A bot's memory tidy-up (PR 5 of the bots plan, 2026-12-17; decision 0027 «Tidying»). The bot writes a draft —
 * which lines of its MEMORY.md to keep, merge, retire, and what to add — and the app checks it here and writes it
 * (src/main/botMemory.ts). The model never edits MEMORY.md itself.
 *
 * The rules and limits follow Orca's tidy-up (MIT, @04039cd44a src/main/bots/bot-memory-tidy-up.ts ·
 * bot-memory-tidy-up-draft.ts · bot-memory-readd-guard.ts · bot-memory-line-words.ts · src/shared/bot-memory-lines.ts):
 * a line without a date is the owner's and is never touched; at most six new lines; at most a fifth of the lines go
 * in one run (more only down to the 60-line target); a line retired in the last 14 days does not come back.
 * The draft's shape is ours — smaller than Orca's ops.
 */

export const BOT_TIDY_DRAFT_FILE = '.climanager/tidy/draft.json'
export const BOT_TIDY_FOLDER = '.climanager/tidy'
export const BOT_TIDY_LOG_FILE = '.climanager/tidy/log.jsonl'
export const BOT_TIDY_HISTORY_FOLDER = '.climanager/tidy/history'
export const BOT_TIDY_APPLIED_FOLDER = '.climanager/tidy/applied'
export const BOT_MEMORY_ARCHIVE_FILE = 'memory/archive.md'

/** The MEMORY.md a tidy-up aims for; past it, it may take out more than a fifth (Orca TIDY_UP_TARGET_FACTS). */
export const BOT_TIDY_TARGET_LINES = 60
/** New sentences one tidy-up may write — its add lines and the merge.into lines that are not one of their lines (Orca TIDY_UP_MAX_NEW_FACTS). */
export const BOT_TIDY_MAX_NEW = 6
/** Lines a session loads (Orca BOT_MEMORY_INDEX_LINE_CAP): a result past it is refused unless it is shorter than before. */
export const BOT_TIDY_LINE_CAP = 200
/** A tidy-up takes out at most this share of the facts, unless the file is over the target (Orca: a fifth). */
export const BOT_TIDY_REMOVE_SHARE = 5
/** A line retired this recently may not be added again (Orca READD_GUARD_MS). */
export const BOT_TIDY_READD_DAYS = 14
export const BOT_TIDY_READD_MS = BOT_TIDY_READD_DAYS * 24 * 60 * 60 * 1000
/** Key-word similarity at which two lines are the same fact (Orca SAME_LINE). */
export const BOT_TIDY_SAME_LINE = 0.8
/** A draft bigger than this is not read. */
export const BOT_TIDY_DRAFT_MAX_BYTES = 256_000
/** One line of a draft, in characters. */
export const BOT_TIDY_LINE_MAX = 1_000
/** Entries in keep / retire, and groups in merge. */
export const BOT_TIDY_LIST_MAX = 2_000
/** How long a tidy run waits for the bot's draft before it is a failed run. */
export const BOT_TIDY_DRAFT_WAIT_MS = 15 * 60_000
/** How often a tidy run looks for the draft. */
export const BOT_TIDY_DRAFT_POLL_MS = 2_000
/** A new draft file the same (inode, size, time, bytes) over this long is taken as written (a bot may write it in pieces). */
export const BOT_TIDY_DRAFT_SETTLE_MS = 1_000
/** A draft that is not JSON yet must stay the same this long before it is taken (and refused): it may be half written. */
export const BOT_TIDY_DRAFT_BAD_SETTLE_MS = 10_000
/** A tidy-up's lock file older than this, or whose process is gone, is taken as left behind. */
export const BOT_TIDY_LOCK_STALE_MS = 2 * 60_000
/** A merge joins at least this many lines; rewording one line is a retire and an add (it counts as new). */
export const BOT_TIDY_MERGE_MIN = 2
/** Tidy jobs that fail this many times in a row are switched off (Orca's tidy-up failure count). */
export const BOT_TIDY_FAILURE_LIMIT = 10

export interface BotMemoryView {
    /** Lines of MEMORY.md that hold something. */
    lines: number
    /** The last tidy-up still in place (not undone). */
    tidiedAt: number | null
    /** Undo would put MEMORY.md back as it was before that tidy-up. */
    canUndo: boolean
    /** MEMORY.md changed after the last tidy-up, so Undo is refused (409 memory_changed). */
    changedSinceTidy: boolean
    /** The newest refused draft, when no tidy-up came after it. */
    lastRefusal: { at: number; code: string; message: string } | null
}

/** Which draft file a tidy run saw: the same inode, size, time and bytes is the same file. */
export interface BotTidyDraftPrint {
    ino: number
    size: number
    mtimeMs: number
    hash: string
    /** Whether the bytes are JSON — a file that is not may still be being written. */
    json: boolean
}

export function sameDraftPrint(a: BotTidyDraftPrint | null, b: BotTidyDraftPrint | null): boolean {
    if (a === null || b === null) return a === b
    return a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.hash === b.hash
}

export interface BotTidyMerge {
    from: string[]
    into: string
}

/** A line without a date written again in place with one: `into` is a date, then the same words, then at most a short note in parentheses. */
export interface BotTidyDate {
    from: string
    into: string
}

export interface BotTidyDraft {
    keep: string[]
    merge: BotTidyMerge[]
    retire: string[]
    add: string[]
    /** Lines without a date, dated where they stand (not taken out, not new). */
    date: BotTidyDate[]
    /** Lines moved into the owner section (made at the end when there is none). */
    owner: string[]
}

export type BotTidyRefusalCode =
    | 'bad_draft'
    | 'not_in_memory'
    | 'person_line'
    | 'twice'
    | 'unhandled'
    | 'undated_new'
    | 'too_many_new'
    | 'too_many_removed'
    | 'too_long'
    | 'secret'
    | 'readded'
    | 'mixed_eol'
    | 'undated_left'
    | 'bad_date'
    | 'move_not_allowed'

export interface BotTidyRefusal {
    code: BotTidyRefusalCode
    message: string
    /** The draft lines it is about. */
    lines?: string[]
}

export interface BotTidyPlan {
    /** MEMORY.md as it will be written. */
    text: string
    linesBefore: number
    linesAfter: number
    kept: number
    merged: { groups: number; lines: number }
    /** The retired lines as MEMORY.md had them, for memory/archive.md. */
    retired: string[]
    /** The lines merges took out, as MEMORY.md had them, also kept in the archive. */
    mergedAway: string[]
    /** New lines, as written into MEMORY.md (added and merged-into). */
    added: string[]
    /** Lines without a date that got one where they stand. */
    dated: number
    /** Lines moved into the owner section. */
    owned: number
    warnings: string[]
}

export type BotTidyChecked = { ok: true; plan: BotTidyPlan } | { ok: false; refusal: BotTidyRefusal }

/** A line retired by an earlier tidy-up, for the re-add guard. */
export interface BotTidyRetired {
    line: string
    at: number
}

export interface BotTidyCheckOptions {
    /** True when the text looks like a key, a password or a token (main passes maskSecretLines). */
    looksSecret?: (line: string) => boolean
    /** Lines retired by earlier tidy-ups that were not undone. */
    retired?: readonly BotTidyRetired[]
    now?: number
    /**
     * Whether the draft may move lines: put lines in the owner section, or date the undated lines of a file without
     * one (which takes them from the owner). Only a draft handed in by a request — the owner's `clim bot tidy --file` —
     * not the draft file a tidy run's bot writes.
     */
    moveAllowed?: boolean
}

const FACT_LINE = /^(\s*[-*]\s+)(.*)$/
const DATED_TEXT = /^(\d{4})-(\d{2})-(\d{2})(?:\s*[:\u2013\u2014-]\s*|\s+)(\S.*)$/

/** A fact line's text (after `- `), or null for a heading, prose, a blank line. */
function factText(line: string): string | null {
    const match = FACT_LINE.exec(line)
    return match ? match[2].trim() : null
}

function isRealDate(year: string, month: string, day: string): boolean {
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
    return date.getUTCFullYear() === Number(year) && date.getUTCMonth() === Number(month) - 1 && date.getUTCDate() === Number(day)
}

/** `YYYY-MM-DD` when a fact starts with a real date. */
export function datedFact(text: string): { date: string; rest: string } | null {
    const match = DATED_TEXT.exec(text)
    if (!match || !isRealDate(match[1], match[2], match[3])) return null
    return { date: `${match[1]}-${match[2]}-${match[3]}`, rest: match[4].trim() }
}

/** How a draft names a line: its text without the bullet, outer spaces gone. */
export function lineKey(line: string): string {
    return (factText(line) ?? line).replace(/\s+/g, ' ').trim()
}

/** A MEMORY.md line the bot may tidy: a list line that starts with a date. Everything else is the owner's. */
export function isBotLine(line: string): boolean {
    const text = factText(line)
    return text !== null && datedFact(text) !== null
}

/** The heading of the owner section: its lines are the owner's and a tidy-up never names them. */
const OWNER_HEADING = /^#{1,2}\s+(주인|Owner)\s*$/i
const ANY_SECTION_HEADING = /^#{1,2}\s/
/** A note a dated-in-place line may end with, such as 「(추정)」 for a guessed date. */
const DATE_NOTE = /^\s*\([^()]{1,20}\)$/

export type MemoryLineRole = 'bot' | 'owner' | 'other'

/**
 * Who each MEMORY.md line belongs to. With an owner section (`## 주인` or `## Owner`, up to the next `#`/`##` heading)
 * its lines are the owner's and every list line outside it is the bot's, dated or not. Without one a list line that
 * starts with a date is the bot's and any other list line the owner's. Headings and prose are nobody's to tidy.
 */
export function memoryLineRoles(lines: readonly string[], undatedAreBots = false): { roles: MemoryLineRole[]; ownerSection: boolean } {
    const ownerAt = lines.findIndex((line) => OWNER_HEADING.test(line.trim()))
    const ownerSection = ownerAt >= 0
    let inOwner = false
    const roles = lines.map((line, index): MemoryLineRole => {
        if (ANY_SECTION_HEADING.test(line.trim())) {
            inOwner = ownerSection && OWNER_HEADING.test(line.trim())
            return index === ownerAt || inOwner ? 'owner' : 'other'
        }
        if (inOwner) return line.trim() === '' ? 'other' : 'owner'
        if (factText(line) === null) return 'other'
        if (isBotLine(line) || ownerSection || undatedAreBots) return 'bot'
        return 'owner'
    })
    return { roles, ownerSection }
}

/** Whether MEMORY.md has an owner section. */
export function hasOwnerSection(memory: string): boolean {
    return memoryLineRoles(splitLines(memory).lines).ownerSection
}

/** Lines of MEMORY.md that hold something (not blank). */
export function countMemoryLines(text: string): number {
    return splitLines(text).lines.filter((line) => line.trim() !== '').length
}

/** The kinds of line end a text uses: CRLF, a lone LF, a lone CR (old Mac files). */
function lineEnds(text: string): Set<string> {
    const kinds = new Set<string>()
    for (const match of text.matchAll(/\r\n|\r|\n/g)) kinds.add(match[0])
    return kinds
}

/** Lines split at any line end; `eol` and `trailing` are the file's own when it uses one kind, `mixed` when not. */
function splitLines(text: string): { lines: string[]; eol: string; trailing: boolean; mixed: boolean } {
    const kinds = lineEnds(text)
    const eol = kinds.size === 1 ? [...kinds][0] : '\n'
    const trailing = /(\r\n|\r|\n)$/.test(text)
    const body = text.replace(/(\r\n|\r|\n)$/, '')
    return { lines: body === '' ? [] : body.split(/\r\n|\r|\n/), eol, trailing, mixed: kinds.size > 1 }
}

// ---------------------------------------------------------------------------
// Key words — ported from Orca (MIT, @04039cd44a src/main/bots/bot-memory-line-words.ts).
// ---------------------------------------------------------------------------

const STOPWORDS = new Set(
    'a an the and or but of to in on at for by with from as is are was were be been being it its this that these those then than so if into over under via per their they them our we you your i he she his her has have had also just there here which who what when where how all any each every one'.split(
        ' '
    )
)

function lineWords(text: string): string[] {
    return text.toLowerCase().replace(/\u2019/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}'_-]*/gu) ?? []
}

function stem(word: string): string {
    return word.replace(/(?:'s|ing|ed|es|s)$/, '') || word
}

function keyWords(text: string): Set<string> {
    return new Set(lineWords(text).filter((word) => !STOPWORDS.has(word)).map(stem))
}

/** Jaccard similarity of two key-word sets. */
export function wordSimilarity(x: ReadonlySet<string>, y: ReadonlySet<string>): number {
    if (x.size === 0 || y.size === 0) return 0
    const shared = [...x].filter((word) => y.has(word)).length
    return shared / (x.size + y.size - shared)
}

/** A fact's words without its bullet and date. */
function factWords(line: string): string {
    const key = lineKey(line)
    return datedFact(key)?.rest ?? key
}

/** Whether `line` says what `old` said: the same words, or key words at least BOT_TIDY_SAME_LINE alike. */
export function sameFact(old: string, line: string): boolean {
    const a = factWords(old)
    const b = factWords(line)
    const plainA = lineWords(a).join(' ') || a.toLowerCase()
    const plainB = lineWords(b).join(' ') || b.toLowerCase()
    if (plainA !== '' && plainA === plainB) return true
    return wordSimilarity(keyWords(a), keyWords(b)) >= BOT_TIDY_SAME_LINE
}

// ---------------------------------------------------------------------------
// Reading a draft
// ---------------------------------------------------------------------------

function stringList(value: unknown, field: string): string[] | string {
    if (value === undefined) return []
    if (!Array.isArray(value)) return `${field} must be a list of lines`
    if (value.length > BOT_TIDY_LIST_MAX) return `${field} has more than ${BOT_TIDY_LIST_MAX} entries`
    for (const line of value) {
        if (typeof line !== 'string') return `${field} must hold only strings`
        if (/[\r\n]/.test(line)) return `a line in ${field} has a line break — one line each`
        if (line.length > BOT_TIDY_LINE_MAX) return `a line in ${field} is longer than ${BOT_TIDY_LINE_MAX} characters`
    }
    return value as string[]
}

/** The draft as written (`{ keep, merge, retire, add }`), or why it can't be read. */
export function readBotTidyDraft(value: unknown): { ok: true; draft: BotTidyDraft } | { ok: false; refusal: BotTidyRefusal } {
    const bad = (message: string) => ({ ok: false as const, refusal: { code: 'bad_draft' as const, message } })
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return bad('The draft is a JSON object { keep, merge, retire, add, date, owner }.')
    const raw = value as Record<string, unknown>
    const extra = Object.keys(raw).filter((key) => !['keep', 'merge', 'retire', 'add', 'date', 'owner'].includes(key))
    if (extra.length > 0) return bad(`The draft has fields it should not: ${extra.join(', ')} (only keep, merge, retire, add, date, owner).`)
    const owner = stringList(raw.owner, 'owner')
    if (typeof owner === 'string') return bad(owner)
    const date: BotTidyDate[] = []
    if (raw.date !== undefined) {
        if (!Array.isArray(raw.date)) return bad('date must be a list of { from: "line", into: "YYYY-MM-DD line" }')
        if (raw.date.length > BOT_TIDY_LIST_MAX) return bad(`date has more than ${BOT_TIDY_LIST_MAX} entries`)
        for (const entry of raw.date) {
            const e = entry as { from?: unknown; into?: unknown } | null
            if (typeof e !== 'object' || e === null || Array.isArray(e)) return bad('date must be a list of { from: "line", into: "YYYY-MM-DD line" }')
            const extraKeys = Object.keys(e).filter((key) => key !== 'from' && key !== 'into')
            if (extraKeys.length > 0) return bad(`a date entry has fields it should not: ${extraKeys.join(', ')} (only from, into).`)
            for (const field of ['from', 'into'] as const) {
                const v = e[field]
                if (typeof v !== 'string' || !v.trim() || /[\r\n]/.test(v) || v.length > BOT_TIDY_LINE_MAX) return bad(`date.${field} is one line of at most ${BOT_TIDY_LINE_MAX} characters`)
            }
            date.push({ from: e.from as string, into: e.into as string })
        }
    }
    const keep = stringList(raw.keep, 'keep')
    if (typeof keep === 'string') return bad(keep)
    const retire = stringList(raw.retire, 'retire')
    if (typeof retire === 'string') return bad(retire)
    const add = stringList(raw.add, 'add')
    if (typeof add === 'string') return bad(add)
    const merge: BotTidyMerge[] = []
    if (raw.merge !== undefined) {
        if (!Array.isArray(raw.merge)) return bad('merge must be a list of { from: [lines], into: "line" }')
        if (raw.merge.length > BOT_TIDY_LIST_MAX) return bad(`merge has more than ${BOT_TIDY_LIST_MAX} groups`)
        for (const group of raw.merge) {
            const g = group as { from?: unknown; into?: unknown } | null
            if (typeof g !== 'object' || g === null || Array.isArray(g)) return bad('merge must be a list of { from: [lines], into: "line" }')
            const extraKeys = Object.keys(g).filter((key) => key !== 'from' && key !== 'into')
            if (extraKeys.length > 0) return bad(`a merge has fields it should not: ${extraKeys.join(', ')} (only from, into).`)
            const from = stringList(g.from, 'merge.from')
            if (typeof from === 'string') return bad(from)
            if (from.length < BOT_TIDY_MERGE_MIN) return bad(`a merge joins at least ${BOT_TIDY_MERGE_MIN} lines — to reword one line, retire it and add the new one`)
            if (typeof g.into !== 'string' || !g.into.trim()) return bad('a merge needs into: the one line it becomes')
            if (/[\r\n]/.test(g.into) || g.into.length > BOT_TIDY_LINE_MAX) return bad(`merge.into is one line of at most ${BOT_TIDY_LINE_MAX} characters`)
            merge.push({ from, into: g.into })
        }
    }
    return { ok: true, draft: { keep, merge, retire, add, date, owner } }
}

// ---------------------------------------------------------------------------
// Checking a draft against MEMORY.md
// ---------------------------------------------------------------------------

function refuse(code: BotTidyRefusalCode, message: string, lines?: string[]): BotTidyChecked {
    return { ok: false, refusal: { code, message, ...(lines && lines.length > 0 ? { lines: lines.slice(0, 10) } : {}) } }
}

/** A new line, written as MEMORY.md keeps it (`- YYYY-MM-DD …`); null without a real date. */
function newLine(line: string): string | null {
    const key = lineKey(line)
    return datedFact(key) ? `- ${key}` : null
}

/**
 * Checks a draft against MEMORY.md as it is now, and builds the file it would write. Refused when a line it names is
 * not in MEMORY.md, when it retires or merges a line without a date (the owner's), when a dated line is handled twice
 * or not at all, when it adds more than BOT_TIDY_MAX_NEW, takes out too much, leaves the file too long, writes
 * something that looks like a secret, or adds back a line retired in the last BOT_TIDY_READD_DAYS.
 */
export function checkBotTidyDraft(memory: string, draft: BotTidyDraft, options: BotTidyCheckOptions = {}): BotTidyChecked {
    if (lineEnds(memory).size > 1) {
        return refuse('mixed_eol', 'MEMORY.md mixes line ends (CRLF, LF, CR) — a tidy-up would change lines it does not touch. Make them one kind by hand.')
    }
    const draftLines = [
        ...draft.keep,
        ...draft.retire,
        ...draft.merge.flatMap((group) => [...group.from, group.into]),
        ...draft.add,
        ...draft.date.flatMap((entry) => [entry.from, entry.into]),
        ...draft.owner
    ]
    const secret = draftLines.filter((line) => options.looksSecret?.(line))
    if (secret.length > 0) {
        return refuse('secret', 'A line in the draft looks like a key, a password or a token. A secret-looking line in MEMORY.md is left for your owner to remove by hand; never write one.', secret)
    }
    const { lines, eol, trailing } = splitLines(memory)
    const sectioned = memoryLineRoles(lines).ownerSection
    if (!options.moveAllowed && (draft.owner.length > 0 || (!sectioned && draft.date.length > 0))) {
        return refuse(
            'move_not_allowed',
            sectioned
                ? 'A tidy-up does not move lines into the owner section — your owner does that. Leave "owner" out.'
                : "MEMORY.md has no owner section yet, so its lines without a date are your owner's — leave \"date\" and \"owner\" out. Your owner moves them once."
        )
    }
    const migrating = draft.date.length + draft.owner.length > 0 && !sectioned
    const { roles, ownerSection } = memoryLineRoles(lines, migrating)
    const botKeys = new Set<string>()
    const personKeys = new Set<string>()
    const ownerBefore = new Set<string>()
    for (const [index, line] of lines.entries()) {
        if (line.trim() === '') continue
        const key = lineKey(line)
        if (roles[index] !== 'bot') {
            personKeys.add(key)
            continue
        }
        botKeys.add(key)
        if (migrating && !isBotLine(line)) ownerBefore.add(key)
    }

    const handled = new Map<string, string>()
    const take = (line: string, how: string, mayBePerson: boolean): BotTidyChecked | null => {
        const key = lineKey(line)
        if (!botKeys.has(key)) {
            if (personKeys.has(key)) {
                if (mayBePerson) return null
                const whose = ownerSection ? 'is in the owner section' : 'has no date'
                return refuse('person_line', `"${line}" ${whose} — it is your owner's line and stays as it is. Leave it out of ${how}.`, [line])
            }
            return refuse('not_in_memory', `"${line}" is not a line of MEMORY.md — copy lines word for word.`, [line])
        }
        if (ownerBefore.has(key) && how !== 'date' && how !== 'owner') {
            return refuse(
                'undated_left',
                `"${line}" has no date and MEMORY.md has no owner section yet — date it (date) or move it to the owner section (owner); when unsure, owner.`,
                [line]
            )
        }
        if (handled.has(key)) return refuse('twice', `"${line}" is in ${handled.get(key)} and ${how} — each line goes in exactly one.`, [line])
        handled.set(key, how)
        return null
    }

    for (const line of draft.keep) {
        const problem = take(line, 'keep', true)
        if (problem) return problem
    }
    for (const line of draft.retire) {
        const problem = take(line, 'retire', false)
        if (problem) return problem
    }
    for (const line of draft.owner) {
        const problem = take(line, 'owner', false)
        if (problem) return problem
    }
    const datedInto = new Map<string, { date: string; note: string }>()
    for (const entry of draft.date) {
        const problem = take(entry.from, 'date', false)
        if (problem) return problem
        const fromKey = lineKey(entry.from)
        if (datedFact(fromKey)) return refuse('bad_date', `"${entry.from}" already starts with a date — keep it instead.`, [entry.from])
        const intoKey = lineKey(entry.into)
        const fact = datedFact(intoKey)
        const note = fact && fact.rest.startsWith(fromKey) ? fact.rest.slice(fromKey.length) : null
        if (!fact || note === null || (note !== '' && !DATE_NOTE.test(note))) {
            return refuse('bad_date', `date.into "${entry.into}" must be a real date (YYYY-MM-DD), then the same words as the line, then at most a short note in parentheses.`, [entry.into])
        }
        datedInto.set(fromKey, { date: fact.date, note })
    }
    const mergeOf = new Map<string, number>()
    const intoLines: string[] = []
    for (const [index, group] of draft.merge.entries()) {
        for (const line of group.from) {
            const problem = take(line, 'merge', false)
            if (problem) return problem
            mergeOf.set(lineKey(line), index)
        }
        const into = newLine(group.into)
        if (!into) return refuse('undated_new', `merge.into "${group.into}" must start with a date (YYYY-MM-DD).`, [group.into])
        intoLines.push(into)
    }

    const unhandled = [...botKeys].filter((key) => !handled.has(key))
    if (unhandled.length > 0) {
        const where = migrating ? 'keep, merge, retire, date or owner' : ownerSection ? 'keep, merge, retire, date or owner' : 'keep, merge or retire'
        return refuse('unhandled', `${unhandled.length} line(s) of yours are in none of ${where} — each goes in exactly one.`, unhandled)
    }

    const addLines: string[] = []
    for (const line of draft.add) {
        const added = newLine(line)
        if (!added) return refuse('undated_new', `A new line must start with a date (YYYY-MM-DD): "${line}".`, [line])
        addLines.push(added)
    }

    const fresh = [...addLines, ...intoLines]
    const newSentences = addLines.length + intoLines.filter((into, index) => !draft.merge[index].from.some((line) => lineKey(line) === lineKey(into))).length
    if (newSentences > BOT_TIDY_MAX_NEW) {
        return refuse(
            'too_many_new',
            `The draft writes ${newSentences} new lines (add, and each merge.into that is not one of its lines word for word); at most ${BOT_TIDY_MAX_NEW} per tidy-up.`
        )
    }

    const now = options.now ?? Date.now()
    const recent = (options.retired ?? []).filter((entry) => entry.at >= now - BOT_TIDY_READD_MS && entry.at <= now)
    const readded = fresh.filter((line) => recent.some((entry) => sameFact(entry.line, line)))
    if (readded.length > 0) {
        return refuse(
            'readded',
            `A line retired in the last ${BOT_TIDY_READD_DAYS} days would come back. If your owner asked for it again, tell them it is in memory/archive.md; otherwise leave it out.`,
            readded
        )
    }

    const facts = lines.filter((line) => factText(line) !== null).length
    const allowed = botTidyRemovable(facts)
    const retired: string[] = []
    const mergedAway: string[] = []
    const owned: string[] = []
    let out: string[] = []
    const placedMerge = new Set<number>()
    for (const [index, line] of lines.entries()) {
        if (roles[index] !== 'bot') {
            out.push(line)
            continue
        }
        const key = lineKey(line)
        const how = handled.get(key)
        if (how === 'keep') out.push(line)
        else if (how === 'retire') retired.push(line.trimEnd())
        else if (how === 'owner') owned.push(line.trimEnd())
        else if (how === 'date') {
            const [, bullet, text] = FACT_LINE.exec(line.trimEnd())!
            const { date, note } = datedInto.get(key)!
            out.push(`${bullet}${date} ${text.trim()}${note}`)
        }
        else {
            const group = mergeOf.get(key)!
            mergedAway.push(line.trimEnd())
            if (!placedMerge.has(group)) {
                placedMerge.add(group)
                out.push(intoLines[group])
            }
        }
    }
    const linesGone = retired.length + mergedAway.length - draft.merge.length
    if (linesGone > allowed) {
        return refuse(
            'too_many_removed',
            `The draft takes out ${linesGone} of ${facts} lines; at most ${allowed} in one tidy-up (a fifth, or down to ${BOT_TIDY_TARGET_LINES}).`
        )
    }
    if (owned.length > 0) out = withOwnerLines(out, owned, /[\uac00-\ud7a3]/.test(memory))

    if (addLines.length > 0) {
        const outRoles = memoryLineRoles(out).roles
        const first = outRoles.findIndex((role, index) => role === 'bot' && isBotLine(out[index]))
        const afterLastText = out.reduce((at, line, index) => (line.trim() !== '' ? index + 1 : at), 0)
        out.splice(first >= 0 ? first : afterLastText, 0, ...addLines)
    }
    const endsWithEol = memory === '' || trailing
    const text = out.length === 0 ? '' : out.join(eol) + (endsWithEol ? eol : '')
    const linesBefore = countMemoryLines(memory)
    const linesAfter = countMemoryLines(text)
    if (linesAfter > BOT_TIDY_LINE_CAP && linesAfter >= linesBefore) {
        return refuse('too_long', `MEMORY.md would have ${linesAfter} lines; a session loads ${BOT_TIDY_LINE_CAP}. Retire or merge more.`)
    }
    const warnings = linesAfter > BOT_TIDY_TARGET_LINES ? [`MEMORY.md has ${linesAfter} lines, over the ${BOT_TIDY_TARGET_LINES} a tidy-up aims for.`] : []
    return {
        ok: true,
        plan: {
            text,
            linesBefore,
            linesAfter,
            kept: draft.keep.filter((line) => botKeys.has(lineKey(line))).length,
            merged: { groups: draft.merge.length, lines: mergedAway.length },
            retired,
            mergedAway,
            added: fresh,
            dated: datedInto.size,
            owned: owned.length,
            warnings
        }
    }
}

/**
 * Puts lines at the end of the owner section. Without one it is made under the title and closed with a notes heading,
 * so lines written below it later are not taken for the owner's.
 */
function withOwnerLines(out: string[], owned: string[], korean: boolean): string[] {
    const ownerAt = out.findIndex((line) => OWNER_HEADING.test(line.trim()))
    if (ownerAt >= 0) {
        let end = out.length
        for (let index = ownerAt + 1; index < out.length; index++) {
            if (ANY_SECTION_HEADING.test(out[index].trim())) {
                end = index
                break
            }
        }
        while (end > ownerAt + 1 && out[end - 1].trim() === '') end--
        return [...out.slice(0, end), ...owned, ...out.slice(end)]
    }
    const titled = out.length > 0 && /^#\s/.test(out[0].trim())
    const at = titled ? 1 : 0
    const section = ['', `## ${korean ? '주인' : 'Owner'}`, ...owned, '', `## ${korean ? '기억' : 'Notes'}`]
    if (!titled) section.shift()
    return [...out.slice(0, at), ...section, ...out.slice(at)]
}

/**
 * What a tidy run types to the bot, on one line (it is typed into a terminal). It asks for a draft and nothing else:
 * Autocron waits for the file and CLI Manager checks it and writes MEMORY.md (CronService.awaitTidy).
 */
export const BOT_TIDY_PROMPT =
    '[Memory tidy-up] Read MEMORY.md and write a tidy-up draft to ' +
    BOT_TIDY_DRAFT_FILE +
    ' as JSON: {"keep": [lines kept as they are], "merge": [{"from": [two or more lines], "into": "YYYY-MM-DD the one line they become"}], ' +
    '"retire": [lines moved to memory/archive.md], "add": ["YYYY-MM-DD a new line"]}. Write at most ' +
    BOT_TIDY_MAX_NEW +
    ' new lines in all: every add counts, and so does every merge.into that is not one of its from lines word for word. Past that, put the old lines in keep as they are and write no more this time. ' +
    'Merge only lines that state the same fact; never put different facts into one line to have fewer lines. ' +
    'Copy lines word for word. Every line that starts with a date goes in exactly one of keep, merge.from or retire; ' +
    "lines without a date are your owner's — leave them out, they stay. Retire work state (done, in progress, next): " +
    'it belongs in checklist items. Never write a secret. Write the file once, then stop: do not edit MEMORY.md and do not apply ' +
    'the draft — CLI Manager checks it and writes MEMORY.md itself.'

/** How many lines one tidy-up may take out of a MEMORY.md with `facts` list lines (checkBotTidyDraft's too_many_removed). */
export function botTidyRemovable(facts: number): number {
    return Math.max(Math.ceil(facts / BOT_TIDY_REMOVE_SHARE), facts - BOT_TIDY_TARGET_LINES)
}

/** How much of the last refusal a tidy request repeats — a person_line refusal quotes the whole line. */
export const BOT_TIDY_REFUSAL_SHOWN = 400

/** The numbers a tidy run tells the bot: list lines, dated lines (the bot's), and how many may go this time. */
export function botTidyLimits(memory: string): { facts: number; dated: number; removable: number; ownerSection: boolean; undated: number } {
    const { lines } = splitLines(memory)
    const { roles, ownerSection } = memoryLineRoles(lines)
    const facts = lines.filter((line) => factText(line) !== null).length
    const mine = lines.filter((_, index) => roles[index] === 'bot')
    const dated = mine.filter((line) => isBotLine(line)).length
    return { facts, dated, removable: Math.min(mine.length, botTidyRemovable(facts)), ownerSection, undated: mine.length - dated }
}

/** BOT_TIDY_PROMPT's sentence on whose lines are whose, for a MEMORY.md without an owner section. */
const LEGACY_OWNER_RULE =
    "Every line that starts with a date goes in exactly one of keep, merge.from or retire; lines without a date are your owner's — leave them out, they stay."
const SECTION_OWNER_RULE =
    'Lines under the "## 주인" (or "## Owner") heading are your owner\'s — leave them out, they stay. Every other list line goes in exactly one of ' +
    'keep, merge.from, retire or date; to give a line without a date its date where it stands, put {"from": "the line", "into": "YYYY-MM-DD the same words"} ' +
    'in "date" (end it with a short note in parentheses when the date is a guess).'

/**
 * BOT_TIDY_PROMPT with what the bot cannot see on its own: whose lines are whose, this run's limit, and why the last
 * draft was refused — a bot that is not told writes the same refused draft every night. Still one line.
 */
export function botTidyPrompt(memory: string, lastRefusal?: { code: string; message: string } | null): string {
    const { facts, dated, removable, ownerSection, undated } = botTidyLimits(memory)
    const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
    const request = ownerSection ? BOT_TIDY_PROMPT.replace(LEGACY_OWNER_RULE, SECTION_OWNER_RULE) : BOT_TIDY_PROMPT
    const parts = [
        request,
        `This time: MEMORY.md has ${facts} list lines, ${dated} of yours with a date — take out at most ${removable} (retire + merge.from − one per merge); leave the rest for the next tidy-up.`,
        'Before you retire an open task or a deadline, make sure it is a checklist item, or it is lost.',
        ownerSection
            ? `New lines you write in MEMORY.md start with YYYY-MM-DD.${undated > 0 ? ` ${undated} of your lines have no date — date them.` : ''}`
            : 'New lines you write in MEMORY.md start with YYYY-MM-DD — a line without a date is never tidied.'
    ]
    if (lastRefusal) parts.push(`The last draft was refused (${oneLine(lastRefusal.code)}): ${oneLine(lastRefusal.message).slice(0, BOT_TIDY_REFUSAL_SHOWN)}`)
    return parts.join(' ')
}
