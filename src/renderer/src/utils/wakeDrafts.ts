import { wakePromptProblem } from './bots'
import { keptDrafts } from './keptDrafts'

export interface BotMessage {
    text: string
    bad: boolean
    isOld?: true
}
interface WakeStatus {
    waking: boolean
    message: BotMessage | null
}
export interface WakeEnd {
    ok: boolean
    message: string | null
}

/** The one line of work for each bot (`<name>`, or `<host id>/<name>`): the bot screen's and the sidebar's box are the same. */
const drafts = keptDrafts<WakeStatus>({ waking: false, message: null }, ' ')

export const useWakeDraft = drafts.use
export const useWakeDrafts = drafts.useAll
export const wakeText = (bot: string): string => drafts.get(bot).text

const ROW_SAYS_MS = 60_000

function heard(bot: string, message: BotMessage): BotMessage {
    if (message.bad) setTimeout(() => {
        const { status } = drafts.get(bot)
        if (status.message === message) drafts.set(bot, { status: { ...status, message: { ...message, isOld: true } } })
    }, ROW_SAYS_MS)
    return message
}

export const refusedLately = (message: BotMessage | null | undefined): boolean => Boolean(message?.bad && !message.isOld)

/** Said under the box. A wake on its way stays so: only its own end ends it. */
export function sayOfBot(bot: string, message: BotMessage | null): void {
    drafts.set(bot, { status: { ...drafts.get(bot).status, message: message && heard(bot, message) } })
}

export function forgetRefusal(bot: string): void {
    if (drafts.get(bot).status.message?.bad) sayOfBot(bot, null)
}

export function typeWake(bot: string, text: string): void {
    drafts.set(bot, { text })
    sayOfBot(bot, null)
}

/** Null when nothing was sent: a wake is on its way, or the line cannot be one. */
export async function sendWake(bot: string, wake: (prompt: string) => Promise<WakeEnd>): Promise<WakeEnd | null> {
    const { text, status } = drafts.get(bot)
    if (status.waking) return null
    const why = wakePromptProblem(text)
    if (why) {
        sayOfBot(bot, { text: why, bad: false })
        return null
    }
    return drafts.send(bot, { waking: true, message: null }, (line) => wake(line.trim()).catch((): WakeEnd => ({ ok: false, message: 'No answer came — look at its session before you send it again.' })), ({ ok, message }) => ({
        status: { waking: false, message: message === null ? null : heard(bot, { text: message, bad: !ok }) },
        back: !ok
    }))
}
