import { useCallback, useEffect, useRef, useState } from 'react'
import type { BotItemView, RemoteBotItems } from '../../../shared/botItems'
import { REMOTE_BOTS_REFRESH_MS } from './useRemoteBots'

/** The window is in front: nobody looks at the list otherwise, so the other Mac is not asked. */
function windowInFront(): boolean {
    return document.visibilityState !== 'hidden' && document.hasFocus()
}

/**
 * A bot's items on another Mac (decision 0027, 2026-12-20), read while its list is open — once as it opens, then as the
 * bots are (every 20 s, only while the window is in front, and on focus). A closed list asks nothing; main keeps the
 * last answer when a read fails and says why. `reload` leaves an answer `wanted` turns down to the next regular read.
 */
export function useRemoteBotItems(target: { hostId: string; name: string } | null): { list: RemoteBotItems | null; reload: (wanted?: (list: RemoteBotItems) => boolean) => void; markRead: (item: BotItemView, read: boolean) => void } {
    const [list, setList] = useState<RemoteBotItems | null>(null)
    const key = target ? `${target.hostId}/${target.name}` : null
    const keyRef = useRef(key)
    keyRef.current = key
    const reads = useRef({ asked: 0, shown: 0 })

    const reload = useCallback((wanted?: (list: RemoteBotItems) => boolean) => {
        if (!target) return
        const turn = ++reads.current.asked
        const asked = `${target.hostId}/${target.name}`
        void window.api.listRemoteBotItems(target.hostId, target.name)
            .then((answer) => {
                if (keyRef.current !== asked || turn < reads.current.shown || (wanted && !wanted(answer))) return
                reads.current.shown = turn
                setList(answer)
            })
            .catch(() => {})
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key])

    /** As its Mac took it; a list asked for before that does not take it back. */
    const markRead = useCallback((item: BotItemView, read: boolean) => {
        if (keyRef.current !== key) return
        reads.current.shown = ++reads.current.asked
        setList((shown) => shown && {
            ...shown,
            items: shown.items.map((one) => (one.checklistId === item.checklistId && one.itemId === item.itemId && one.ask && one.ask.id === item.ask?.id ? { ...one, ask: { ...one.ask, readAt: read ? Date.now() : null } } : one))
        })
    }, [key])

    useEffect(() => {
        setList(null)
        if (!key) return
        reload()
        const timer = setInterval(() => { if (windowInFront()) reload() }, REMOTE_BOTS_REFRESH_MS)
        const onFocus = (): void => reload()
        window.addEventListener('focus', onFocus)
        return () => {
            clearInterval(timer)
            window.removeEventListener('focus', onFocus)
        }
    }, [key, reload])

    return { list, reload, markRead }
}
