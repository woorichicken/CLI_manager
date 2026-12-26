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
/**
 * Inputs on a page tab — a Board or Map session's side pane, the Loop tab's Chat and terminals, a plugin's page: not where
 * the keyboard goes back to. They leave with the page, and a record of them hid the session's own input (review #303).
 */
export const PAGE_AREA = '[data-board-page], [data-map-page], [data-loop-page], [data-plugins-page], [data-plugin-tab-page], [data-system-monitor-page], [data-session-peek]'
const THREAD_CARD = '[data-testid="chat-thread-panel"]'
const RETRY_MS = 50
const TRIES = 20

let lastInput: HTMLElement | null = null
/** The split view's active pane (App sets it; null in single view): the person's pick wins over the last input. */
let activeSplitSession: string | null = null

/** A session the Control API brought forward (its `focus`, an open with focus) — until the person next clicks. */
let apiShownSession: string | null = null

/** App: the session of the split view's active pane, or null (single view, a document pane). */
export function setActiveSplitSession(sessionId: string | null): void {
    activeSplitSession = sessionId
}

/** App: the Control API brought this session forward — in split view that makes its pane active, not the person. */
export function noteApiShownSession(sessionId: string): void {
    apiShownSession = sessionId
}

/** Starts the record (App calls it once); returns the stop. */
export function trackSessionInputFocus(): () => void {
    const onFocusIn = (event: FocusEvent): void => {
        const target = event.target
        if (!(target instanceof HTMLElement) || !target.matches(SESSION_INPUT) || !target.closest('[data-session-id]')) return
        if (target.closest(PAGE_AREA)) return
        lastInput = target
    }
    // a click is the person's: a pane made active from now on is theirs
    const onPointerDown = (): void => {
        apiShownSession = null
    }
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
        document.removeEventListener('focusin', onFocusIn)
        document.removeEventListener('pointerdown', onPointerDown, true)
    }
}

export function onScreen(element: Element | null): element is HTMLElement {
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
 * nobody gave it (`apiShowing` in App keeps it off on purpose).
 */
export function sessionInputOnScreen(sessionId?: string | null): HTMLElement | null {
    if (onScreen(lastInput)) {
        // split view: the pane the person made active since (its header, a tab) — not the one typed in before; a pane
        // the Control API made active gets nothing (as in single view)
        if (activeSplitSession && activeSplitSession !== apiShownSession && (sessionPaneOf(lastInput) ?? sessionOf(lastInput)) !== activeSplitSession) {
            return inputOf(activeSplitSession)
        }
        const input = inSight(lastInput)
        return input && notUnderCard(input)
    }
    if (!sessionId) return null
    return inputOf(sessionId)
}

/** The session whose pane this is in. App marks the element that holds all of a pane: its terminal, its Chat with any thread's card, its memo. */
export function sessionPaneOf(target: EventTarget | null): string | null {
    return target instanceof Element ? target.closest('[data-session-pane]')?.getAttribute('data-session-pane') ?? null : null
}

function sessionOf(input: HTMLElement): string | null {
    return input.closest('[data-session-id]')?.getAttribute('data-session-id') ?? null
}

/** A terminal with its session's Chat over it: drawn, but out of sight — what is typed there would not be seen. */
function underChat(input: HTMLElement): boolean {
    return input.classList.contains('xterm-helper-textarea') && onScreen(input.closest('[data-session-id]')?.querySelector('.chat-view') ?? null)
}

/** Where the keyboard goes back to for an element that had it: itself, or — a terminal its Chat has come over since — that Chat's box, if it has one. */
export function inSight(input: HTMLElement): HTMLElement | null {
    const session = sessionOf(input)
    return session && underChat(input) ? inputOf(session) : input
}

/** A session's input on screen, its Chat box first; none while its Chat has no box (its shell ended) — never one on a page tab, nor in the card its thread has in another session's Chat. */
export function inputOf(sessionId: string): HTMLElement | null {
    const own = Array.from(document.querySelectorAll<HTMLElement>(SESSION_INPUT)).filter(onScreen)
        .filter((input) => !underChat(input) && !input.closest(PAGE_AREA) && !input.closest(THREAD_CARD) && sessionOf(input) === sessionId)
    const input = own.find((input) => !input.classList.contains('xterm-helper-textarea')) ?? own[0] ?? null
    return input && notUnderCard(input)
}

/**
 * In a narrow pane a thread's card is drawn over the whole Chat: the person reads and types in the card, so the keyboard
 * goes there, not to the message box under it. A card that has no message box takes the keyboard itself.
 */
function notUnderCard(input: HTMLElement): HTMLElement {
    const under = input.getBoundingClientRect()
    const card = Array.from(input.closest('.chat-view')?.querySelectorAll<HTMLElement>(THREAD_CARD) ?? []).find((element) => {
        const over = element.getBoundingClientRect()
        return !element.contains(input) && onScreen(element)
            && over.left <= under.left && over.right >= under.right && over.top <= under.top && over.bottom >= under.bottom
    })
    if (!card) return input
    return Array.from(card.querySelectorAll<HTMLElement>(SESSION_INPUT)).find(onScreen) ?? card
}

/** After a message box was given the keyboard: when a thread's card covers it, the card gets it. */
export function moveFocusOutFromUnderCard(): void {
    const active = document.activeElement
    if (active instanceof HTMLElement && active.matches(SESSION_INPUT)) notUnderCard(active).focus()
}

/** A window over the app (a file preview, anything aria-modal): its keyboard, not the session's. One kept in a page tab that is behind does not count. */
export function dialogInFront(): boolean {
    return Array.from(document.querySelectorAll('[data-file-preview], [aria-modal="true"]')).some(onScreen)
}

/** A page tab (Map, Board, Loop…) covers the sessions: their inputs are under it, out of sight. */
function pageTabInFront(): boolean {
    return document.querySelector('[data-page-tab][data-active="true"]') !== null
}

/**
 * Gives the keyboard back to the session on screen — only while it is lost (the body, or a field that went away): a
 * click or a key that put it somewhere meanwhile wins. The input may still be on its way to the screen (a page tab
 * going back, a pane re-laid), so it tries for about a second — only while there is one to wait for, and never under
 * a dialog that opened meanwhile (its keyboard, review #303).
 */
export function returnFocusToSession(sessionId?: string | null, triesLeft = TRIES): void {
    window.setTimeout(() => {
        // under a page in front the keyboard would type into a session out of sight (101a2274's fault again)
        if (!keyboardIsLost() || pageTabInFront() || dialogInFront()) return
        const input = sessionInputOnScreen(sessionId)
        input?.focus()
        if (document.activeElement === input || triesLeft <= 1) return
        // nothing to give it to, nor anything coming: done
        if (!input && !lastInput?.isConnected) return
        returnFocusToSession(sessionId, triesLeft - 1)
    }, RETRY_MS)
}

/**
 * The person asked for this session from outside the window's lists (an alert, the Loop tab): the keyboard goes there
 * also from another input still on screen, a split pane's. Tried until the session is on screen, never under a dialog.
 */
export function focusSessionInput(sessionId: string, triesLeft = TRIES): void {
    window.setTimeout(() => {
        const input = pageTabInFront() || dialogInFront() ? null : inputOf(sessionId)
        input?.focus()
        if ((!input || document.activeElement !== input) && triesLeft > 1) focusSessionInput(sessionId, triesLeft - 1)
    }, RETRY_MS)
}
