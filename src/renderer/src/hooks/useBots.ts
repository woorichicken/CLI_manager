import { useCallback, useEffect, useRef, useState } from 'react'
import type { BotView } from '../../../shared/bots'
import { BOTS_REFRESH_MS, sameBots } from '../utils/bots'

export interface BotsList {
    /** Null until the first answer. */
    bots: BotView[] | null
    /** The bots folder (Settings botsFolder, else the default). */
    root: string
    reload: () => void
}

/**
 * The bots folder, listed while the Bots tab is in front (`active`) — again every few seconds, since a bot made over the
 * Control API or by hand tells no window. Behind another tab nothing is read; the last answer is kept. An answer
 * with the same bots keeps the same array, so the page does not render for it.
 */
export function useBots(active: boolean): BotsList {
    const [bots, setBots] = useState<BotView[] | null>(null)
    const [root, setRoot] = useState('')
    const inFlight = useRef(false)

    const load = useCallback(() => {
        if (inFlight.current) return
        inFlight.current = true
        window.api.listBots()
            .then((answer) => {
                setRoot(answer.root)
                setBots((previous) => (previous && sameBots(previous, answer.bots) ? previous : answer.bots))
            })
            .catch(() => {})
            .finally(() => { inFlight.current = false })
    }, [])

    useEffect(() => {
        if (!active) return
        load()
        const timer = setInterval(load, BOTS_REFRESH_MS)
        return () => clearInterval(timer)
    }, [active, load])

    return { bots, root, reload: load }
}
