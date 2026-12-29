import type { ChatPreferences } from './conversation'

export const QUICK_REPLY_SOURCE_CHANNEL = 'quick-reply-source-changed'

export type QuickReplyMac = { id: string; name: string }
export type QuickReplyList = Required<Pick<ChatPreferences, 'quickReplies' | 'quickReplyColors'>>

/** Settings › Chat «Quick replies from» and `GET /v1/quick-reply-source` (decision 0042). */
export interface QuickReplySourceView {
    /** The Mac that was chosen; null: this Mac's own list. */
    from: QuickReplyMac | null
    /** The other Macs of the group. */
    macs: QuickReplyMac[]
    /** That Mac's list as last read; null before the first answer, while this Mac's own is still used. */
    list: QuickReplyList | null
    /** Why the last look brought no list, or that what is used could not be saved. */
    problem: string | null
}

/** A name as it reads: the same words in another spelling of spaces or accents are one. */
export const shownName = (name: string): string => name.normalize('NFC').replace(/\s+/g, ' ').trim()

export const chatInUse = (chat: ChatPreferences | undefined, list: QuickReplyList | null | undefined): ChatPreferences | undefined => (list ? { ...chat, ...list } : chat)
