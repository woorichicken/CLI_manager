import { renameSync, rmSync } from 'fs'
import { join } from 'path'
import {
    BOT_COMMAND_RULE,
    BOT_CONFIG_FILE,
    BOT_FILE_CHANGED_CODE,
    BOT_HIDDEN_TEXT_CODE,
    BOT_TEXT_FILES,
    BOT_TEXT_SHOWN_MAX,
    isBotCommand,
    type BotTextName
} from '../shared/bots'
import { ControlApiError } from './ControlApiService'
import { editableText, entryExists, readBotConfig, readPlainStart } from './botHomes'
import { fileMode, homeFolder, refusedHere, stage, withTidyLock } from './botMemory'
import { botTextRevision, restoreBotText } from './botText'

const NEW_FILE_MODE = 0o644

const FIXED_WORDS = {
    too_long: `is longer than the ${BOT_TEXT_SHOWN_MAX} characters shown here`,
    not_text: 'is not plain UTF-8 text',
    line_ends: 'mixes kinds of line ends'
} as const

/** Tests: the moment between the check and the write, where another program's write can slip in. */
export interface BotEditHooks {
    beforeWrite?: () => void
}

export function isBotTextName(value: unknown): value is BotTextName {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(BOT_TEXT_FILES, value)
}

function changed(file: string): ControlApiError {
    return new ControlApiError(409, BOT_FILE_CHANGED_CODE, `${file} changed since it was read — nothing was saved.`)
}

function revisionOf(value: unknown): string {
    if (typeof value !== 'string' || !value) throw new ControlApiError(400, 'bad_request', 'Give the revision the text was read with.')
    return value
}

/** Puts `body` in the file's place by a rename, only while the file is still `before`. */
function replaceFile(home: string, file: string, body: string, unchanged: () => boolean, hooks: BotEditHooks): void {
    const path = join(home, file)
    const temp = stage(homeFolder(home, '', false), body, fileMode(path, NEW_FILE_MODE))
    try {
        hooks.beforeWrite?.()
        if (!unchanged()) throw changed(file)
        renameSync(temp, path)
    } finally {
        rmSync(temp, { force: true })
    }
}

/**
 * Saves a person's edit of SOUL.md or MEMORY.md from the bot screen, under the home's tidy lock. The edit names the
 * version it was made on: another version now → 409 bot_file_changed. Its hidden lines go back as they are
 * (restoreBotText); one that was touched → 409 hidden_text. A link is refused as the tidy-up refuses it (409
 * not_plain). MEMORY.md saved after a tidy-up is no longer what Undo expects, so Undo turns off by its own rule.
 */
export function saveBotText(home: string, name: BotTextName, input: { text: unknown; revision: unknown }, hooks: BotEditHooks = {}): void {
    const file = BOT_TEXT_FILES[name]
    if (typeof input.text !== 'string' || input.text.includes('\0')) throw new ControlApiError(400, 'bad_request', 'text must be a string.')
    const text = input.text.replace(/\r\n?/g, '\n')
    if (Array.from(text).length > BOT_TEXT_SHOWN_MAX) throw new ControlApiError(400, 'too_long', `${file} is edited here up to ${BOT_TEXT_SHOWN_MAX} characters.`)
    const revision = revisionOf(input.revision)
    const path = join(home, file)
    withTidyLock(home, () => {
        const start = readPlainStart(path)
        if (!start) {
            if (entryExists(path)) throw refusedHere(path)
            throw changed(file)
        }
        const now = editableText(start)
        if ('fixed' in now) throw new ControlApiError(409, 'not_editable', `${file} ${FIXED_WORDS[now.fixed]} — edit it in an editor.`)
        if (botTextRevision(now.raw) !== revision) throw changed(file)
        const restored = restoreBotText(now.text, text)
        if (restored === null) {
            throw new ControlApiError(409, BOT_HIDDEN_TEXT_CODE, `A hidden line ([REDACTED …]) of ${file} was changed or removed — nothing was saved. Leave those lines as they are, or edit the file in an editor.`)
        }
        const body = now.eol === '\n' ? restored : restored.replace(/\n/g, now.eol)
        if (body === now.raw) return
        replaceFile(home, file, body, () => readPlainStart(path)?.bytes.equals(start.bytes) === true, hooks)
    })
}

/**
 * Sets what a wake starts: bot.json's `command`, its other keys kept. An empty command takes it out (the default
 * agent). The rules of a command are those of making a bot (isBotCommand).
 */
export function saveBotCommand(home: string, input: { command: unknown; revision: unknown }, hooks: BotEditHooks = {}): void {
    if (typeof input.command !== 'string') throw new ControlApiError(400, 'bad_request', 'command must be a string.')
    const command = input.command.trim()
    if (command && !isBotCommand(command)) throw new ControlApiError(400, 'bad_request', BOT_COMMAND_RULE)
    const revision = revisionOf(input.revision)
    withTidyLock(home, () => {
        const now = readBotConfig(home)
        if ('fixed' in now) {
            if (now.fixed === 'hidden') throw new ControlApiError(409, BOT_HIDDEN_TEXT_CODE, 'The command holds a hidden value — edit bot.json in an editor.')
            throw new ControlApiError(409, 'not_editable', 'bot.json is a link or not a JSON object in UTF-8 — nothing was saved.')
        }
        if (botTextRevision(now.raw) !== revision) throw changed(BOT_CONFIG_FILE)
        const { command: before, ...rest } = now.config
        if (command === (before ?? '')) return
        const body = `${JSON.stringify(command ? { ...now.config, command } : rest, null, 2)}\n`
        replaceFile(home, BOT_CONFIG_FILE, body, () => {
            const again = readBotConfig(home)
            return !('fixed' in again) && again.raw === now.raw
        }, hooks)
    })
}
