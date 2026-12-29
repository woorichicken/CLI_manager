import { useSyncExternalStore } from 'react'
import { YOUR_TURN_KEY, type EndedTurn, type YourTurnMarks } from '../../../shared/yourTurn'

let marks: YourTurnMarks = {}
let started = false
const listeners = new Set<() => void>()

function adopt(next: YourTurnMarks): void {
    if (next === marks) return
    marks = next
    for (const listener of listeners) listener()
}

function oldCopy(): string | null {
    try {
        return localStorage.getItem(YOUR_TURN_KEY)
    } catch {
        return null
    }
}

/** What this window kept before main did goes over once; the copy here goes only when main has it on the disk. */
async function handOver(): Promise<void> {
    const old = oldCopy()
    if (old === null || !(await window.api.takeOverYourTurn(old))) return
    try {
        localStorage.removeItem(YOUR_TURN_KEY)
    } catch {
        // blocked storage: main takes no second copy
    }
}

/** Main keeps the marks whether or not a window looks; every window calls this once. */
export function startYourTurn(): void {
    if (started) return
    started = true
    let told = false
    window.api.onYourTurn(next => {
        told = true
        adopt(next)
    })
    void handOver()
        .catch(() => undefined)
        .then(() => window.api.getYourTurn())
        .then(next => {
            if (!told) adopt(next)
        })
        .catch(() => undefined)
}

/** Null when they are checked off on the disk; otherwise why their rows are still here. */
export async function clearFinished(turns: readonly EndedTurn[]): Promise<string | null> {
    try {
        const result = await window.api.checkYourTurn(turns.map(({ id, at }) => ({ id, at })))
        return result.status === 'done' ? null : result.message
    } catch {
        return 'Not checked off: CLI Manager did not answer.'
    }
}

/** `at`: when the turn on screen ended. */
export const markYourTurnDone = (id: string, at: number): Promise<string | null> => clearFinished([{ id, at }])

function subscribe(listener: () => void): () => void {
    startYourTurn()
    listeners.add(listener)
    return () => listeners.delete(listener)
}

export function useYourTurn(): YourTurnMarks {
    return useSyncExternalStore(subscribe, () => marks)
}
