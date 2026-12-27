import { lstatSync, readdirSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { BOT_COPIES_MAX, readBotCopy, type BotCopy, type BotCopyText } from '../shared/botCopies'
import { BOT_LOCKED_MARK, BOT_MEMORY_FILE, BOT_SOUL_FILE, isBotName } from '../shared/bots'
import { botExists, botHome, readBotText } from './botHomes'
import { readBotDisplayName } from './botProfile'
import { MASK, maskSecretLines } from './maskSecrets'

/** The homes are read again at most this often: another Mac asks every few seconds. */
export const BOT_COPY_ROWS_MS = 60_000

export const maskBotText = (text: string): string => maskSecretLines(text.split('\n'), { joinLines: false, homeDir: homedir() }).lines.join('\n')

/** This Mac's bots as the group's other Macs keep them (decision 0041). */
export interface OwnBots {
    bots: BotCopy[]
    /** Homes that are there and could not be read. */
    unread: string[]
    /** By this Mac's clock. */
    readAt: number
}

/** A file or folder that is not there, told from one that cannot be looked at. */
function isMissing(error: unknown): boolean {
    const code = (error as NodeJS.ErrnoException | null)?.code
    return code === 'ENOENT' || code === 'ENOTDIR'
}

type Look = { stamp: string; changedAt: number } | 'missing' | 'unread'

function look(path: string): Look {
    try {
        const entry = lstatSync(path)
        // a link is never followed: to a bot's home it is no file at all
        return entry.isFile() ? { stamp: [entry.ino, entry.size, entry.mtimeMs, entry.ctimeMs].join(), changedAt: Math.max(0, Math.round(entry.mtimeMs)) } : 'missing'
    } catch (error) {
        return isMissing(error) ? 'missing' : 'unread'
    }
}

/** The lock's id is made anew in each run of the app: with it an unchanged text would be another one after a restart. */
const LOCKED = new RegExp(BOT_LOCKED_MARK, 'g')

/**
 * Reads the bots folder and nothing else: only SOUL.md, MEMORY.md and the shown name leave a home, masked. A text is
 * read again only when its file changed.
 */
export class BotCopyRows {
    private made: { root: string; own: OwnBots } | null = null
    private readonly texts = new Map<string, { stamp: string; text: BotCopyText }>()

    constructor(private readonly root: () => string) {}

    /** Null: the folder could not be read. That is not «no bots». */
    read(now: number): OwnBots | null {
        const root = this.root()
        if (this.made?.root === root && now >= this.made.own.readAt && now - this.made.own.readAt < BOT_COPY_ROWS_MS) return this.made.own
        let names: string[]
        try {
            names = readdirSync(root).filter(isBotName).sort()
        } catch {
            return null
        }
        const bots: BotCopy[] = []
        const unread: string[] = []
        const seen = new Set<string>()
        for (const name of names) {
            if (bots.length + unread.length >= BOT_COPIES_MAX) break
            const bot = this.bot(root, name, seen)
            if (bot === 'unread') unread.push(name)
            else if (bot) bots.push(bot)
        }
        for (const path of [...this.texts.keys()]) if (!seen.has(path)) this.texts.delete(path)
        const own = { bots, unread, readAt: now }
        this.made = { root, own }
        return own
    }

    private bot(root: string, name: string, seen: Set<string>): BotCopy | 'unread' | null {
        const home = botHome(root, name)
        const soulLook = look(join(home, BOT_SOUL_FILE))
        if (soulLook === 'unread') return 'unread'
        if (!botExists(root, name)) return null
        const soul = this.text(home, BOT_SOUL_FILE, seen)
        const memory = this.text(home, BOT_MEMORY_FILE, seen)
        if (soul === 'unread' || memory === 'unread') return 'unread'
        return readBotCopy({ id: name, displayName: readBotDisplayName(home), soul, memory }, maskBotText)
    }

    private text(home: string, file: string, seen: Set<string>): BotCopyText | 'unread' | null {
        const path = join(home, file)
        const found = look(path)
        if (found === 'missing') return null
        if (found === 'unread') return 'unread'
        seen.add(path)
        const kept = this.texts.get(path)
        if (kept?.stamp === found.stamp) return kept.text
        const read = readBotText(home, file)
        if (!read) return 'unread'
        const text = { text: read.text.replace(LOCKED, MASK), cut: read.truncated, changedAt: found.changedAt }
        this.texts.set(path, { stamp: found.stamp, text })
        return text
    }
}
