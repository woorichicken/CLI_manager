import { useCallback, useEffect, useRef, useState } from 'react'
import type { BotItemView, RemoteBotItems } from '../../../shared/botItems'
import { REMOTE_BOTS_REFRESH_MS } from './useRemoteBots'

/** The window is in front: nobody looks at the list otherwise, so the other Mac is not asked. */
function windowInFront(): boolean {
    return document.visibilityState !== 'hidden' && document.hasFocus()
}

const questionKey = ({ checklistId, itemId, ask }: BotItemView): string => `${checklistId}:${itemId}:${ask?.id ?? ask?.at}`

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
    /** What that Mac took, for the lists asked for before it: one asked for later says it itself. */
    const marks = useRef(new Map<string, { read: boolean; asked: number }>())
    const withMarks = useCallback((answer: RemoteBotItems, turn: number): RemoteBotItems => ({
        ...answer,
        items: answer.items.map((item) => {
            const mark = marks.current.get(questionKey(item))
            return item.ask && mark && turn <= mark.asked ? { ...item, ask: { ...item.ask, readAt: mark.read ? Date.now() : null } } : item
        })
    }), [])

    const reload = useCallback((wanted?: (list: RemoteBotItems) => boolean) => {
        if (!target) return
        const turn = ++reads.current.asked
        const asked = `${target.hostId}/${target.name}`
        void window.api.listRemoteBotItems(target.hostId, target.name)
            .then((answer) => {
                if (keyRef.current !== asked || turn < reads.current.shown || (wanted && !wanted(answer))) return
                reads.current.shown = turn
                setList(withMarks(answer, turn))
            })
            .catch(() => {})
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key])

    const markRead = useCallback((item: BotItemView, read: boolean) => {
        if (keyRef.current !== key) return
        const { asked, shown } = reads.current
        marks.current.set(questionKey(item), { read, asked })
        setList((now) => now && withMarks(now, shown))
    }, [key, withMarks])

    useEffect(() => {
        setList(null)
        marks.current.clear()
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
