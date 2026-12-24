import { useCallback, useEffect, useRef, useState } from 'react'
import { BOT_ITEMS_QUESTIONS_SHOWN, botItemSections, type BotItemView, type RemoteBotItems } from '../../../shared/botItems'
import { REMOTE_BOTS_REFRESH_MS } from './useRemoteBots'

/** The window is in front: nobody looks at the list otherwise, so the other Mac is not asked. */
function windowInFront(): boolean {
    return document.visibilityState !== 'hidden' && document.hasFocus()
}

/** `item`'s question is still in the list with its box on screen; `allShown`: the person opened «Show all». */
export function keepsQuestion(items: readonly BotItemView[], item: BotItemView, allShown: boolean): boolean {
    const at = botItemSections(items).needsYou.findIndex((entry) => entry.checklistId === item.checklistId && entry.itemId === item.itemId && entry.ask !== null)
    return at >= 0 && (allShown || at < BOT_ITEMS_QUESTIONS_SHOWN)
}

/**
 * A bot's items on another Mac (decision 0027, 2026-12-20), read while its list is open — once as it opens, then as the
 * bots are (every 20 s, only while the window is in front, and on focus). A closed list asks nothing; main keeps the
 * last answer when a read fails and says why. `reload` leaves an answer `wanted` turns down to the next regular read.
 */
export function useRemoteBotItems(target: { hostId: string; name: string } | null): { list: RemoteBotItems | null; reload: (wanted?: (list: RemoteBotItems) => boolean) => void } {
    const [list, setList] = useState<RemoteBotItems | null>(null)
    const key = target ? `${target.hostId}/${target.name}` : null
    const keyRef = useRef(key)
    keyRef.current = key

    const reload = useCallback((wanted?: (list: RemoteBotItems) => boolean) => {
        if (!target) return
        const asked = `${target.hostId}/${target.name}`
        void window.api.listRemoteBotItems(target.hostId, target.name)
            .then((answer) => {
                if (keyRef.current === asked && (!wanted || wanted(answer))) setList(answer)
            })
            .catch(() => {})
        // eslint-disable-next-line react-hooks/exhaustive-deps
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

    return { list, reload }
}
