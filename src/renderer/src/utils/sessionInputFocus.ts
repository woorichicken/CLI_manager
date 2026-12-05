/**
 * Where the keyboard goes back to after something took it over the session and went away — a page tab (Map, Loop,
 * System Monitor) sent back, a rename field closed with Enter or Esc, the sidebar's search closed, Settings closed
 * (fb-1205b 86fd5a37 · 2436e3ba · 101a2274). Without it the keyboard fell to the page's body: the next keys reached
 * nothing, and a click was needed to type into the terminal again.
 *
 * One record for the window: the last session input that had the keyboard (a terminal's input, a Chat's message box).
 * Going back puts the keyboard there when it is still on screen, else in the session on screen. Shared by App (page
 * tabs, Settings) and the sidebar's rename fields and search — one rule for every way back.
 */

/** A session's input: xterm's hidden textarea, or a Chat's message box (`data-app-shortcuts`). */
const SESSION_INPUT = '.xterm-helper-textarea, .chat-view textarea[data-app-shortcuts="true"]'
const RETRY_MS = 50
const TRIES = 20

let lastInput: HTMLElement | null = null

/** Starts the record (App calls it once); returns the stop. */
export function trackSessionInputFocus(): () => void {
    const onFocusIn = (event: FocusEvent): void => {
        const target = event.target
        if (target instanceof HTMLElement && target.matches(SESSION_INPUT) && target.closest('[data-session-id]')) lastInput = target
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
}

function onScreen(element: Element | null): element is HTMLElement {
    if (!(element instanceof HTMLElement) || !element.isConnected) return false
    // hidden sessions are `visibility: hidden` (rendering invariant 2), which a size check does not see
    if (typeof element.checkVisibility === 'function') return element.checkVisibility({ visibilityProperty: true })
    return element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden'
}

/** The keyboard is nowhere a person typed: the page's body, or an element no longer on screen. */
export function keyboardIsLost(): boolean {
    const active = document.activeElement
    return !active || active === document.body || active === document.documentElement || !onScreen(active)
}

/**
 * A session input on screen: the one that had the keyboard last, else — only when the caller names one — that session's
 * (its Chat box first). Never just «a session on screen»: a session the Control API showed must not get the keyboard
 * nobody gave it (`apiFocusSessionIds` in App keeps it off on purpose).
 */
export function sessionInputOnScreen(sessionId?: string | null): HTMLElement | null {
    if (onScreen(lastInput)) return lastInput
    if (!sessionId) return null
    const own = Array.from(document.querySelectorAll<HTMLElement>(SESSION_INPUT)).filter(onScreen)
        .filter((input) => input.closest('[data-session-id]')?.getAttribute('data-session-id') === sessionId)
    return own.find((input) => !input.classList.contains('xterm-helper-textarea')) ?? own[0] ?? null
}

/** A page tab (Map, Board, Loop…) covers the sessions: their inputs are under it, out of sight. */
function pageTabInFront(): boolean {
    return document.querySelector('[data-page-tab][data-active="true"]') !== null
}

/**
 * Gives the keyboard back to the session on screen — only while it is lost (the body, or a field that went away): a
 * click or a key that put it somewhere meanwhile wins. The session may still be on its way to the screen (a page tab
 * going back, a pane re-laid), so it tries for about a second.
 */
export function returnFocusToSession(sessionId?: string | null, triesLeft = TRIES): void {
    window.setTimeout(() => {
        // under a page in front the keyboard would type into a session out of sight (101a2274's fault again)
        if (!keyboardIsLost() || pageTabInFront()) return
        const input = sessionInputOnScreen(sessionId)
        input?.focus()
        if (document.activeElement !== input && triesLeft > 1) returnFocusToSession(sessionId, triesLeft - 1)
    }, RETRY_MS)
}
