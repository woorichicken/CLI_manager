import { createHash, randomBytes } from 'crypto'
import { appendFileSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { BOT_MEMORY_FILE } from '../shared/bots'
import {
    BOT_MEMORY_ARCHIVE_FILE,
    BOT_TIDY_APPLIED_FOLDER,
    BOT_TIDY_DRAFT_FILE,
    BOT_TIDY_DRAFT_MAX_BYTES,
    BOT_TIDY_HISTORY_FOLDER,
    BOT_TIDY_LOG_FILE,
    checkBotTidyDraft,
    countMemoryLines,
    readBotTidyDraft,
    type BotMemoryView,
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
    merged: number
    retired: string[]
    added: number
    linesBefore: number
    linesAfter: number
    history: string
    after: string
    archive: { existed: boolean; after: string; appended: string }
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

const sha = (text: string): string => createHash('sha256').update(text).digest('hex')

function refusedHere(path: string): ControlApiError {
    return new ControlApiError(409, 'not_plain', `${path} is a link or not a plain file/folder — a bot's memory is never read or written through one.`)
}

/** Each folder of `rel` under the home, a plain folder (made 0700 when `create`); a link anywhere is refused. */
function homeFolder(home: string, rel: string, create: boolean): string {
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

/** A home file's text, null when it is not there. A link, or a file under a link, is refused. */
function readHomeFile(home: string, rel: string, maxBytes?: number): string | null {
    homeFolder(home, parentOf(rel), false)
    const path = join(home, rel)
    if (!entryExists(path)) return null
    if (!isPlainFile(path)) throw refusedHere(path)
    if (maxBytes !== undefined && lstatSync(path).size > maxBytes) {
        throw new ControlApiError(400, 'bad_draft', `${rel} is larger than ${maxBytes} bytes.`)
    }
    return readFileSync(path, 'utf-8')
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

/** Lines tidy-ups retired that are still retired — an undone tidy-up's lines came back. */
function retiredLines(entries: LogEntry[]): BotTidyRetired[] {
    const undone = new Set(entries.filter((entry): entry is UndoEntry => entry.kind === 'undo').map((entry) => entry.id))
    return entries
        .filter((entry): entry is ApplyEntry => entry.kind === 'apply' && !undone.has(entry.id) && Array.isArray(entry.retired))
        .flatMap((entry) => entry.retired.map((line) => ({ line, at: entry.at })))
}

function readMemory(home: string): string {
    return readHomeFile(home, BOT_MEMORY_FILE) ?? ''
}

export function botMemoryView(home: string): BotMemoryView {
    const memory = readMemory(home)
    const entries = readLog(home)
    const last = undoable(entries)
    const changed = last !== null && sha(memory) !== last.after
    const undone = new Set(entries.filter((entry): entry is UndoEntry => entry.kind === 'undo').map((entry) => entry.id))
    const tidied = [...entries].reverse().find((entry): entry is ApplyEntry => entry.kind === 'apply' && !undone.has(entry.id))
    const newest = entries[entries.length - 1]
    return {
        lines: countMemoryLines(memory),
        tidiedAt: tidied?.at ?? null,
        canUndo: last !== null && !changed,
        changedSinceTidy: changed,
        lastRefusal: newest?.kind === 'refused' ? { at: newest.at, code: newest.code, message: newest.message } : null
    }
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

function refusal(refused: BotTidyRefusal): ControlApiError {
    return new ControlApiError(400, refused.code, refused.message, refused.lines ? { lines: refused.lines } : undefined)
}

/**
 * Checks a tidy-up draft (`draft` from the request, else the home's `.climanager/tidy/draft.json`) against MEMORY.md
 * as it is now and, unless `dry`, writes it: MEMORY.md as it was goes to `history/<id>.md`, the lines it retires and
 * merges away to the end of `memory/archive.md`, then MEMORY.md is replaced, and log.jsonl gets one line. The draft
 * file moves to `applied/<id>.json`. A refused draft is logged and thrown (400 with its code).
 */
export function tidyBotMemory(home: string, input: { draft?: unknown; dry?: boolean; now?: number }): BotTidyResult {
    const now = input.now ?? Date.now()
    const dry = input.dry === true
    let draftFrom: 'request' | 'file' = 'request'
    let raw = input.draft
    if (raw === undefined) {
        draftFrom = 'file'
        const text = readHomeFile(home, BOT_TIDY_DRAFT_FILE, BOT_TIDY_DRAFT_MAX_BYTES)
        if (text === null) throw new ControlApiError(404, 'no_draft', `No ${BOT_TIDY_DRAFT_FILE} in the bot's home — write the draft there, or send it as draft.`)
        try {
            raw = JSON.parse(text)
        } catch {
            const refused = { code: 'bad_draft' as const, message: `${BOT_TIDY_DRAFT_FILE} is not JSON.` }
            if (!dry) appendLog(home, { kind: 'refused', at: now, ...refused })
            throw refusal(refused)
        }
    }
    const memory = readMemory(home)
    const entries = readLog(home)
    const read = readBotTidyDraft(raw)
    const checked = read.ok ? checkBotTidyDraft(memory, read.draft, { looksSecret, retired: retiredLines(entries), now }) : read
    if (!checked.ok) {
        if (!dry) appendLog(home, { kind: 'refused', at: now, code: checked.refusal.code, message: checked.refusal.message })
        throw refusal(checked.refusal)
    }
    const plan = checked.plan
    const result: BotTidyResult = {
        dry,
        applied: false,
        linesBefore: plan.linesBefore,
        linesAfter: plan.linesAfter,
        kept: plan.kept,
        merged: plan.merged,
        retired: plan.retired,
        added: plan.added,
        warnings: plan.warnings,
        draftFrom
    }
    if (dry) return result

    const id = tidyId(now)
    const history = `${BOT_TIDY_HISTORY_FOLDER}/${id}.md`
    writeHomeFile(home, history, memory)
    const today = localDate(now)
    const archivedLines = [...plan.retired.map((line) => `${line} · retired ${today}`), ...plan.mergedAway.map((line) => `${line} · merged ${today}`)]
    const archiveBefore = readHomeFile(home, BOT_MEMORY_ARCHIVE_FILE)
    let archiveAfter = archiveBefore ?? ''
    let appended = ''
    if (archivedLines.length > 0) {
        if (archiveBefore !== null) writeHomeFile(home, `${BOT_TIDY_HISTORY_FOLDER}/${id}.archive.md`, archiveBefore)
        const start = archiveBefore === null ? `${ARCHIVE_HEADING}\n` : archiveBefore === '' || archiveBefore.endsWith('\n') ? archiveBefore : `${archiveBefore}\n`
        appended = `${archivedLines.join('\n')}\n`
        archiveAfter = start + appended
        writeHomeFile(home, BOT_MEMORY_ARCHIVE_FILE, archiveAfter, 0o644)
    }
    writeHomeFile(home, BOT_MEMORY_FILE, plan.text, 0o644)
    appendLog(home, {
        kind: 'apply',
        id,
        at: now,
        kept: plan.kept,
        merged: plan.merged.lines,
        retired: plan.retired.map((line) => line.trim()),
        added: plan.added.length,
        linesBefore: plan.linesBefore,
        linesAfter: plan.linesAfter,
        history,
        after: sha(plan.text),
        archive: { existed: archiveBefore !== null, after: sha(archiveAfter), appended }
    })
    const applied = `${BOT_TIDY_APPLIED_FOLDER}/${id}.json`
    if (draftFrom === 'file') {
        homeFolder(home, BOT_TIDY_APPLIED_FOLDER, true)
        renameSync(join(home, BOT_TIDY_DRAFT_FILE), join(home, applied))
    } else {
        writeHomeFile(home, applied, `${JSON.stringify(raw, null, 2)}\n`)
    }
    return { ...result, applied: true, id }
}

/**
 * Reverts the last tidy-up: MEMORY.md back to its history copy (byte for byte) and the lines it added to the archive
 * taken out. Refused when MEMORY.md changed after it (409 memory_changed — a person's or the bot's edit is not
 * overwritten) and when the last thing done was no tidy-up (409 nothing_to_undo — one step only).
 */
export function undoBotMemoryTidy(home: string, now = Date.now()): BotUndoResult {
    const entries = readLog(home)
    const last = undoable(entries)
    if (!last) throw new ControlApiError(409, 'nothing_to_undo', 'There is no tidy-up to undo (Undo goes back one tidy-up).')
    const memory = readMemory(home)
    if (sha(memory) !== last.after) {
        throw new ControlApiError(409, 'memory_changed', 'MEMORY.md changed after the tidy-up — Undo would overwrite that edit, so it is refused.')
    }
    const before = readHomeFile(home, last.history)
    if (before === null) throw new ControlApiError(409, 'history_missing', `${last.history} is gone — the tidy-up cannot be undone.`)
    if (last.archive.appended) {
        const archive = readHomeFile(home, BOT_MEMORY_ARCHIVE_FILE)
        if (archive !== null && sha(archive) === last.archive.after) {
            if (last.archive.existed) {
                const copy = readHomeFile(home, `${BOT_TIDY_HISTORY_FOLDER}/${last.id}.archive.md`)
                if (copy !== null) writeHomeFile(home, BOT_MEMORY_ARCHIVE_FILE, copy, 0o644)
            } else {
                rmSync(join(home, BOT_MEMORY_ARCHIVE_FILE), { force: true })
            }
        } else if (archive !== null && archive.includes(last.archive.appended)) {
            writeHomeFile(home, BOT_MEMORY_ARCHIVE_FILE, archive.replace(last.archive.appended, ''), 0o644)
        }
    }
    writeHomeFile(home, BOT_MEMORY_FILE, before, 0o644)
    appendLog(home, { kind: 'undo', id: last.id, at: now })
    return { undone: last.id, lines: countMemoryLines(before) }
}
