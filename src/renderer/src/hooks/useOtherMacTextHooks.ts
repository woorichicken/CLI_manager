import { useEffect, useState } from 'react'
import { HOST_CATALOG_POLL_MS } from '../../../shared/hostCatalog'
import type { OtherMacTextHooksAnswer } from '../../../shared/textHooks'

export interface OtherMacTextHooksShown {
    id: string
    name: string
    /** Its Remote hosts entries here. */
    hostIds: string[]
    /** null while it is being asked for the first time. */
    answer: OtherMacTextHooksAnswer | null
}

/** A little more than the time between two looks at the other Macs: what is away longer, a look has seen. */
const READ_AGAIN_MS = HOST_CATALOG_POLL_MS + 2_000

/**
 * Every other Mac's hooks while they are on screen: read once, as the window comes back, and as a Mac starts or stops
 * answering or another one stands behind a Remote hosts entry. Not `active` (behind another tab): no Mac is asked.
 */
export function useOtherMacTextHooks(active = true): OtherMacTextHooksShown[] {
    const [shown, setShown] = useState<OtherMacTextHooksShown[]>([])
    useEffect(() => {
        if (!active) return
        let isGone = false
        let listing = 0
        let round = 0
        let known = ''
        let mustRead = false
        const refresh = async (always: boolean): Promise<void> => {
            mustRead ||= always
            const listed = ++listing
            const { others } = await window.api.getResourceMacs()
            if (isGone || listed !== listing) return
            const now = JSON.stringify(others.map(({ id, name, reachable, hostIds }) => [id, name, reachable, hostIds]))
            if (!mustRead && now === known) return
            mustRead = false
            known = now
            const asked = ++round
            setShown((before) => others.map(({ id, name, hostIds }) => ({ id, name: name || 'Another Mac', hostIds, answer: before.find((mac) => mac.id === id)?.answer ?? null })))
            // each as it answers: a slow Mac does not hold the others back
            const readOne = async (id: string, mayReadAgain: boolean): Promise<void> => {
                const answer = await window.api.getOtherMacTextHooks(id).catch((): OtherMacTextHooksAnswer => ({ ok: false, message: 'Its hooks could not be read.' }))
                if (isGone || asked !== round) return
                setShown((all) => all.map((mac) => (mac.id === id ? { ...mac, answer } : mac)))
                // away and back between two looks: nothing more is told about it
                if (!answer.ok && mayReadAgain) setTimeout(() => { if (!isGone && asked === round) void readOne(id, false) }, READ_AGAIN_MS)
            }
            for (const { id, reachable } of others) void readOne(id, reachable)
        }
        const read = (always: boolean) => (): void => void refresh(always).catch((error) => console.warn('[text-hooks] could not list the other Macs:', error))
        read(true)()
        const onFocus = read(true)
        const offs = [
            window.api.onHostCatalog(read(false)),
            // an app that closes while its terminals go on changes nothing in the hosts' list: only this is told
            window.api.onSharedWork(read(false))
        ]
        window.addEventListener('focus', onFocus)
        return () => {
            isGone = true
            for (const off of offs) off()
            window.removeEventListener('focus', onFocus)
        }
    }, [active])
    return shown
}
