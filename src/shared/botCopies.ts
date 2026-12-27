/**
 * What one Mac of the group keeps of a bot that lives on another (decision 0041): its two notes, read only. Nothing here
 * can be saved back, and a copy is never a bot. Pure: every field is read again where it arrives.
 */
import { BOT_TEXT_SHOWN_MAX, cleanBotDisplayName, isBotName, readableBotProfile } from './bots'

/** A Mac's own first ones by name; another Mac lists no more either. */
export const BOT_COPIES_MAX = 64

export interface BotCopyText {
    text: string
    /** Only the first `BOT_TEXT_SHOWN_MAX` characters are here. */
    cut: boolean
    /** The file's own time on its Mac. */
    changedAt: number
}

export interface BotCopy {
    /** The bot's name: its folder's on its Mac. */
    id: string
    displayName?: string
    soul: BotCopyText | null
    memory: BotCopyText | null
}

/** Masks a whole text, line by line; its line ends stay. */
export type MaskWhole = (text: string) => string

function readText(value: unknown, mask: MaskWhole): BotCopyText | null {
    if (!value || typeof value !== 'object') return null
    const { text, cut, changedAt } = value as Record<string, unknown>
    if (typeof text !== 'string' || typeof changedAt !== 'number' || !Number.isSafeInteger(changedAt) || changedAt < 0) return null
    const masked = Array.from(mask(text))
    return { text: masked.slice(0, BOT_TEXT_SHOWN_MAX).join(''), cut: cut === true || masked.length > BOT_TEXT_SHOWN_MAX, changedAt }
}

/** A bot as its Mac gives it, or null when it does not read. */
export function readBotCopy(value: unknown, mask: MaskWhole = (text) => text): BotCopy | null {
    if (!value || typeof value !== 'object') return null
    const raw = value as Record<string, unknown>
    if (!isBotName(raw.id)) return null
    // masked before it is cut
    const { displayName } = readableBotProfile({ displayName: mask(cleanBotDisplayName(raw.displayName)) })
    return { id: raw.id, ...(displayName ? { displayName } : {}), soul: readText(raw.soul, mask), memory: readText(raw.memory, mask) }
}
