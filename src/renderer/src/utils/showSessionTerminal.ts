import { setSessionPeek, setSessionViewMode } from '../hooks/useSessionViewMode'

/** How long after the switch the terminal's input takes the focus: the terminal is drawn by then. */
const TERMINAL_FOCUS_DELAY_MS = 50

/**
 * A Chat asked for its session's terminal — a command only the terminal can show (`/config`, a bare `/model`) or
 * the Open Terminal button. The session goes to its terminal, with the "Back to Chat" bar when a command opened it,
 * and the keys go where the person now looks. Shared by the session's own Chat (SessionChatSlot) and the panel beside
 * the Board or the Map (SessionPeekPanel, #262 review 3), which then brings the session on screen.
 */
export function showSessionTerminal(sessionId: string, command?: string | null): void {
    setSessionViewMode(sessionId, 'terminal')
    if (command) setSessionPeek(sessionId, command)
    window.setTimeout(() => {
        document.querySelector<HTMLTextAreaElement>(`[data-session-id="${CSS.escape(sessionId)}"] .xterm-helper-textarea`)?.focus()
    }, TERMINAL_FOCUS_DELAY_MS)
}
