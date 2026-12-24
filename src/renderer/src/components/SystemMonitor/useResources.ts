import { useCallback, useEffect, useRef, useState } from 'react'
import type { ResourceAnswer, ResourceHistoryView, ResourceRange, ResourcesAtView, ResourcesNow } from '../../../../shared/resources'
import type { OwnerMac } from '../../../../shared/sharedCrons'

/** While the page is in front. Behind, it is unmounted and asks nothing. */
const REFRESH_MS = 30_000
/** Each read of another Mac is a call over ssh. */
const OTHER_MACS_MS = 60_000
const refreshOf = (macId: string | null): number => (macId === null ? REFRESH_MS : OTHER_MACS_MS)
const USERS_ASKED = 200

export interface MacChoice {
    /** null: this Mac. */
    id: string | null
    name: string
    reachable: boolean
    asOf: number | null
}

interface Kept<T> { value: T; readAt: number }
/** The last answers of each Mac this run, for one that stops answering. */
const keptNow = new Map<string, Kept<ResourcesNow>>()
const keptHistory = new Map<string, Kept<ResourceHistoryView>>()
const keyOf = (macId: string | null, rest = ''): string => `${macId ?? 'here'} ${rest}`

export interface Shown<T> {
    value: T | null
    /** Why the last read gave nothing; `value` is then the answer before it. */
    problem: string | null
    readAt: number | null
}
const NOTHING = { value: null, problem: null, readAt: null }

function shownOf<T>(answer: ResourceAnswer<T>, kept: Map<string, Kept<T>>, key: string): Shown<T> {
    if (answer.ok) {
        kept.set(key, { value: answer.value, readAt: Date.now() })
        return { value: answer.value, problem: null, readAt: Date.now() }
    }
    const before = kept.get(key)
    return { value: before?.value ?? null, problem: answer.message, readAt: before?.readAt ?? null }
}

const failed = (error: unknown): { ok: false; message: string } => ({ ok: false, message: error instanceof Error ? error.message : String(error) })

/** This Mac and the others of its group, and how each one is. */
export function useMacs(refreshKey: number): { macs: MacChoice[]; now: Record<string, Shown<ResourcesNow>> } {
    const [macs, setMacs] = useState<MacChoice[]>([])
    const [now, setNow] = useState<Record<string, Shown<ResourcesNow>>>({})
    useEffect(() => {
        let alive = true
        const readList = async (): Promise<MacChoice[]> => {
            const { here, others } = await window.api.getResourceMacs()
            const list: MacChoice[] = [{ id: null, name: here, reachable: true, asOf: null }, ...others.map((mac: OwnerMac) => ({ id: mac.id, name: mac.name || 'Another Mac', reachable: mac.reachable, asOf: mac.asOf }))]
            if (alive) setMacs(list)
            return list
        }
        const readAll = async (): Promise<void> => {
            const list = await readList()
            // each as it answers: a slow Mac does not hold the others back
            await Promise.all(list.map(async (mac) => {
                const answer = await window.api.getResourcesNow(mac.id).catch(failed)
                if (alive) setNow((all) => ({ ...all, [keyOf(mac.id)]: shownOf(answer, keptNow, keyOf(mac.id)) }))
            }))
        }
        const run = (): void => void readAll().catch((error) => console.warn('[resources] the Macs could not be read:', error))
        run()
        const timer = setInterval(run, OTHER_MACS_MS)
        const off = window.api.onHostCatalog(() => void readList().catch(() => undefined))
        return () => {
            alive = false
            clearInterval(timer)
            off()
        }
    }, [refreshKey])
    return { macs, now }
}

export const nowOf = (all: Record<string, Shown<ResourcesNow>>, macId: string | null): Shown<ResourcesNow> => all[keyOf(macId)] ?? NOTHING

export function useHistory(macId: string | null, range: ResourceRange, refreshKey: number): Shown<ResourceHistoryView> {
    const key = keyOf(macId, range)
    const [shown, setShown] = useState<{ key: string } & Shown<ResourceHistoryView>>({ key: '', ...NOTHING })
    useEffect(() => {
        let alive = true
        const read = (): void => void window.api.getResourceHistory(macId, { range }).catch(failed).then((answer) => { if (alive) setShown({ key, ...shownOf(answer, keptHistory, key) }) })
        read()
        const timer = setInterval(read, refreshOf(macId))
        return () => {
            alive = false
            clearInterval(timer)
        }
    }, [macId, range, key, refreshKey])
    if (shown.key === key) return shown
    const before = keptHistory.get(key)
    return before ? { value: before.value, problem: null, readAt: before.readAt } : NOTHING
}

/** Who used it at `moment`; null follows now. */
export function useUsersAt(macId: string | null, moment: number | null, refreshKey: number): Shown<ResourcesAtView> {
    const key = keyOf(macId, String(moment ?? 'now'))
    const [shown, setShown] = useState<{ key: string } & Shown<ResourcesAtView>>({ key: '', ...NOTHING })
    const latest = useRef(key)
    latest.current = key
    const read = useCallback(async () => {
        const answer = await window.api.getResourcesAt(macId, { ...(moment === null ? {} : { time: Math.round(moment) }), limit: USERS_ASKED }).catch(failed)
        if (latest.current !== key) return
        setShown(answer.ok ? { key, value: answer.value, problem: null, readAt: Date.now() } : (before) => ({ key, value: before.key === key ? before.value : null, problem: answer.message, readAt: before.key === key ? before.readAt : null }))
    }, [macId, moment, key])
    useEffect(() => {
        void read()
        // a past moment does not change
        if (moment !== null) return undefined
        const timer = setInterval(() => void read(), refreshOf(macId))
        return () => clearInterval(timer)
    }, [read, macId, moment, refreshKey])
    // the answer to another question — another Mac, another moment — is never shown for this one
    return shown.key === key ? shown : NOTHING
}
