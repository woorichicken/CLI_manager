import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, isAbsolute, join } from 'path'
import {
    BOT_COMMAND_MAX,
    BOT_CONFIG_FILE,
    BOT_DEFAULT_COMMAND,
    BOT_MEMORY_FILE,
    BOT_SESSION_FILE,
    BOT_SOUL_FILE,
    BOT_SOUL_MAX,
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
    if (chosen) {
        if (chosen === '~') return home
        if (chosen.startsWith('~/')) return join(home, chosen.slice(2))
        if (isAbsolute(chosen)) return chosen
    }
    return join(env.CLIMANAGER_HOME || join(home, '.climanager'), 'bots')
}

export function botHome(root: string, name: string): string {
    return join(root, name)
}

function isFile(path: string): boolean {
    try {
        return statSync(path).isFile()
    } catch {
        return false
    }
}

function isDirectory(path: string): boolean {
    try {
        return statSync(path).isDirectory()
    } catch {
        return false
    }
}

/** A bot is a folder under the root whose name passes `isBotName` and that holds a SOUL.md. */
export function botExists(root: string, name: string): boolean {
    return isBotName(name) && isFile(join(botHome(root, name), BOT_SOUL_FILE))
}

/** Bot names under the root, sorted. A missing root is no bots. */
export function listBotNames(root: string): string[] {
    let names: string[]
    try {
        names = readdirSync(root)
    } catch {
        return []
    }
    return names.filter((name) => isDirectory(join(root, name)) && botExists(root, name)).sort()
}

export type CreateBotResult =
    | { ok: true; home: string }
    | { ok: false; code: 'bad_name' | 'bad_request' | 'bot_exists'; message: string }

function soulTemplate(name: string): string {
    return `# ${name}\n\nWho I am and what I do — write it here.\n`
}

/**
 * Makes a bot's home: the folder, SOUL.md (the given text or a short template), an empty MEMORY.md, and
 * bot.json when a command is given. An existing folder of that name is refused — it is the person's.
 */
export function createBotHome(root: string, input: { name: unknown; soul?: unknown; command?: unknown }): CreateBotResult {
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
        if (typeof input.command !== 'string' || /[\r\n]/.test(input.command) || !input.command.trim() || input.command.length > BOT_COMMAND_MAX) {
            return { ok: false, code: 'bad_request', message: `command must be one line of at most ${BOT_COMMAND_MAX} characters.` }
        }
        command = input.command.trim()
    }
    const home = botHome(root, input.name)
    if (existsSync(home)) return { ok: false, code: 'bot_exists', message: `${home} already exists.` }
    mkdirSync(home, { recursive: true })
    const soul = typeof input.soul === 'string' && input.soul.trim() ? input.soul : soulTemplate(input.name)
    writeFileSync(join(home, BOT_SOUL_FILE), soul.endsWith('\n') ? soul : `${soul}\n`)
    writeFileSync(join(home, BOT_MEMORY_FILE), '')
    if (command) writeFileSync(join(home, BOT_CONFIG_FILE), `${JSON.stringify({ command }, null, 2)}\n`)
    return { ok: true, home }
}

/** bot.json's `command`, else `claude`. A bot.json that does not read as one line of text counts as absent. */
export function readBotCommand(home: string): string {
    try {
        const parsed = JSON.parse(readFileSync(join(home, BOT_CONFIG_FILE), 'utf-8')) as { command?: unknown }
        const command = parsed?.command
        if (typeof command === 'string' && command.trim() && !/[\r\n]/.test(command) && command.length <= BOT_COMMAND_MAX) return command.trim()
    } catch {
        // no bot.json, or not JSON
    }
    return BOT_DEFAULT_COMMAND
}

export function readBotSession(home: string): BotSessionRecord | null {
    try {
        const raw = JSON.parse(readFileSync(join(home, BOT_SESSION_FILE), 'utf-8')) as Partial<BotSessionRecord>
        if (typeof raw.agent !== 'string' || typeof raw.conversationId !== 'string' || !raw.conversationId) return null
        return {
            agent: raw.agent,
            conversationId: raw.conversationId,
            ...(typeof raw.command === 'string' && raw.command ? { command: raw.command } : {}),
            at: typeof raw.at === 'number' ? raw.at : 0
        }
    } catch {
        return null
    }
}

export function writeBotSession(home: string, record: BotSessionRecord): void {
    const file = join(home, BOT_SESSION_FILE)
    mkdirSync(dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
    writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, { mode: PRIVATE_FILE_MODE })
    // writeFileSync keeps the mode of a file that was already there
    chmodSync(file, PRIVATE_FILE_MODE)
}
