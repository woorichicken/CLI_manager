import { createHash, randomBytes } from 'crypto'
import { closeSync, constants as fsConstants, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, isAbsolute, join, relative, sep } from 'path'
import {
    BOT_COMMAND_RULE,
    BOT_CONFIG_FILE,
    BOT_DEFAULT_COMMAND,
    BOT_MEMORY_FILE,
    BOT_SESSION_FILE,
    BOT_SOUL_FILE,
    BOT_SOUL_MAX,
    BOT_TEXT_SHOWN_MAX,
    botCommandProgram,
    isBotsFolder,
    isBotCommand,
    isBotName,
    type BotCommandFixed,
    type BotDetails,
    type BotSessionRecord,
    type BotTextFile,
    type BotTextFixed
} from '../shared/bots'
import { botTextRevision, shownBotLines } from './botText'
import { maskSecretLines } from './maskSecrets'

const PRIVATE_DIR_MODE = 0o700
const PRIVATE_FILE_MODE = 0o600

/**
 * The folder bots live in: Settings `botsFolder` when it is an absolute path (or starts with `~/`),
 * else `$CLIMANAGER_HOME/bots`, else `~/.climanager/bots`.
 */
export function botsRoot(botsFolder: string | undefined, env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
    const chosen = botsFolder?.trim()
    if (chosen && isBotsFolder(chosen)) {
        if (chosen === '~') return home
        if (chosen.startsWith('~/')) return join(home, chosen.slice(2))
        if (isAbsolute(chosen)) return chosen
    }
    return join(env.CLIMANAGER_HOME || join(home, '.climanager'), 'bots')
}

export function botHome(root: string, name: string): string {
    return join(root, name)
}

/** A plain file — a link is not followed (it could point anywhere). */
export function isPlainFile(path: string): boolean {
    try {
        return lstatSync(path).isFile()
    } catch {
        return false
    }
}

export function isPlainDirectory(path: string): boolean {
    try {
        return lstatSync(path).isDirectory()
    } catch {
        return false
    }
}

/** The home's real path is inside the root's (the root itself may be a link, as /tmp is on macOS). */
function insideRoot(root: string, home: string): boolean {
    try {
        const from = relative(realpathSync(root), realpathSync(home))
        return from !== '' && !from.startsWith('..') && !isAbsolute(from) && !from.includes(`..${sep}`)
    } catch {
        return false
    }
}

/**
 * A bot is a folder under the root — not a link — whose name passes `isBotName` and that holds a SOUL.md
 * that is not a link either. `<root>/ops -> /elsewhere` is no bot: its files would be read and written there.
 */
export function botExists(root: string, name: string): boolean {
    if (!isBotName(name)) return false
    const home = botHome(root, name)
    return isPlainDirectory(home) && insideRoot(root, home) && isPlainFile(join(home, BOT_SOUL_FILE)) && !entryExists(join(home, STAGING_MARK))
}

/** Bot names under the root, sorted. A missing root is no bots. */
export function listBotNames(root: string, now = Date.now()): string[] {
    let names: string[]
    try {
        names = readdirSync(root)
    } catch {
        return []
    }
    removeStaleStaging(root, names, now)
    return names.filter((name) => botExists(root, name)).sort()
}

/** The bots in `root`, read only: no working folder of a creation is cleared (`listBotNames` clears them). */
export function readBotNames(root: string): string[] {
    try {
        return readdirSync(root).filter((name) => botExists(root, name)).sort()
    } catch {
        return []
    }
}

/** createBotHome's own working folder: `.new-<bot name>-<12 hex>`. */
const STAGING_NAME = /^\.new-[a-z0-9][a-z0-9-]{0,31}-[0-9a-f]{12}$/
/** A working folder this old was left by a creation that never finished (the app was killed while writing). */
export const STAGING_STALE_MS = 10 * 60 * 1000
/**
 * The mark createBotHome writes first in its working folder and in the home it is filling, removed once SOUL.md is
 * in: a first line of its own, then what the app writes there — each file's name, size and sha256. A folder is cleared
 * only while it holds this mark and nothing but those files, unchanged.
 */
export const STAGING_MARK = '.climanager-staging'
export const STAGING_MARK_TEXT = 'climanager bot home in the making\n'
interface MarkedFile {
    name: string
    size: number
    sha256: string
}

function sha256(body: Buffer | string): string {
    return createHash('sha256').update(body).digest('hex')
}

/** The mark's text for these files and bodies. */
export function stagingMarkText(files: Array<{ name: string; body: string }>): string {
    const marked: MarkedFile[] = files.map(({ name, body }) => ({ name, size: Buffer.byteLength(body), sha256: sha256(body) }))
    return `${STAGING_MARK_TEXT}${JSON.stringify({ files: marked })}\n`
}
const OUR_FILES = new Set([STAGING_MARK, BOT_SOUL_FILE, BOT_MEMORY_FILE, BOT_CONFIG_FILE])

/** Where clearLeftHalfway moves a folder before taking it apart; one left there is tidied by the next list. */
const REMOVING_NAME = /^\.climanager-removing-[0-9a-f]{12}$/

interface HalfwayLook {
    dev: number
    ino: number
    markIno: number
    markMtimeMs: number
}

/**
 * The mark in a folder: a plain file starting with our line. `files` is what it says the app wrote — null when that
 * part is missing or unreadable, and then nothing there counts as the app's.
 */
function markIn(path: string): { ino: number; mtimeMs: number; files: Map<string, MarkedFile> | null } | null {
    const mark = join(path, STAGING_MARK)
    try {
        const entry = lstatSync(mark)
        if (!entry.isFile()) return null
        const text = readFileSync(mark, 'utf-8')
        if (!text.startsWith(STAGING_MARK_TEXT)) return null
        let files: Map<string, MarkedFile> | null = null
        try {
            const listed = (JSON.parse(text.slice(STAGING_MARK_TEXT.length)) as { files?: unknown }).files
            if (Array.isArray(listed) && listed.every((f) => f && typeof f.name === 'string' && OUR_FILES.has(f.name) && f.name !== STAGING_MARK && typeof f.size === 'number' && typeof f.sha256 === 'string')) {
                files = new Map((listed as MarkedFile[]).map((f) => [f.name, f]))
            }
        } catch {
            files = null
        }
        return { ino: entry.ino, mtimeMs: entry.mtimeMs, files }
    } catch {
        return null
    }
}

/** The file is the one the mark lists, as the app wrote it. */
function asMarked(path: string, marked: MarkedFile | undefined): boolean {
    if (!marked || !isPlainFile(path)) return false
    try {
        const body = readFileSync(path)
        return body.length === marked.size && sha256(body) === marked.sha256
    } catch {
        return false
    }
}

/**
 * A plain folder holding our mark (older than STAGING_STALE_MS) and nothing but the files it lists, each as the app
 * wrote it (size and sha256): a creation left halfway. A file someone changed — MEMORY.md written to — makes it theirs.
 */
function lookHalfway(path: string, now: number): HalfwayLook | null {
    try {
        const folder = lstatSync(path)
        if (!folder.isDirectory()) return null
        const mark = markIn(path)
        if (!mark || !mark.files || now - mark.mtimeMs < STAGING_STALE_MS) return null
        const files = mark.files
        if (!readdirSync(path).every((name) => name === STAGING_MARK || asMarked(join(path, name), files.get(name)))) return null
        return { dev: folder.dev, ino: folder.ino, markIno: mark.ino, markMtimeMs: mark.mtimeMs }
    } catch {
        return null
    }
}

function sameLook(a: HalfwayLook, b: HalfwayLook | null): boolean {
    return b !== null && a.dev === b.dev && a.ino === b.ino && a.markIno === b.markIno && a.markMtimeMs === b.markMtimeMs
}

/** Test seams: between the first look and the move, and between the second look and taking it apart. */
export interface ClearHooks {
    afterLook?(path: string): void
    beforeTakingApart?(aside: string): void
    beforePutBack?(path: string): void
}

/**
 * Clears a folder left halfway — never with a recursive delete. It is looked at, moved aside under a name of its own,
 * looked at again there (the same folder and mark, by dev/ino and the mark's age, still only our files), then each of
 * our files is unlinked — the mark last — and the folder removed with rmdir, which fails on anything left in it. Any
 * failure after the move puts it back under its name; when that name is taken it stays aside, logged, and the next
 * list tries again.
 */
export function clearLeftHalfway(root: string, path: string, now: number, hooks: ClearHooks = {}): boolean {
    const before = lookHalfway(path, now)
    if (!before) return false
    hooks.afterLook?.(path)
    const aside = join(root, `.climanager-removing-${randomBytes(6).toString('hex')}`)
    try {
        renameSync(path, aside)
    } catch {
        return false
    }
    const stayAside = (): false => {
        console.warn(`[bots] ${aside} was not cleared and could not go back to ${path}; the next list tries again.`)
        return false
    }
    const putBack = (): false => {
        try {
            mkdirSync(path)
        } catch {
            return stayAside()
        }
        hooks.beforePutBack?.(path)
        try {
            renameSync(aside, path)
            return false
        } catch {
            try {
                rmdirSync(path)
            } catch {
                // someone's files are in it now: theirs
            }
            return stayAside()
        }
    }
    try {
        if (!sameLook(before, lookHalfway(aside, now))) return putBack()
        hooks.beforeTakingApart?.(aside)
        const ours = readdirSync(aside).filter((name) => name !== STAGING_MARK && OUR_FILES.has(name) && isPlainFile(join(aside, name)))
        for (const name of ours) unlinkSync(join(aside, name))
        if (isPlainFile(join(aside, STAGING_MARK))) unlinkSync(join(aside, STAGING_MARK))
        rmdirSync(aside)
        return true
    } catch {
        return putBack()
    }
}

/**
 * Takes apart a folder this call made: our files unlinked one by one (the mark last), then rmdir. Anything else in
 * it stays, and so does the folder — nothing here deletes recursively.
 */
function takeApartOurs(dir: string): void {
    try {
        for (const name of readdirSync(dir)) {
            if (name !== STAGING_MARK && OUR_FILES.has(name) && isPlainFile(join(dir, name))) unlinkSync(join(dir, name))
        }
        if (isPlainFile(join(dir, STAGING_MARK))) unlinkSync(join(dir, STAGING_MARK))
        rmdirSync(dir)
    } catch {
        // gone already, or someone's file is in it: left as it is
    }
}

function removeStaleStaging(root: string, names: string[], now: number): void {
    for (const name of names) {
        if (!STAGING_NAME.test(name) && !REMOVING_NAME.test(name) && !isBotName(name)) continue
        try {
            clearLeftHalfway(root, join(root, name), now)
        } catch {
            // gone already, or not ours to read
        }
    }
}

/**
 * Bot-named folders still holding the mark that were not cleared — a creation left halfway with a person's file in it,
 * or one still in the making. They are no bots, and their names cannot be made until someone looks.
 */
export function listIncompleteHomes(root: string): Array<{ name: string; path: string }> {
    let names: string[]
    try {
        names = readdirSync(root)
    } catch {
        return []
    }
    return names
        .filter((name) => isBotName(name) && isPlainDirectory(join(root, name)) && entryExists(join(root, name, STAGING_MARK)))
        .sort()
        .map((name) => ({ name, path: join(root, name) }))
}

export type CreateBotResult =
    | { ok: true; home: string }
    | { ok: false; code: 'bad_name' | 'bad_request' | 'bot_exists' | 'bot_home_incomplete'; message: string }

/** Anything at the path, a dangling link included. */
export function entryExists(path: string): boolean {
    try {
        lstatSync(path)
        return true
    } catch {
        return false
    }
}

function soulTemplate(name: string): string {
    return `# ${name}\n\nWho I am and what I do — write it here.\n`
}

/**
 * Makes a bot's home: the folder, SOUL.md (the given text or a short template), an empty MEMORY.md, and
 * bot.json when a command is given. An existing folder of that name is refused — it is the person's.
 * The files are written in a hidden folder beside it; the name is then claimed with mkdir (which never takes a
 * folder someone else made meanwhile — that is `bot_exists`) and the files moved in, SOUL.md last, so a failure
 * halfway leaves no half home that reads as a bot.
 */
export function createBotHome(
    root: string,
    input: { name: unknown; soul?: unknown; command?: unknown },
    write: (file: string, body: string) => void = (file, body) => writeFileSync(file, body),
    beforeClaim: () => void = () => undefined,
    afterClaim: (home: string) => void = () => undefined
): CreateBotResult {
    if (!isBotName(input.name)) {
        return { ok: false, code: 'bad_name', message: 'name must be lowercase letters, digits and dashes (1–32, starting with a letter or digit).' }
    }
    if (input.soul !== undefined && input.soul !== null && typeof input.soul !== 'string') {
        return { ok: false, code: 'bad_request', message: 'soul must be a string.' }
    }
    if (typeof input.soul === 'string' && input.soul.length > BOT_SOUL_MAX) {
        return { ok: false, code: 'bad_request', message: `soul is limited to ${BOT_SOUL_MAX} characters.` }
    }
    let command: string | undefined
    if (input.command !== undefined && input.command !== null && input.command !== '') {
        if (!isBotCommand(input.command)) {
            return {
                ok: false,
                code: 'bad_request',
                message: BOT_COMMAND_RULE
            }
        }
        command = input.command.trim()
    }
    const home = botHome(root, input.name)
    const taken: CreateBotResult = { ok: false, code: 'bot_exists', message: `${home} already exists.` }
    mkdirSync(root, { recursive: true })
    try {
        removeStaleStaging(root, readdirSync(root), Date.now())
    } catch {
        // the root could not be listed: nothing to tidy
    }
    if (entryExists(home)) {
        const stale = markIn(home)
        if (stale && Date.now() - stale.mtimeMs >= STAGING_STALE_MS) {
            return {
                ok: false,
                code: 'bot_home_incomplete',
                message: `${home} is a bot home whose creation never finished, and it holds a file the app did not write. Check that folder, then move or delete it.`
            }
        }
        return taken
    }
    const soul = typeof input.soul === 'string' && input.soul.trim() ? input.soul : soulTemplate(input.name)
    const bodies = [
        { name: BOT_MEMORY_FILE, body: '' },
        ...(command ? [{ name: BOT_CONFIG_FILE, body: `${JSON.stringify({ command }, null, 2)}\n` }] : []),
        { name: BOT_SOUL_FILE, body: soul.endsWith('\n') ? soul : `${soul}\n` }
    ]
    const markText = stagingMarkText(bodies)
    const staging = join(root, `.new-${input.name}-${randomBytes(6).toString('hex')}`)
    mkdirSync(staging)
    try {
        writeFileSync(join(staging, STAGING_MARK), markText, { flag: 'wx' })
        for (const { name, body } of bodies) write(join(staging, name), body)
        beforeClaim()
        try {
            mkdirSync(home)
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') return taken
            throw error
        }
        afterClaim(home)
        const placed: Array<{ name: string; ino: number }> = []
        const removePlaced = (): void => {
            for (const { name, ino } of [...placed].reverse()) {
                try {
                    if (lstatSync(join(home, name)).ino === ino) unlinkSync(join(home, name))
                } catch {
                    // gone already
                }
            }
            try {
                rmdirSync(home)
            } catch {
                // someone's file is in it: theirs
            }
        }
        try {
            writeFileSync(join(home, STAGING_MARK), markText, { flag: 'wx' })
            placed.push({ name: STAGING_MARK, ino: lstatSync(join(home, STAGING_MARK)).ino })
            for (const { name } of bodies) {
                const from = join(staging, name)
                try {
                    linkSync(from, join(home, name))
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
                    removePlaced()
                    return taken
                }
                placed.push({ name, ino: lstatSync(from).ino })
                unlinkSync(from)
            }
            unlinkSync(join(home, STAGING_MARK))
        } catch (error) {
            removePlaced()
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') return taken
            throw error
        }
    } finally {
        takeApartOurs(staging)
    }
    return { ok: true, home }
}

/** bot.json's `command` when it passes isBotCommand; undefined otherwise (no bot.json, not JSON, a link, a shell line). */
export function readBotConfigCommand(home: string): string | undefined {
    const file = join(home, BOT_CONFIG_FILE)
    if (!isPlainFile(file)) return undefined
    try {
        const command = (JSON.parse(readFileSync(file, 'utf-8')) as { command?: unknown })?.command
        return isBotCommand(command) ? command.trim() : undefined
    } catch {
        return undefined
    }
}

/** bot.json's `command`, else `claude`. */
export function readBotCommand(home: string): string {
    return readBotConfigCommand(home) ?? BOT_DEFAULT_COMMAND
}

// Linking first saves the exact record without replacing any earlier backup.
export function retireBotSession(home: string, id: string): boolean {
    const record = readBotSession(home)
    if (record?.agent !== 'claude' || record.conversationId !== id) return false
    const file = join(home, BOT_SESSION_FILE)
    const previous = join(dirname(file), 'previous-session.json')
    linkSync(file, isPlainFile(previous) ? join(dirname(file), `previous-session-${randomBytes(8).toString('hex')}.json`) : previous)
    unlinkSync(file)
    return true
}

export function readBotSession(home: string): BotSessionRecord | null {
    const file = join(home, BOT_SESSION_FILE)
    if (!isPlainDirectory(dirname(file)) || !isPlainFile(file)) return null
    try {
        const raw = JSON.parse(readFileSync(file, 'utf-8')) as Partial<BotSessionRecord>
        if (typeof raw.agent !== 'string' || typeof raw.conversationId !== 'string' || !raw.conversationId) return null
        const program = botCommandProgram(raw.command)
        const { claudeConfigDir: folder } = raw
        const isKeptApart = typeof folder === 'string' && isAbsolute(folder) && !/[\x00-\x1f\x7f]/.test(folder)
        return { agent: raw.agent, conversationId: raw.conversationId, ...(program ? { command: program } : {}), ...(isKeptApart ? { claudeConfigDir: folder, ...(raw.otherWords ? { otherWords: true } : {}) } : {}), at: typeof raw.at === 'number' ? raw.at : 0 }
    } catch {
        return null
    }
}

/**
 * Writes `.climanager/session.json` without following a link: the folder must be a plain folder of the home,
 * and the file is written beside it under a new name, then renamed over it — a link there is replaced, never
 * written through. Only the command's program is kept (botCommandProgram).
 */
export function writeBotSession(home: string, record: BotSessionRecord): void {
    const file = join(home, BOT_SESSION_FILE)
    const folder = dirname(file)
    if (!existsSync(folder)) mkdirSync(folder, { mode: PRIVATE_DIR_MODE })
    if (!isPlainDirectory(folder)) throw new Error(`${folder} is not a plain folder`)
    const program = botCommandProgram(record.command)
    const { agent, conversationId, claudeConfigDir, otherWords, at } = record
    const body = { agent, conversationId, ...(program ? { command: program } : {}), ...(claudeConfigDir ? { claudeConfigDir } : {}), ...(otherWords ? { otherWords } : {}), at }
    const temp = join(folder, `.session-${randomBytes(6).toString('hex')}.tmp`)
    try {
        writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`, { mode: PRIVATE_FILE_MODE, flag: 'wx' })
        renameSync(temp, file)
    } finally {
        rmSync(temp, { force: true })
    }
}

/** A UTF-8 character is at most this many bytes: reading this many per shown character can only cut the end. */
const UTF8_MAX_BYTES = 4
export const BOT_TEXT_READ_MAX = BOT_TEXT_SHOWN_MAX * UTF8_MAX_BYTES

/** A plain file's first `BOT_TEXT_READ_MAX` bytes through one descriptor that never follows a link; null otherwise. */
export function readPlainStart(path: string): { bytes: Buffer; cut: boolean } | null {
    let fd: number
    try {
        fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
    } catch {
        return null
    }
    try {
        const stat = fstatSync(fd)
        if (!stat.isFile()) return null
        const buffer = Buffer.alloc(Math.min(stat.size, BOT_TEXT_READ_MAX))
        const read = readSync(fd, buffer, 0, buffer.length, 0)
        return { bytes: buffer.subarray(0, read), cut: stat.size > read }
    } catch {
        return null
    } finally {
        closeSync(fd)
    }
}

export interface EditableText {
    /** The file as it is. */
    raw: string
    /** The same with `\n` line ends, as a text box holds it. */
    text: string
    eol: '\n' | '\r\n'
}

/** A file's text when a text box can hold it and give it back byte for byte, or why not. */
export function editableText(start: { bytes: Buffer; cut: boolean }): EditableText | { fixed: BotTextFixed } {
    if (start.cut) return { fixed: 'too_long' }
    const raw = start.bytes.toString('utf-8')
    if (!Buffer.from(raw, 'utf-8').equals(start.bytes) || raw.includes('\0')) return { fixed: 'not_text' }
    const text = raw.replace(/\r\n/g, '\n')
    if (text.includes('\r')) return { fixed: 'line_ends' }
    if (text === raw) return { raw, text, eol: '\n' }
    return text.replace(/\n/g, '\r\n') === raw ? { raw, text, eol: '\r\n' } : { fixed: 'line_ends' }
}

/**
 * A home file as the bot screen shows it: a plain file only (a link is not followed), secrets masked line by line (the
 * screen is read from other Macs too) — masked before it is cut, so a secret across the cut shows no piece of it —
 * then the first BOT_TEXT_SHOWN_MAX characters. With its version when it can be edited there (all of it is shown).
 * Null when missing or not plain.
 */
export function readBotText(home: string, file: string): BotTextFile | null {
    const start = readPlainStart(join(home, file))
    if (!start) return null
    const editable = editableText(start)
    const lines = ('fixed' in editable ? start.bytes.toString('utf-8') : editable.text).split('\n')
    // the read stopped inside a line: that piece is left out, it could be half a secret
    if (start.cut && lines.length > 1) lines.pop()
    const chars = Array.from(shownBotLines(lines).lines.join('\n'))
    const truncated = start.cut || chars.length > BOT_TEXT_SHOWN_MAX
    const text = chars.slice(0, BOT_TEXT_SHOWN_MAX).join('')
    if (truncated) return { text, truncated, fixed: 'too_long' }
    if ('fixed' in editable) return { text, truncated, fixed: editable.fixed }
    return { text, truncated, revision: botTextRevision(editable.raw) }
}

/** bot.json as an edit of its command needs it: its text (null: no file) and object, or why it is left alone. */
export function readBotConfig(home: string): { raw: string | null; config: Record<string, unknown> } | { fixed: BotCommandFixed } {
    const path = join(home, BOT_CONFIG_FILE)
    if (!entryExists(path)) return { raw: null, config: {} }
    const start = readPlainStart(path)
    if (!start || start.cut) return { fixed: 'bad_config' }
    const raw = start.bytes.toString('utf-8')
    // a save writes the other keys again too: characters that cannot be read would be replaced in them
    if (!Buffer.from(raw, 'utf-8').equals(start.bytes)) return { fixed: 'bad_config' }
    try {
        const config = JSON.parse(raw) as unknown
        if (!config || typeof config !== 'object' || Array.isArray(config)) return { fixed: 'bad_config' }
        const command = (config as { command?: unknown }).command
        if (typeof command === 'string' && maskSecretLines([command]).masked > 0) return { fixed: 'hidden' }
        return { raw, config: config as Record<string, unknown> }
    } catch {
        return { fixed: 'bad_config' }
    }
}

/** What the bot screen shows of a bot's home beyond its row: the command a wake starts, SOUL.md and MEMORY.md. */
export function readBotDetails(root: string, name: string): BotDetails {
    const home = botHome(root, name)
    const configured = readBotConfigCommand(home)
    const config = readBotConfig(home)
    return {
        name,
        home,
        command: maskSecretLines([configured ?? BOT_DEFAULT_COMMAND]).lines[0],
        commandFromConfig: configured !== undefined,
        ...('fixed' in config ? { commandFixed: config.fixed } : { commandRevision: botTextRevision(config.raw) }),
        soul: readBotText(home, BOT_SOUL_FILE),
        memory: readBotText(home, BOT_MEMORY_FILE)
    }
}
