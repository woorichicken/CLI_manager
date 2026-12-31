import { MessageSquareText, X } from 'lucide-react'
import type { ChatPreferences, ThreadOrigin } from '../../../shared/conversation'
import { useEffect, useRef } from 'react'
import { forgetReturnedPrompt } from './ChatView'
import { forgetAttachments } from './ChatView/attachmentStore'
import { ThreadSessionChat } from './ChatView/ThreadSessionChat'
import { setSessionPeek, setSessionViewMode, useSessionPeek, useSessionViewMode } from '../hooks/useSessionViewMode'
import { electronChatTransport } from '../utils/electronChatTransport'
import { showSessionTerminal, TERMINAL_FOCUS_TRIES } from '../utils/showSessionTerminal'

/**
 * The Chat view over one session's terminal, when that session is switched to
 * Chat. The terminal underneath stays mounted and sized (no PTY resize, no
 * repaint), so going back shows it exactly as it was.
 *
 * After the chat sent a command only the terminal can show (`/config`, a bare
 * `/model`), the session is on its terminal with a small "Back to Chat" bar on
 * top (ovis: Back to Chat · Keep Terminal). The bar floats; the terminal keeps
 * its size.
 */
export function SessionChatSlot({
    sessionId,
    remote,
    threadOrigin,
    visible,
    shouldFocusOnShow,
    enabled,
    fontSize,
    preferences,
    onSessionLink,
    onRenameSession,
    onEndSession,
    isThread = false
}: {
    sessionId: string
    remote: boolean
    /** a reply thread's parent and fork: its chat starts there */
    threadOrigin?: ThreadOrigin
    visible: boolean
    /** false: the Control API put the session on screen, and the keyboard stays where the person has it */
    shouldFocusOnShow?: () => boolean
    /** the session runs Claude Code or Codex (isAgentSession) */
    enabled: boolean
    fontSize?: number
    preferences?: ChatPreferences
    /** a session link clicked in the chat — the same handler the terminal's links use */
    onSessionLink?: (uri: string) => void
    /** a session renamed from the chat (a thread panel's name) */
    onRenameSession?: (sessionId: string, name: string) => Promise<boolean>
    /** a thread ended from its panel */
    onEndSession?: (sessionId: string) => void
    /** a reply thread: its chat starts no threads of its own (12bf830d) */
    isThread?: boolean
}) {
    // this slot lives as long as the session: its Stop latch goes with it (review r2 #8)
    useEffect(() => () => {
        forgetReturnedPrompt(sessionId)
        forgetAttachments(sessionId)
    }, [sessionId])
    const mode = useSessionViewMode(sessionId)
    const peek = useSessionPeek(sessionId)
    // a switch from its terminal while it is on screen is the person's, whoever put it there
    const focusAfterTerminal = useRef<boolean | undefined>(undefined)
    if (!visible) focusAfterTerminal.current = undefined
    else if (enabled && mode !== 'chat') focusAfterTerminal.current = true
    else if (remote && !enabled && mode === 'chat') focusAfterTerminal.current = false
    if (!visible || !enabled) return null
    if (mode !== 'chat') {
        if (!peek) return null
        return (
            <div className="chat-peek-bar no-drag" role="status" data-testid="chat-peek-bar">
                <span className="chat-peek-text">
                    Opened for <code>{peek}</code>
                </span>
                <button type="button" data-testid="chat-peek-back" onClick={() => setSessionViewMode(sessionId, 'chat')}>
                    <MessageSquareText size={12} aria-hidden="true" /> Back to Chat
                </button>
                <button type="button" data-testid="chat-peek-keep" title="Keep the terminal" aria-label="Keep Terminal" onClick={() => setSessionPeek(sessionId, null)}>
                    <X size={12} aria-hidden="true" /> Keep Terminal
                </button>
            </div>
        )
    }
    return (
        <ThreadSessionChat
            sessionId={sessionId}
            threadOrigin={threadOrigin}
            transport={electronChatTransport}
            fontSize={fontSize}
            preferences={preferences}
            onSessionLink={onSessionLink}
            onRenameSession={onRenameSession}
            onEndSession={onEndSession}
            isThread={isThread}
            focusOnShow={focusAfterTerminal.current ?? shouldFocusOnShow?.() ?? true}
            onOpenSessionTerminal={(childId, command) => {
                showSessionTerminal(childId, command, TERMINAL_FOCUS_TRIES)
                onSessionLink?.(`climanager://session/${childId}`)
            }}
            onOpenTerminal={(command) => showSessionTerminal(sessionId, command)}
        />
    )
}
