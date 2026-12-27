export const isMac = navigator.platform.toUpperCase().includes('MAC')

/**
 * Whether the platform's app-shortcut modifier is held: Cmd on macOS, Ctrl elsewhere.
 *
 * On macOS Ctrl is never ours. Ctrl+W, Ctrl+R, Ctrl+J, Ctrl+K and Ctrl+[ (Escape)
 * are terminal keys — treating Ctrl as Cmd closed tabs and opened the memo while
 * the user was editing a shell line.
 */
export function hasPrimaryModifier(e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>): boolean {
    return isMac ? e.metaKey : e.ctrlKey
}

/** The press that opens a context menu: the right button, or Ctrl-click on macOS. */
export function isMenuPress(e: Pick<MouseEvent, 'button' | 'ctrlKey'>): boolean {
    return e.button === 2 || (isMac && e.ctrlKey)
}

export const browserLinkHint = `${isMac ? '⌘' : 'Ctrl'}+click to open in the Browser tab · Esc comes back`
export const BROWSER_LINK_HINT_WIDTH = 352

export function isBrowserLinkPress(e: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): boolean {
    return e.button === 0 && !e.altKey && !e.shiftKey && (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)
}

export function movedSincePress(start: { x: number; y: number } | null, end: { clientX: number; clientY: number }): boolean {
    const dragThreshold = 4
    return start !== null && Math.hypot(end.clientX - start.x, end.clientY - start.y) >= dragThreshold
}

/** Ctrl on macOS — a key meant for the terminal, never an app shortcut. */
export function hasTerminalOnlyModifier(e: KeyboardEvent): boolean {
    return isMac && e.ctrlKey
}

/**
 * Window x where header content may start on macOS: the main window's traffic lights (x 15, three
 * ~13px buttons ~23px apart, so they end near x 75) plus a gap. The lights are drawn over the content,
 * so the header row that sits under them — the sidebar's, or the main header's when the sidebar is
 * closed — keeps just this spot free (91fce7bf r2). 0 elsewhere: no lights to clear.
 */
export const TRAFFIC_LIGHTS_CLEAR_X = isMac ? 84 : 0
