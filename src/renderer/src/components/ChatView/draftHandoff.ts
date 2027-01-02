import { useSyncExternalStore } from 'react'
import type { ChatTransport } from '../../../../shared/conversation'
import { splitReply } from '../../../../shared/replyTo'
import { readAttachments } from './attachmentStore'
import { addToDraft, readDraft, replaceDraft } from './draftStore'

/**
 * The view switch carries what was being written (4b9cb0c2, people's decision 11-05).
 * Chat → Terminal: the chat's unsent text goes into Claude's input box without Enter, and the chat
 * box empties — unless the input box already holds text (never written over: a notice instead).
 * Terminal → Chat: a one-row draft moves to the chat and the input box empties; more rows stay.
 * Claude only: for Codex the chat keeps its text and says so. Mac (button, ⌘⇧M) and phone (tab) alike.
 */

export interface HandoffNotice {
    id: number
    sessionId: string
    text: string
    /** What the person wrote and no session got: the notice stays until it is dismissed, and comes back after a later one. */
    words?: string
}

let notices: HandoffNotice[] = []
let sequence = 0
const listeners = new Set<() => void>()

export function showHandoffNotice(sessionId: string, text: string, words?: string): void {
    notices = [...notices.filter((notice) => notice.words), { id: ++sequence, sessionId, text, words }]
    for (const listener of listeners) listener()
}

export function dismissHandoffNotice(id: number): void {
    notices = notices.filter((notice) => notice.id !== id)
    for (const listener of listeners) listener()
}

export function useHandoffNotice(): HandoffNotice | null {
    return useSyncExternalStore(
        (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
        },
        () => notices.at(-1) ?? null
    )
}

export const HANDOFF_TEXT = {
    busy: 'The terminal input line already has text — your Chat message stays in Chat.',
    question: 'A question is on screen in the terminal — your Chat message stays in Chat.',
    behind: "This session's screen cannot be read right now — your Chat message stays in Chat.",
    reply: 'Your reply stays in Chat, with the answer it quotes.',
    comment: 'Your comment stays in Chat, with the words it quotes.',
    codex: 'Codex: your unsent Chat message stays in Chat — it is not moved to the terminal.',
    severalLines: 'There is text you were writing in the terminal (more than one line) — it stays there.',
    kept: 'There is text you were writing in the terminal — it stays there.',
    unread: "This session's screen cannot be read right now — if you were writing in the terminal, that text is still there."
} as const

/** Leaving Chat for the terminal. */
export async function draftToTerminal(transport: ChatTransport, sessionId: string): Promise<void> {
    const text = readDraft(sessionId)
    if (!text.trim() || !transport.placeDraftInTerminal) return
    const { reply, comment, words } = splitReply(text)
    if (reply || comment) {
        if (words.trim()) showHandoffNotice(sessionId, reply ? HANDOFF_TEXT.reply : HANDOFF_TEXT.comment)
        return
    }
    const result = await transport.placeDraftInTerminal(sessionId, text).catch(() => null)
    if (!result) return
    if (result.status === 'placed') {
        // typed into in the meantime: that is newer, keep it
        if (readDraft(sessionId) === text) replaceDraft(sessionId, '')
    } else if (result.status === 'busy') showHandoffNotice(sessionId, HANDOFF_TEXT.busy)
    else if (result.status === 'unsupported') showHandoffNotice(sessionId, HANDOFF_TEXT.codex)
    else if (result.reason === 'awaiting_input') showHandoffNotice(sessionId, HANDOFF_TEXT.question)
    else if (result.reason === 'screen_behind') showHandoffNotice(sessionId, HANDOFF_TEXT.behind)
}

interface RefusedMessage {
    /** As it was typed into the terminal. */
    line: string
    /** What went back into the Chat box, next to `paths`. */
    words: string
    paths: string[]
}

/** Per session, a message that came back to the Chat and may be in the terminal's input line too. */
const refused = new Map<string, RefusedMessage>()

export function noteRefused(sessionId: string, message: RefusedMessage | null): void {
    if (message) refused.set(sessionId, message)
    else refused.delete(sessionId)
}

/** `line` is the message that was refused, and the Chat still begins with it. */
function isBackInChat(sessionId: string, line: string): boolean {
    const message = refused.get(sessionId)
    // the terminal draws decomposed letters composed, and nothing for a space at the end
    const shown = (text: string): string => text.normalize('NFC').trimEnd()
    if (!message || shown(message.line) !== shown(line)) return false
    const attached = readAttachments(sessionId).map(({ path }) => path)
    const back = message.paths.every((path) => attached.includes(path)) ? message.words : message.line
    const withoutBlankLines = (text: string): string => text.replace(/^(?:\s*\n)+/, '')
    return !back.trim() || shown(withoutBlankLines(splitReply(readDraft(sessionId)).words).split('\n')[0]) === shown(withoutBlankLines(back))
}

/** Leaving the terminal for Chat. */
export async function draftFromTerminal(transport: ChatTransport, sessionId: string): Promise<void> {
    if (!transport.takeTerminalDraft) return
    const result = await transport.takeTerminalDraft(sessionId).catch(() => null)
    if (!result) return
    if (result.status === 'moved') {
        if (!isBackInChat(sessionId, result.text)) addToDraft(sessionId, result.text)
    } else if (result.status === 'left') {
        const texts: Partial<Record<typeof result.reason, string>> = { several_lines: HANDOFF_TEXT.severalLines, screen_behind: HANDOFF_TEXT.unread }
        showHandoffNotice(sessionId, texts[result.reason] ?? HANDOFF_TEXT.kept)
    }
    if (result.status !== 'left') noteRefused(sessionId, null)
}

/**
 * After Stop in Chat (682ea4de): Claude Code, stopped before it answered, puts the prompt back in its input
 * box — the chat's box gets it instead, as a view switch would carry it. The sent words go along so a prompt
 * over several rows or pasted (a placeholder in the box) comes back whole too (f49af50a r2, people's decision
 * 11-29: «창에 돌아와야할거 같고»). Text already in the chat box stays first, the prompt under it.
 */
export async function draftBackAfterStop(transport: ChatTransport, sessionId: string, sentText: string): Promise<'moved' | 'none' | 'other'> {
    if (!transport.takeTerminalDraft || !sentText.trim()) return 'none'
    const result = await transport.takeTerminalDraft(sessionId, sentText).catch(() => null)
    if (result?.status !== 'moved') return 'none'
    // something the person was writing in the terminal, not the prompt Claude gave back: it goes back there
    if (result.text.trim() !== sentText.trim()) {
        const back = await transport.placeDraftInTerminal?.(sessionId, result.text).catch(() => null)
        if (back?.status !== 'placed') addToDraft(sessionId, result.text)
        return 'other'
    }
    addToDraft(sessionId, result.text)
    return 'moved'
}

/** Runs the carry for a switch between the two views; nothing for a switch to the same one. */
export function carryDraft(transport: ChatTransport, sessionId: string, from: 'terminal' | 'chat', to: 'terminal' | 'chat'): void {
    if (from === to) return
    void (to === 'terminal' ? draftToTerminal(transport, sessionId) : draftFromTerminal(transport, sessionId))
}
