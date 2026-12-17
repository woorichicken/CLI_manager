import { randomBytes } from 'crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, isAbsolute, join, relative, sep } from 'path'
import {
    BOT_COMMAND_MAX,
    BOT_CONFIG_FILE,
    BOT_DEFAULT_COMMAND,
    BOT_MEMORY_FILE,
    BOT_SESSION_FILE,
    BOT_SOUL_FILE,
    BOT_SOUL_MAX,
    botCommandProgram,
    isBotsFolder,
    isBotCommand,
    isBotName,
    type BotSessionRecord
} from '../shared/bots'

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

/** createBotHome's own working folder: `.new-<bot name>-<12 hex>`. */
const STAGING_NAME = /^\.new-[a-z0-9][a-z0-9-]{0,31}-[0-9a-f]{12}$/
/** A working folder this old was left by a creation that never finished (the app was killed while writing). */
export const STAGING_STALE_MS = 10 * 60 * 1000
/**
 * The mark createBotHome writes first in its working folder and in the home it is filling, removed once SOUL.md is
 * in. A folder is cleared only while it holds this mark, word for word, and nothing but the files the app writes.
 */
export const STAGING_MARK = '.climanager-staging'
const STAGING_MARK_TEXT = 'climanager bot home in the making\n'
const OUR_FILES = new Set([STAGING_MARK, BOT_SOUL_FILE, BOT_MEMORY_FILE, BOT_CONFIG_FILE])

/** A plain folder holding our mark (older than STAGING_STALE_MS) and only our files: a creation left halfway. */
function leftHalfway(path: string, now: number): boolean {
    if (!isPlainDirectory(path)) return false
    const mark = join(path, STAGING_MARK)
    try {
        const entry = lstatSync(mark)
        if (!entry.isFile() || now - entry.mtimeMs < STAGING_STALE_MS) return false
        if (readFileSync(mark, 'utf-8') !== STAGING_MARK_TEXT) return false
        return readdirSync(path).every((name) => OUR_FILES.has(name) && isPlainFile(join(path, name)))
    } catch {
        return false
    }
}

/**
 * Removes a folder left halfway: renamed first to a name of its own, looked at again there (a file someone added
 * meanwhile puts it back), then removed. False when it was not ours or not removed.
 */
function clearHalfway(root: string, path: string, now: number): boolean {
    if (!leftHalfway(path, now)) return false
    const aside = join(root, `.climanager-removing-${randomBytes(6).toString('hex')}`)
    try {
        renameSync(path, aside)
    } catch {
        return false
    }
    if (!readdirSync(aside).every((name) => OUR_FILES.has(name))) {
        if (!entryExists(path)) renameSync(aside, path)
        return false
    }
    rmSync(aside, { recursive: true, force: true })
    return true
}

function removeStaleStaging(root: string, names: string[], now: number): void {
    for (const name of names) {
        if (!STAGING_NAME.test(name) && !isBotName(name)) continue
        try {
            clearHalfway(root, join(root, name), now)
        } catch {
            // gone already, or not ours to read
        }
    }
}

export type CreateBotResult =
    | { ok: true; home: string }
    | { ok: false; code: 'bad_name' | 'bad_request' | 'bot_exists'; message: string }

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
    beforeClaim: () => void = () => undefined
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
                message: `command must be one program and plain arguments (letters, digits, _ . / ~ @ % + = : , -), at most ${BOT_COMMAND_MAX} characters — no ; && || | $( ) backticks > < quotes or a leading NAME=value.`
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
    if (entryExists(home)) return taken
    const staging = join(root, `.new-${input.name}-${randomBytes(6).toString('hex')}`)
    mkdirSync(staging)
    try {
        writeFileSync(join(staging, STAGING_MARK), STAGING_MARK_TEXT, { flag: 'wx' })
        const soul = typeof input.soul === 'string' && input.soul.trim() ? input.soul : soulTemplate(input.name)
        write(join(staging, BOT_SOUL_FILE), soul.endsWith('\n') ? soul : `${soul}\n`)
        write(join(staging, BOT_MEMORY_FILE), '')
        if (command) write(join(staging, BOT_CONFIG_FILE), `${JSON.stringify({ command }, null, 2)}\n`)
        beforeClaim()
        try {
            mkdirSync(home)
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') return taken
            throw error
        }
        try {
            writeFileSync(join(home, STAGING_MARK), STAGING_MARK_TEXT, { flag: 'wx' })
            const files = [BOT_MEMORY_FILE, ...(command ? [BOT_CONFIG_FILE] : []), BOT_SOUL_FILE]
            for (const file of files) renameSync(join(staging, file), join(home, file))
            rmSync(join(home, STAGING_MARK))
        } catch (error) {
            rmSync(home, { recursive: true, force: true })
            throw error
        }
    } finally {
        rmSync(staging, { recursive: true, force: true })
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

export function readBotSession(home: string): BotSessionRecord | null {
    const file = join(home, BOT_SESSION_FILE)
    if (!isPlainDirectory(dirname(file)) || !isPlainFile(file)) return null
    try {
        const raw = JSON.parse(readFileSync(file, 'utf-8')) as Partial<BotSessionRecord>
        if (typeof raw.agent !== 'string' || typeof raw.conversationId !== 'string' || !raw.conversationId) return null
        const program = botCommandProgram(raw.command)
        return { agent: raw.agent, conversationId: raw.conversationId, ...(program ? { command: program } : {}), at: typeof raw.at === 'number' ? raw.at : 0 }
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
    const body = { agent: record.agent, conversationId: record.conversationId, ...(program ? { command: program } : {}), at: record.at }
    const temp = join(folder, `.session-${randomBytes(6).toString('hex')}.tmp`)
    try {
        writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`, { mode: PRIVATE_FILE_MODE, flag: 'wx' })
        renameSync(temp, file)
    } finally {
        rmSync(temp, { force: true })
    }
}
