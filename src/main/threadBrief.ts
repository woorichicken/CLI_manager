import type { ConversationTurn } from '../shared/conversation'
import { INTERRUPTED_TEXT } from '../renderer/src/components/ChatView/chatLib'

/**
 * A reply thread's work-session brief (fb-1204 a71d6af7): a thread opened from a lead's answer resumes the
 * lead's whole conversation, so it went on as the lead did — handing the work to other sessions. Its first
 * message carries one line saying it does this one reply itself. The person's answer (2026-12-04): put it on
 * the first message, not only in the session's role.
 *
 * Where it goes: in front of the first message the thread gets from the app — the fork's own first message
 * (Excerpt, Quote, the API's words), else the first one the Chat sends there (the panel, the session's Chat,
 * the phone: all ConversationService.send). Once per thread: not again when the thread already has words of
 * its own. Typed in the terminal it is the person's own line and gets nothing. Words another session typed into
 * the thread through the Control API (`/v1/sessions/:id/input`) count as its words too — that session gave it its
 * work, so the Chat's next message goes without the brief (PR #289 review, kept on purpose).
 */
export const THREAD_BRIEF =
    "[Thread] You are a work session for this one reply: do the work yourself in this session, don't hand it to other sessions."

/**
 * A first message the brief must not go in front of: a `/` command (Claude Code reads one only at the very
 * start — a line before it turns it into plain words) and a `!` shell line. The brief waits for the next one.
 */
export function briefSkips(text: string): boolean {
    return /^\s*[/!]/.test(text)
}

/**
 * Whether a user turn holds words the person wrote to the agent — what says a thread already had its first message.
 * Not a `/` command's echo, a `!` shell line, a notice, a picture alone or Claude's «[Request interrupted by user]»:
 * those are user turns in the record too, and a thread whose first send was `/model` still has the brief to give.
 */
export function holdsOwnWords(turn: ConversationTurn): boolean {
    if (turn.role !== 'user') return false
    return turn.parts.some((part) => part.kind === 'text' && part.text.trim() !== '' && !briefSkips(part.text) && !INTERRUPTED_TEXT.test(part.text.trim()))
}

/**
 * The brief, a space, then the person's words. On the same line, not the next: a one-line message stays one line, so
 * an agent that did not ask for bracketed paste is not sent a carriage return after the brief — which would submit
 * the brief alone, then the words (ControlApiService.encodeText; PR #289 review).
 */
export function withThreadBrief(text: string): string {
    return `${THREAD_BRIEF} ${text}`
}

// a space after it, or a line break (how a record may still read it)
const BRIEF_HEAD = new RegExp(`^\\s*${THREAD_BRIEF.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[ \\t]*(?:\\r?\\n)+|[ \\t]+)`)

/**
 * What the Chat shows of a user turn the brief went in front of: the person's words only, the turn's
 * `threadBrief` holding the note (the bubble says a note went with it, its tooltip the note). Everything the renderer compares with what it sent —
 * the dim sent bubble, Stop's returned prompt, Copy — then sees the words the person wrote.
 * Turns without it come back as they were (the same objects).
 */
export function stripThreadBrief(turns: ConversationTurn[]): ConversationTurn[] {
    let changed = false
    const out = turns.map((turn) => {
        if (turn.role !== 'user') return turn
        const at = turn.parts.findIndex((part) => part.kind === 'text')
        const part = turn.parts[at]
        if (!part || part.kind !== 'text' || !BRIEF_HEAD.test(part.text)) return turn
        changed = true
        const parts = turn.parts.slice()
        parts[at] = { ...part, text: part.text.replace(BRIEF_HEAD, '') }
        return { ...turn, parts, threadBrief: THREAD_BRIEF }
    })
    return changed ? out : turns
}
