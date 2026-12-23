import { PLUGIN_MENTION_TRIGGERS } from './plugins'

/** Settings › Chat «Send to a Mac» (63b0b7c9): a message that opens with `&<host name>` starts a session on that host. */
export interface MacMentionSetting {
    /** Default on. Nothing happens without a remote host. */
    enabled?: boolean
    /** One of MAC_MENTION_TRIGGERS. Default `&`. */
    trigger?: string
}

/** The characters no agent uses at the start of a message — the ones a plugin may take too; both then share one menu. */
export const MAC_MENTION_TRIGGERS = PLUGIN_MENTION_TRIGGERS
export const DEFAULT_MAC_MENTION_TRIGGER = '&'

/** The character that opens it, or null while it is off. */
export function macMentionTrigger(setting: MacMentionSetting | undefined): string | null {
    if (setting?.enabled === false) return null
    const trigger = setting?.trigger
    return (MAC_MENTION_TRIGGERS as readonly string[]).includes(trigger ?? '') ? trigger! : DEFAULT_MAC_MENTION_TRIGGER
}

/** A remote host as the message box offers it: what a session started there would be. */
export interface ChatMac {
    id: string
    name: string
    enabled: boolean
    /** `~` when the host has no default folder */
    folder: string
    /** «Claude Code» */
    agent: string
    /** Which Claude account it logs in as; absent when the host's own login is used or the agent is not Claude */
    account?: string
}

export type OpenOnMacResult =
    | {
          status: 'opened'
          sessionId: string
          name: string
          /** `sent`; `held`: not typed, it is safe to send again; `unsure`: typed, but it was not seen to go in */
          message: 'sent' | 'held' | 'unsure'
          /** `held`: why, when the way to that Mac says so */
          why?: string
      }
    | { status: 'rejected'; message: string }

export type MacMention =
    | { kind: 'mac'; mac: ChatMac; task: string; /** `&Mini` as typed */ typed: string }
    /** a host that is off, or a name no host has: the message goes to this chat, and the box says so */
    | { kind: 'off' | 'unknown'; name: string }

/** Reads a message that opens with the trigger. A name may hold spaces, so the longest host name that fits wins. */
export function readMacMention(text: string, trigger: string | null, macs: readonly ChatMac[]): MacMention | null {
    if (!trigger || macs.length === 0) return null
    const message = text.trimStart()
    if (!message.startsWith(trigger)) return null
    const rest = message.slice(trigger.length)
    const lower = rest.toLowerCase()
    const named = macs
        .filter((mac) => lower.startsWith(mac.name.toLowerCase()) && /^(?:\s|$)/.test(rest.slice(mac.name.length)))
        .sort((a, b) => b.name.length - a.name.length)[0]
    if (named?.enabled) return { kind: 'mac', mac: named, task: rest.slice(named.name.length).trim(), typed: trigger + rest.slice(0, named.name.length) }
    if (named) return { kind: 'off', name: named.name }
    const word = /^[^\s]+/.exec(rest)?.[0]
    return word ? { kind: 'unknown', name: word } : null
}

/** Where a host's menu opens: the trigger is the message's first character and no space has been typed yet. */
export function macMenuQuery(text: string, caret: number, trigger: string | null): { query: string; start: number } | null {
    if (!trigger) return null
    const start = text.search(/\S/)
    if (start < 0 || caret <= start || !text.startsWith(trigger, start)) return null
    const query = text.slice(start + trigger.length, caret)
    return /\s/.test(query) ? null : { query, start }
}

const SESSION_NAME_LENGTH = 40
/** The new session's name: the task's first line, cut between letters. */
export function macSessionName(task: string): string {
    const line = task.trim().split(/\r?\n/)[0].replace(/\s+/g, ' ').trim()
    const letters = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(line)].map((part) => part.segment)
    return letters.length <= SESSION_NAME_LENGTH ? line : `${letters.slice(0, SESSION_NAME_LENGTH - 1).join('').trimEnd()}…`
}
