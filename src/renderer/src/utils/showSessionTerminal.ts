import { setSessionPeek, setSessionViewMode } from '../hooks/useSessionViewMode'

/** How long after the switch the terminal's input takes the focus: the terminal is drawn by then. */
const TERMINAL_FOCUS_DELAY_MS = 50
/** Retries for a session that is still on its way to the screen (~1 second total). */
export const TERMINAL_FOCUS_TRIES = 20

/**
 * Put the keys in a session's terminal input. When `triesLeft > 1`, retries while the session
 * is still switching onto the screen so keys reach it without a click.
 */
export function focusTerminalInput(sessionId: string, triesLeft = TERMINAL_FOCUS_TRIES): void {
    window.setTimeout(() => {
        const input = document.querySelector<HTMLTextAreaElement>(
            `[data-session-id="${CSS.escape(sessionId)}"] .xterm-helper-textarea`
        )
        input?.focus()
        if (document.activeElement !== input && triesLeft > 1) focusTerminalInput(sessionId, triesLeft - 1)
    }, TERMINAL_FOCUS_DELAY_MS)
}

/**
 * A Chat asked for its session's terminal — a command only the terminal can show (`/config`, a bare `/model`) or
 * the Open Terminal button. The session goes to its terminal, with the "Back to Chat" bar when a command opened it,
 * and the keys go where the person now looks. Shared by the session's own Chat (SessionChatSlot), the panel beside
 * the Board or the Map (SessionPeekPanel, #262 review 3), and Autocron / Control API focus events (App, #262 N4).
 */
export function showSessionTerminal(sessionId: string, command?: string | null, focusTries = 1): void {
    setSessionViewMode(sessionId, 'terminal')
    if (command) setSessionPeek(sessionId, command)
    focusTerminalInput(sessionId, focusTries)
}
