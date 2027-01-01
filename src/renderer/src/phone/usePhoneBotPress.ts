import { useSyncExternalStore } from 'react'
import { PHONE_API, type PhoneBot, type PhoneBotOpenResponse } from '../../../shared/phone'
import { PhoneApiError, postJson } from './api'

/**
 * What the person looks at: the session, as PhoneApp writes it in the address, and the view or sheet over it, which each
 * keep a history entry of their own. Known here also after the list has closed.
 */
const whatIsOnScreen = (): string => JSON.stringify([new URLSearchParams(window.location.search).get('session'), window.history.state])

interface Wakes {
    /** the bots being woken, each with the press that does it */
    opening: ReadonlyMap<string, object>
    /** by bot: why it could not be woken, until the next press */
    problems: ReadonlyMap<string, string>
    /** when this phone woke them: their rows stay until a list that was read has their sessions */
    woken: ReadonlyMap<string, number>
}

export interface PhoneBotPress extends Wakes {
    stayHere: () => void
    press: (bot: { name: string; sessionId: string | null }) => Promise<void>
}

const LISTED_BY_MS = 10_000
/** After this a bot can be pressed again; the Mac's answer still counts when it comes. */
const WAKE_LIMIT_MS = 60_000
const NO_ANSWER = "Couldn't wake it — the Mac did not answer."
let wakes: Wakes = { opening: new Map(), problems: new Map(), woken: new Map() }
/** the bot woken last, in whichever list: the only one that may take the screen; none once a bot that is awake was opened */
let follows: string | null = null
const listeners = new Set<() => void>()

function without<V>(map: ReadonlyMap<string, V>, bot: string): ReadonlyMap<string, V> {
    return new Map([...map].filter(([name]) => name !== bot))
}

function change(next: Partial<Wakes>): void {
    wakes = { ...wakes, ...next }
    for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

/** The list was read: what it says of a bot that is awake takes the place of what was kept here. */
export function botsWereListed(bots: readonly PhoneBot[] = []): void {
    const awake = new Set(bots.filter((bot) => bot.sessionId !== null).map((bot) => bot.name))
    const opening = new Map([...wakes.opening].filter(([name]) => !awake.has(name)))
    const woken = new Map([...wakes.woken].filter(([name, at]) => !awake.has(name) && Date.now() - at < LISTED_BY_MS))
    const problems = new Map([...wakes.problems].filter(([name]) => !awake.has(name)))
    if (opening.size < wakes.opening.size || woken.size < wakes.woken.size || problems.size < wakes.problems.size) change({ opening, woken, problems })
}

/** A tap on a bot: its session, opened on the Mac first while it sleeps. One memory for every list of the page. */
export function usePhoneBotPress(canDrive: boolean, onOpened: (sessionId: string) => void): PhoneBotPress {
    const shown = useSyncExternalStore(subscribe, () => wakes)
    const press: PhoneBotPress['press'] = async ({ name, sessionId }) => {
        if (wakes.opening.has(name)) return
        follows = sessionId ? null : name
        change({ problems: new Map() })
        if (sessionId) {
            onOpened(sessionId)
            return
        }
        const fail = (text: string): void => change({ problems: new Map(wakes.problems).set(name, text) })
        if (!canDrive) {
            fail('This device can only watch — wake it from the Mac or a device that can type.')
            return
        }
        const wake = {}
        const isWaking = (): boolean => wakes.opening.get(name) === wake
        const end = (): void => {
            if (isWaking()) change({ opening: without(wakes.opening, name) })
        }
        change({ opening: new Map(wakes.opening).set(name, wake) })
        const before = whatIsOnScreen()
        const limit = setTimeout(() => {
            if (!isWaking()) return
            fail(NO_ANSWER)
            end()
        }, WAKE_LIMIT_MS)
        try {
            const opened = await postJson<PhoneBotOpenResponse>(`${PHONE_API.bots}/${encodeURIComponent(name)}/open`, {})
            change({ woken: new Map(wakes.woken).set(name, Date.now()), problems: without(wakes.problems, name) })
            // another session, a view or a bot's questions opened while the bot woke up stay on screen, as on the Mac
            if (follows === name && whatIsOnScreen() === before) onOpened(opened.sessionId)
        } catch (failure) {
            // not while a later press wakes it
            if (isWaking() || !wakes.opening.has(name)) fail(failure instanceof PhoneApiError ? failure.message : NO_ANSWER)
        } finally {
            clearTimeout(limit)
            end()
        }
    }
    return { ...shown, press, stayHere: () => { follows = null } }
}
