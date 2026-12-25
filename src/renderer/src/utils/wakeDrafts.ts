import { wakePromptProblem } from './bots'
import { keptDrafts } from './keptDrafts'

export interface BotMessage {
    text: string
    bad: boolean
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
export const wakeText = (bot: string): string => drafts.get(bot).text

/** Said under the box. A wake on its way stays so: only its own end ends it. */
export function sayOfBot(bot: string, message: BotMessage | null): void {
    drafts.set(bot, { status: { ...drafts.get(bot).status, message } })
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
        sayOfBot(bot, { text: why, bad: true })
        return null
    }
    return drafts.send(bot, { waking: true, message: null }, (line) => wake(line.trim()).catch((): WakeEnd => ({ ok: false, message: 'No answer came — look at its session before you send it again.' })), ({ ok, message }) => ({
        status: { waking: false, message: message === null ? null : { text: message, bad: !ok } },
        back: !ok
    }))
}
