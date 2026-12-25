import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { OwnerCronDetail, OwnerMac } from '../../../shared/sharedCrons'
import type { SharedItem, SharedKind } from '../../../shared/sharedWork'

/** Another Mac's job as this Mac has it: a copy to look at, and the Mac to ask for anything else. */
export interface OwnerCopy<K extends SharedKind> {
    key: string
    mac: OwnerMac
    copy: Extract<SharedItem, { kind: K }>
}
export type OwnerCron = OwnerCopy<'cron'>

export const ownerCronKey = (macId: string, cronId: string): string => `${macId}/${cronId}`

/** The other Macs and their jobs (decision 0034), kept while `active` and followed as they change. */
export function useSharedCrons(active: boolean): { macs: OwnerMac[]; crons: OwnerCron[] } {
    const { macs, copies } = useOwnerCopies('cron', active)
    return useMemo(() => ({ macs, crons: copies }), [macs, copies])
}

/** The other Macs and their items of one kind, kept while `active` and followed as they change. */
export function useOwnerCopies<K extends SharedKind>(kind: K, active: boolean): { macs: OwnerMac[]; copies: OwnerCopy<K>[] } {
    const [state, setState] = useState<{ macs: OwnerMac[]; copies: OwnerCopy<K>[] }>({ macs: [], copies: [] })
    useEffect(() => {
        if (!active) return undefined
        let alive = true
        const read = (): void => {
            void window.api.getSharedWork(kind).then(({ macs, items }) => {
                if (!alive) return
                const byId = new Map(macs.map((mac) => [mac.id, mac]))
                setState({
                    macs,
                    copies: items.flatMap(({ owner, item }) => {
                        const mac = byId.get(owner)
                        return mac ? [{ key: ownerCronKey(owner, item.id), mac, copy: item }] : []
                    })
                })
            }).catch(() => undefined)
        }
        read()
        // the rows, and how their Mac stands
        const offs = [window.api.onSharedWork(read), window.api.onHostCatalog(read)]
        return () => {
            alive = false
            for (const off of offs) off()
        }
    }, [active, kind])
    return state
}

export interface OwnerCronRead {
    detail: OwnerCronDetail | null
    problem: string | null
    /** Reads it again and waits until what is shown is the newest read. */
    settle: () => Promise<void>
}

/**
 * The whole job and its runs, read from its own Mac when it is opened and again when its row here changes. One that
 * could not be read is read once more each time it comes back `inFront`.
 */
export function useOwnerCron(cron: OwnerCron, inFront: boolean, saved: OwnerCronDetail | null = null): OwnerCronRead {
    const { mac, copy } = cron
    const [read, setRead] = useState<{ detail: OwnerCronDetail | null; problem: string | null }>({ detail: saved, problem: null })
    const newest = useRef(0)
    const reading = useRef<Promise<void>>(Promise.resolve())
    const askable = mac.direct && mac.reachable
    const ask = useCallback(async (asked: number): Promise<void> => {
        if (!askable) return
        const answer = await window.api.getOwnerCron(mac.id, copy.id)
        if (asked === newest.current) {
            setRead((kept) => (answer.ok ? { detail: answer.value.runs ? answer.value : { ...answer.value, runs: kept.detail?.runs ?? null }, problem: null } : { detail: kept.detail, problem: answer.message }))
        }
    }, [mac.id, copy.id, askable])
    const reload = useCallback((): void => {
        reading.current = ask(++newest.current).catch(() => undefined)
    }, [ask])
    const settle = useCallback(async (): Promise<void> => {
        reload()
        // a row that changed meanwhile started a newer read
        for (let last: Promise<void> | null = null; last !== reading.current;) await (last = reading.current)
    }, [reload])
    useEffect(() => {
        reload()
        return () => {
            newest.current++
        }
    }, [reload, copy.rev, copy.ownerBot, copy.lastRun?.at, copy.lastRun?.status, copy.lastRun?.note, copy.lastRun?.sessionId])
    const isUnread = useRef(false)
    isUnread.current = read.problem !== null || read.detail?.runs === null
    const wasInFront = useRef(inFront)
    useEffect(() => {
        const cameBack = inFront && !wasInFront.current
        wasInFront.current = inFront
        if (cameBack && isUnread.current) reload()
    }, [inFront, reload])
    return { ...read, settle }
}
