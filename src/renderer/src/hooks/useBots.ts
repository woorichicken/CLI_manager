import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import type { BotView } from '../../../shared/bots'
import { BOTS_REFRESH_MS, sameBots } from '../utils/bots'

export interface BotsList {
    /** Null until the first answer. */
    bots: BotView[] | null
    /** The bots folder (Settings botsFolder, else the default). */
    root: string
    reload: () => void
}

interface Known {
    bots: BotView[] | null
    root: string
}

let known: Known = { bots: null, root: '' }
const listeners = new Set<() => void>()
let inFlight = false
/** A reload asked for while a read was out: the answer may be older than what changed, so read once more. */
let again = false

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

function load(): void {
    if (inFlight) {
        again = true
        return
    }
    inFlight = true
    window.api.listBots()
        .then((answer) => {
            const bots = known.bots && sameBots(known.bots, answer.bots) ? known.bots : answer.bots
            if (bots === known.bots && answer.root === known.root) return
            known = { bots, root: answer.root }
            for (const listener of listeners) listener()
        })
        .catch(() => {})
        .finally(() => {
            inFlight = false
            if (again) {
                again = false
                load()
            }
        })
}

/** Read once if nothing was read yet: a bot's session drawn where the bots folder is not listed still shows its name. */
export function ensureBotsRead(): void {
    if (known.bots === null && !inFlight) load()
}

/**
 * The bots last read from the bots folder — without reading it. App orders ⌘[ ] by the sidebar's Bots section with
 * this; null until the section, or the closed sidebar's rail, has read once.
 */
export function useKnownBots(): BotView[] | null {
    return useSyncExternalStore(subscribe, () => known.bots)
}

/** One bot of that list: only its own rows are drawn again when the list changes. */
export function useKnownBot(name: string | undefined): BotView | undefined {
    return useSyncExternalStore(subscribe, () => (name === undefined ? undefined : known.bots?.find((bot) => bot.name === name)))
}

/**
 * The bots folder, listed while `active` (the sidebar's Bots section or the rail's count on screen) — again every few seconds and when the
 * window comes back to the front, since a bot made over the Control API or by hand tells no window. Otherwise nothing
 * is read; the last answer is kept. An answer with the same bots keeps the same array, so nothing renders for it.
 */
export function useBots(active: boolean): BotsList {
    const snapshot = useSyncExternalStore(subscribe, () => known)
    const activeRef = useRef(active)
    activeRef.current = active

    useEffect(() => {
        if (!active) return
        load()
        const timer = setInterval(load, BOTS_REFRESH_MS)
        const onFocus = (): void => { if (activeRef.current) load() }
        window.addEventListener('focus', onFocus)
        return () => {
            clearInterval(timer)
            window.removeEventListener('focus', onFocus)
        }
    }, [active])

    const reload = useCallback(() => load(), [])
    return { bots: snapshot.bots, root: snapshot.root, reload }
}
