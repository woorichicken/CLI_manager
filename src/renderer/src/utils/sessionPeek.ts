import type { ChatThread } from '../../../shared/conversation'
import type { SessionScreenState } from '../../../shared/types'
import { formatAgo } from './board'
import { lineText, type StyledLine } from '../../../shared/terminalStyle'

/**
 * The pure parts of the session panel beside the Board and the Map (fb-1203 cd60f1da · b943c54c,
 * components/SessionPeekPanel.tsx).
 */

/** How many of the last lines a shell's panel shows. */
export const SHELL_TAIL_LINES = 40

/** The panel's status line, in the thread panel's three words: a finished-unseen or failed turn reads as idle there. */
/** A panel's status words: a thread's, or a session whose shell has exited (fb-1217 db194774). */
export type PanelStatus = ChatThread['status'] | 'exited'

export function peekPanelStatus(state: SessionScreenState, exited = false): PanelStatus {
    if (exited) return 'exited'
    return state === 'waiting' ? 'waiting' : state === 'working' ? 'working' : 'idle'
}

/** A shell's last lines for its panel: the blank rows under the prompt dropped, then the last `max`. */
export function shellTailLines<Line extends string | StyledLine>(lines: readonly Line[], max = SHELL_TAIL_LINES): Line[] {
    let end = lines.length
    while (end > 0 && (typeof lines[end - 1] === 'string' ? lines[end - 1] as string : lineText(lines[end - 1] as StyledLine)).trim() === '') end--
    return lines.slice(Math.max(0, end - max), end)
}

/**
 * What a press on a Board card or a Map pill does: a plain mouse click opens the panel beside the page;
 * a keyboard press (Enter or Space — `event.detail` 0) or a primary-modifier click (⌘-click on macOS,
 * Ctrl-click elsewhere — fb-1205b 6df972f9) goes straight to the session.
 */
export function pressAction(detail: number, primaryModifier = false): 'peek' | 'go' {
    return detail === 0 || primaryModifier ? 'go' : 'peek'
}

/**
 * When the session last printed anything, for the panel's status line (fb-1205 ddb24d92): «12m ago», «just now» —
 * the Board card's time (its peek's `lastOutputAt`). Nothing when it has printed nothing since the app started.
 * A redraw (a resize, a resume) counts as activity, as it does on the Board.
 */
export function lastActivityWords(lastOutputAt: number | undefined, now: number): string {
    const ago = formatAgo(lastOutputAt, now)
    return ago === '' ? '' : ago === 'now' ? 'just now' : `${ago} ago`
}
