import { useSyncExternalStore } from 'react'
import type { SessionScreenStatus } from '../../../shared/types'
import { applyYourTurn, checkYourTurn, parseYourTurn, YOUR_TURN_KEY, type YourTurnMarks } from '../utils/yourTurn'

let marks: YourTurnMarks = {}
/** what `marks` was read from or written as; undefined before the first read */
let raw: string | null | undefined
/** the last write did not reach the storage: this window's copy is the newer one */
let unsaved = false
const listeners = new Set<() => void>()

function adopt(stored: string | null): void {
    if (stored === raw) return
    raw = stored
    marks = parseYourTurn(stored)
}

/** The marks as every window last left them. */
function latest(): YourTurnMarks {
    if (unsaved) return marks
    try {
        adopt(localStorage.getItem(YOUR_TURN_KEY))
    } catch {
        // blocked storage: this window's copy is all there is
    }
    return marks
}

function read(): YourTurnMarks {
    return raw === undefined ? latest() : marks
}

/** Changes what is stored now, not this window's copy: another window's Done stays done. */
function update(change: (marks: YourTurnMarks) => YourTurnMarks): void {
    const shown = marks
    const before = latest()
    marks = change(before)
    if (marks !== before || unsaved) {
        const next = JSON.stringify(marks)
        try {
            localStorage.setItem(YOUR_TURN_KEY, next)
            raw = next
            unsaved = false
        } catch {
            unsaved = true
        }
    }
    if (marks !== shown) for (const listener of listeners) listener()
}

/** The screen status store passes on what main sent, whether or not the Work tab is open. */
export function noteYourTurn(changes: readonly SessionScreenStatus[]): void {
    update(marks => applyYourTurn(marks, changes))
}

/** `at`: when the turn on screen ended. */
export function markYourTurnDone(sessionId: string, at: number): void {
    update(marks => checkYourTurn(marks, sessionId, at))
}

export function clearFinished(turns: readonly { id: string; at: number }[]): void {
    update(marks => turns.reduce((next, turn) => checkYourTurn(next, turn.id, turn.at), marks))
}

function onOtherWindow(event: StorageEvent): void {
    if (event.key !== YOUR_TURN_KEY) return
    // not the event's value: it is older than what this window wrote since
    const shown = marks
    if (latest() === shown) return
    for (const listener of listeners) listener()
}

if (typeof window !== 'undefined') window.addEventListener('storage', onOtherWindow)

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

export function useYourTurn(): YourTurnMarks {
    return useSyncExternalStore(subscribe, read)
}
