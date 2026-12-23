import { useCallback, useEffect, useRef, useState } from 'react'
import type { OwnerCronDetail, OwnerMac } from '../../../shared/sharedCrons'
import type { SharedCron } from '../../../shared/sharedWork'

/** Another Mac's job as this Mac has it: a copy to look at, and the Mac to ask for anything else. */
export interface OwnerCron {
    key: string
    mac: OwnerMac
    copy: SharedCron
}

export const ownerCronKey = (macId: string, cronId: string): string => `${macId}/${cronId}`

/** The other Macs and their jobs (decision 0034), kept while `active` and followed as they change. */
export function useSharedCrons(active: boolean): { macs: OwnerMac[]; crons: OwnerCron[] } {
    const [state, setState] = useState<{ macs: OwnerMac[]; crons: OwnerCron[] }>({ macs: [], crons: [] })
    useEffect(() => {
        if (!active) return undefined
        let alive = true
        const read = (): void => {
            void window.api.getSharedWork('cron').then(({ macs, items }) => {
                if (!alive) return
                const byId = new Map(macs.map((mac) => [mac.id, mac]))
                setState({
                    macs,
                    crons: items.flatMap(({ owner, item }) => {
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
    }, [active])
    return state
}

export interface OwnerCronRead {
    detail: OwnerCronDetail | null
    problem: string | null
    reload: () => Promise<void>
}

/** The whole job and its runs, read from its own Mac when it is opened and again when its row here changes. */
export function useOwnerCron(cron: OwnerCron, saved: OwnerCronDetail | null = null): OwnerCronRead {
    const { mac, copy } = cron
    const [read, setRead] = useState<{ detail: OwnerCronDetail | null; problem: string | null }>({ detail: saved, problem: null })
    const newest = useRef(0)
    const askable = mac.direct && mac.reachable
    const reload = useCallback(async (): Promise<void> => {
        if (!askable) return
        const asked = ++newest.current
        const answer = await window.api.getOwnerCron(mac.id, copy.id)
        if (asked === newest.current) {
            setRead((kept) => (answer.ok ? { detail: answer.value, problem: null } : { detail: kept.detail, problem: answer.message }))
        }
    }, [mac.id, copy.id, askable])
    useEffect(() => {
        void reload()
        return () => {
            newest.current++
        }
    }, [reload, copy.rev, copy.lastRun?.at])
    return { ...read, reload }
}
