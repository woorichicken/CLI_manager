import { createHash, randomBytes } from 'crypto'
import { appendFileSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'fs'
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
    checkBotTidyDraft,
    countMemoryLines,
    readBotTidyDraft,
    type BotMemoryView,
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

/** Lines tidy-ups retired or merged away that are still gone — an undone tidy-up's lines came back. */
function retiredLines(entries: LogEntry[]): BotTidyRetired[] {
    const undone = new Set(entries.filter((entry): entry is UndoEntry => entry.kind === 'undo').map((entry) => entry.id))
    const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((line): line is string => typeof line === 'string') : [])
    return entries
        .filter((entry): entry is ApplyEntry => entry.kind === 'apply' && !undone.has(entry.id))
        .flatMap((entry) => [...list(entry.retired), ...list(entry.mergedAway)].map((line) => ({ line, at: entry.at })))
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

const LOCK_FILE = `${BOT_TIDY_FOLDER}/lock`

function processAlive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM'
    }
}

/**
 * Runs `work` holding the home's tidy lock — a file made with O_EXCL, so two apps sharing a bots folder never write
 * one bot's memory at once. A lock older than BOT_TIDY_LOCK_STALE_MS, or whose process is gone, is taken over.
 */
function withTidyLock<T>(home: string, now: number, work: () => T): T {
    homeFolder(home, BOT_TIDY_FOLDER, true)
    const path = join(home, LOCK_FILE)
    const token = `${process.pid} ${now} ${randomBytes(4).toString('hex')}`
    const take = (): boolean => {
        try {
            const fd = openSync(path, 'wx', PRIVATE_FILE_MODE)
            try {
                writeFileSync(fd, token)
            } finally {
                closeSync(fd)
            }
            return true
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            return false
        }
    }
    if (!take()) {
        if (!isPlainFile(path)) throw refusedHere(path)
        const [pidText] = readFileSync(path, 'utf-8').split(' ')
        const pid = Number(pidText)
        const stale = Date.now() - lstatSync(path).mtimeMs > BOT_TIDY_LOCK_STALE_MS || !Number.isInteger(pid) || pid <= 0 || !processAlive(pid)
        if (!stale) throw new ControlApiError(409, 'tidy_busy', "Another tidy-up or undo of this bot's memory is running. Try again in a moment.")
        rmSync(path, { force: true })
        if (!take()) throw new ControlApiError(409, 'tidy_busy', "Another tidy-up or undo of this bot's memory is running. Try again in a moment.")
    }
    const ours = (): boolean => {
        try {
            return readFileSync(path, 'utf-8') === token
        } catch {
            return false
        }
    }
    try {
        return work()
    } finally {
        if (ours()) rmSync(path, { force: true })
    }
}

function memoryChanged(): ControlApiError {
    return new ControlApiError(409, 'memory_changed', 'MEMORY.md changed while the tidy-up was being checked — nothing was written. Try again.')
}

/** A file beside its destination under a new name, for a rename into place later. */
function stage(folder: string, body: string, mode: number): string {
    const temp = join(folder, `.tidy-${randomBytes(6).toString('hex')}.tmp`)
    writeFileSync(temp, body, { mode, flag: 'wx' })
    return temp
}

function fileMode(path: string, fallback: number): number {
    return entryExists(path) ? lstatSync(path).mode & 0o777 : fallback
}

/** A destination that may be written: absent, or a plain file. */
function plainOrAbsent(path: string): void {
    if (entryExists(path) && !isPlainFile(path)) throw refusedHere(path)
}

/**
 * Checks a tidy-up draft (`draft` from the request, else the home's `.climanager/tidy/draft.json`) against MEMORY.md
 * as it is now and, unless `dry`, writes it under the home's tidy lock: every destination is checked first, then
 * `history/<id>.md` (MEMORY.md as it was) and the new archive, MEMORY.md and the draft as read are staged, MEMORY.md
 * is renamed into place if it is still what was checked (else 409 memory_changed), then the archive and the draft,
 * and log.jsonl gets one line. A failure after MEMORY.md moved puts it back. A refused draft is logged and thrown.
 */
export function tidyBotMemory(home: string, input: { draft?: unknown; dry?: boolean; now?: number; afterCheck?: () => void }): BotTidyResult {
    const now = input.now ?? Date.now()
    if (input.dry === true) return checkDraft(home, input.draft, now, true).result
    return withTidyLock(home, now, () => {
        const { result, plan, memory, draft, draftFrom } = checkDraft(home, input.draft, now, false)
        input.afterCheck?.()
        return applyPlan(home, { result, plan: plan!, memory, draft: draft!, draftFrom, now })
    })
}

interface Checked {
    result: BotTidyResult
    plan?: BotTidyPlan
    memory: string
    draft?: BotTidyDraft
    draftFrom: 'request' | 'file'
}

function checkDraft(home: string, given: unknown, now: number, dry: boolean): Checked {
    let draftFrom: 'request' | 'file' = 'request'
    let raw = given
    const refuseAndLog = (refused: BotTidyRefusal): never => {
        if (!dry) appendLog(home, { kind: 'refused', at: now, code: refused.code, message: refused.message })
        throw refusal(refused)
    }
    if (raw === undefined) {
        draftFrom = 'file'
        const text = readHomeFile(home, BOT_TIDY_DRAFT_FILE, BOT_TIDY_DRAFT_MAX_BYTES)
        if (text === null) throw new ControlApiError(404, 'no_draft', `No ${BOT_TIDY_DRAFT_FILE} in the bot's home — write the draft there, or send it as draft.`)
        try {
            raw = JSON.parse(text)
        } catch {
            refuseAndLog({ code: 'bad_draft', message: `${BOT_TIDY_DRAFT_FILE} is not JSON.` })
        }
    }
    const memory = readMemory(home)
    const read = readBotTidyDraft(raw)
    if (!read.ok) return refuseAndLog(read.refusal)
    const checked = checkBotTidyDraft(memory, read.draft, { looksSecret, retired: retiredLines(readLog(home)), now })
    if (!checked.ok) return refuseAndLog(checked.refusal)
    const plan = checked.plan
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
            warnings: plan.warnings,
            draftFrom
        },
        plan,
        memory,
        draft: read.draft,
        draftFrom
    }
}

function applyPlan(
    home: string,
    { result, plan, memory, draft, draftFrom, now }: { result: BotTidyResult; plan: BotTidyPlan; memory: string; draft: BotTidyDraft; draftFrom: 'request' | 'file'; now: number }
): BotTidyResult {
    const id = tidyId(now)
    const history = `${BOT_TIDY_HISTORY_FOLDER}/${id}.md`
    const today = localDate(now)
    const archivedLines = [...plan.retired.map((line) => `${line} · retired ${today}`), ...plan.mergedAway.map((line) => `${line} · merged ${today}`)]

    const memoryPath = join(home, BOT_MEMORY_FILE)
    const archivePath = join(home, BOT_MEMORY_ARCHIVE_FILE)
    const draftPath = join(home, BOT_TIDY_DRAFT_FILE)
    const historyFolder = homeFolder(home, BOT_TIDY_HISTORY_FOLDER, true)
    const appliedFolder = homeFolder(home, BOT_TIDY_APPLIED_FOLDER, true)
    const memoryFolder = archivedLines.length > 0 ? homeFolder(home, parentOf(BOT_MEMORY_ARCHIVE_FILE), true) : null
    plainOrAbsent(memoryPath)
    plainOrAbsent(archivePath)
    if (draftFrom === 'file') plainOrAbsent(draftPath)
    const appliedPath = join(appliedFolder, `${id}.json`)
    if (entryExists(appliedPath)) throw refusedHere(appliedPath)
    if (readMemory(home) !== memory) throw memoryChanged()

    const archiveBefore = memoryFolder ? readHomeFile(home, BOT_MEMORY_ARCHIVE_FILE) : null
    const prefix = archiveBefore === null ? `${ARCHIVE_HEADING}\n` : archiveBefore === '' || archiveBefore.endsWith('\n') ? archiveBefore : `${archiveBefore}\n`
    const appended = archivedLines.length > 0 ? `${archivedLines.join('\n')}\n` : ''

    const staged: string[] = []
    const written: string[] = []
    let memoryMoved = false
    let archiveMoved = false
    try {
        const historyPath = join(historyFolder, `${id}.md`)
        writeFileSync(historyPath, memory, { mode: PRIVATE_FILE_MODE, flag: 'wx' })
        written.push(historyPath)
        if (archiveBefore !== null) {
            const copy = join(historyFolder, `${id}.archive.md`)
            writeFileSync(copy, archiveBefore, { mode: PRIVATE_FILE_MODE, flag: 'wx' })
            written.push(copy)
        }
        const archiveTemp = memoryFolder && appended ? stage(memoryFolder, prefix + appended, fileMode(archivePath, 0o644)) : null
        if (archiveTemp) staged.push(archiveTemp)
        const memoryTemp = stage(home, plan.text, fileMode(memoryPath, 0o644))
        staged.push(memoryTemp)
        const appliedTemp = stage(appliedFolder, `${JSON.stringify(draft, null, 2)}\n`, PRIVATE_FILE_MODE)
        staged.push(appliedTemp)

        if (readMemory(home) !== memory) throw memoryChanged()
        renameSync(memoryTemp, memoryPath)
        memoryMoved = true
        if (archiveTemp) {
            if ((readHomeFile(home, BOT_MEMORY_ARCHIVE_FILE) ?? null) !== archiveBefore) throw new ControlApiError(409, 'archive_changed', 'memory/archive.md changed during the tidy-up — nothing was kept. Try again.')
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
    if (draftFrom === 'file') rmSync(draftPath, { force: true })
    return { ...result, applied: true, id }
}

/**
 * Reverts the last tidy-up under the home's tidy lock: MEMORY.md back to its history copy (byte for byte) and the
 * lines it added to the archive taken out. Refused — before anything is written — when MEMORY.md changed after it
 * (409 memory_changed), when the archive's part before or of the tidy-up's lines changed (409 archive_changed), and
 * when the last thing done was no tidy-up (409 nothing_to_undo — one step only).
 */
export function undoBotMemoryTidy(home: string, now = Date.now()): BotUndoResult {
    return withTidyLock(home, now, () => undoNow(home, now))
}

function undoNow(home: string, now: number): BotUndoResult {
    const last = undoable(readLog(home))
    if (!last) throw new ControlApiError(409, 'nothing_to_undo', 'There is no tidy-up to undo (Undo goes back one tidy-up).')
    const memory = readMemory(home)
    if (sha(memory) !== last.after) {
        throw new ControlApiError(409, 'memory_changed', 'MEMORY.md changed after the tidy-up — Undo would overwrite that edit, so it is refused.')
    }
    const before = readHomeFile(home, last.history)
    if (before === null) throw new ControlApiError(409, 'history_missing', `${last.history} is gone — the tidy-up cannot be undone.`)
    const archivePath = join(home, BOT_MEMORY_ARCHIVE_FILE)
    const memoryPath = join(home, BOT_MEMORY_FILE)
    plainOrAbsent(memoryPath)
    let archiveAfterUndo: string | null | undefined
    if (last.archive?.appended) {
        const { start, appended, prefix, existed } = last.archive
        const archive = readHomeFile(home, BOT_MEMORY_ARCHIVE_FILE)
        const unchanged = archive !== null && archive.slice(start, start + appended.length) === appended && sha(archive.slice(0, start)) === prefix
        if (!unchanged) {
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
    try {
        const memoryTemp = stage(home, before, fileMode(memoryPath, 0o644))
        staged.push(memoryTemp)
        const archiveTemp = typeof archiveAfterUndo === 'string' ? stage(homeFolder(home, parentOf(BOT_MEMORY_ARCHIVE_FILE), false), archiveAfterUndo, fileMode(archivePath, 0o644)) : null
        if (archiveTemp) staged.push(archiveTemp)
        if (sha(readMemory(home)) !== last.after) throw new ControlApiError(409, 'memory_changed', 'MEMORY.md changed during the undo — nothing was written.')
        renameSync(memoryTemp, memoryPath)
        try {
            if (archiveTemp) renameSync(archiveTemp, archivePath)
            else if (archiveAfterUndo === null) rmSync(archivePath, { force: true })
            appendLog(home, { kind: 'undo', id: last.id, at: now })
        } catch (error) {
            writeHomeFile(home, BOT_MEMORY_FILE, memory, fileMode(memoryPath, 0o644))
            throw error
        }
    } finally {
        for (const path of staged) rmSync(path, { force: true })
    }
    return { undone: last.id, lines: countMemoryLines(before) }
}

/**
 * Where a tidy run stands since `since` (Autocron's tidy task): the bot wrote a draft (settled), or a tidy-up was
 * applied or refused another way (`clim bot tidy apply`), or nothing yet.
 */
export function tidyRunState(home: string, since: number, settleMs: number, now = Date.now()): 'draft' | 'pending' | { applied: number } | { refused: { code: string; message: string } } {
    const view = botMemoryView(home)
    if (view.tidiedAt !== null && view.tidiedAt >= since) return { applied: view.tidiedAt }
    if (view.lastRefusal && view.lastRefusal.at >= since) return { refused: view.lastRefusal }
    homeFolder(home, parentOf(BOT_TIDY_DRAFT_FILE), false)
    const path = join(home, BOT_TIDY_DRAFT_FILE)
    if (!entryExists(path)) return 'pending'
    if (!isPlainFile(path)) throw refusedHere(path)
    const changed = lstatSync(path).mtimeMs
    return changed >= since && now - changed >= settleMs ? 'draft' : 'pending'
}
