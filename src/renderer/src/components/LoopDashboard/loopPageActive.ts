import { LOOP_TAB_ID, requestAppPageTab } from '../../hooks/usePluginTabs'
import { createContext, useContext } from 'react'

/**
 * Whether the Loop tab is in front (fb-1204 6a5d4ff2 — the Loop Dashboard was a window of its own, now a tab of the
 * main window that stays mounted while it is behind, to keep a half-filled Autocron form and the loop terminals).
 * Behind, nothing in it asks main anything or runs a timer: the subscriptions and the 3-second session checks read
 * this and stop. Default true, so a dashboard drawn outside the tab (none today) still works.
 */
export const LoopPageActiveContext = createContext(true)

export function useLoopPageActive(): boolean {
    return useContext(LoopPageActiveContext)
}

let requestedJob: string | null = null

export function showCronRuns(key: string): void {
    requestedJob = key
    requestAppPageTab(LOOP_TAB_ID, 'Loop')
}

export function takeRequestedJob(): string | null {
    const key = requestedJob
    requestedJob = null
    return key
}
