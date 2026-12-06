import { useCallback, useEffect, useRef, useState } from 'react'
import { PLUGIN_FEEDBACK_MESSAGE, PLUGIN_FEEDBACK_SELECTOR_MAX, PLUGIN_FEEDBACK_TARGET_TEXT_MAX, type PluginFeedbackItem } from '../../../../shared/plugins'

export interface SpotRect {
    x: number
    y: number
    width: number
    height: number
}

export interface PickedSpot {
    selector: string
    text: string
    rect: SpotRect
}

export type FeedbackMode = 'idle' | 'picking' | 'capturing' | 'sheet'

/** How long a «Show spot» box stays, and how long the window waits for its picture of the spot. */
const SPOT_FLASH_MS = 2_500
const CAPTURE_WAIT_MS = 1_500
const BEFORE_CAPTURE_MS = 60

const rectFrom = (value: unknown): SpotRect | null => {
    if (!value || typeof value !== 'object') return null
    const r = value as Record<string, unknown>
    const [x, y, width, height] = [r.x, r.y, r.width, r.height]
    if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n))) return null
    return { x: x as number, y: y as number, width: Math.max(0, width as number), height: Math.max(0, height as number) }
}

const textFrom = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '')

/**
 * Panel feedback in the window (decision 0016, amended 2026-12-06). The frame is an opaque origin: it finds the spot
 * and says where; the boxes, the one-line sheet and the list are drawn here, and only Save keeps anything (in main).
 */
export function usePluginFeedback(pluginId: string, active: boolean, resetKey: number) {
    const frameRef = useRef<HTMLIFrameElement | null>(null)
    const hostRef = useRef<HTMLDivElement | null>(null)
    const [enabled, setEnabled] = useState(false)
    const [name, setName] = useState(pluginId)
    const [items, setItems] = useState<PluginFeedbackItem[]>([])
    const [mode, setMode] = useState<FeedbackMode>('idle')
    const [hover, setHover] = useState<SpotRect | null>(null)
    const [spot, setSpot] = useState<PickedSpot | null>(null)
    const [capture, setCapture] = useState<string | null>(null)
    const [flash, setFlash] = useState<SpotRect | null>(null)
    const [listOpen, setListOpen] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const modeRef = useRef(mode)
    modeRef.current = mode

    const refresh = useCallback(async () => {
        const list = await window.api.listPluginFeedback(pluginId).catch(() => null)
        setEnabled(list?.enabled ?? false)
        if (list?.name) setName(list.name)
        setItems(list?.items ?? [])
    }, [pluginId])

    useEffect(() => {
        void refresh()
        // an agent's working · done reaches the list without a click: main tells every window plugins changed
        return window.api.onPluginsChanged(() => void refresh())
    }, [refresh])

    const post = useCallback((message: Record<string, unknown>) => {
        frameRef.current?.contentWindow?.postMessage({ type: PLUGIN_FEEDBACK_MESSAGE, ...message }, '*')
    }, [])

    const reset = useCallback(() => {
        if (modeRef.current === 'picking') post({ action: 'stop' })
        setMode('idle')
        setHover(null)
        setSpot(null)
        setCapture(null)
        setError(null)
    }, [post])

    // Reload, Restart or a tab sent behind: whatever was being picked is gone
    useEffect(() => {
        reset()
        setFlash(null)
    }, [resetKey, reset])
    useEffect(() => {
        if (!active) {
            reset()
            setListOpen(false)
        }
    }, [active, reset])

    const startPick = useCallback(() => {
        setListOpen(false)
        setSpot(null)
        setCapture(null)
        setFlash(null)
        setError(null)
        setMode('picking')
        post({ action: 'pick' })
    }, [post])

    /** The header button: nothing kept yet → pick at once; otherwise the list. While picking it cancels. */
    const pressButton = useCallback(() => {
        if (modeRef.current !== 'idle') {
            reset()
            return
        }
        if (items.length === 0 && !listOpen) startPick()
        else setListOpen((open) => !open)
    }, [items.length, listOpen, reset, startPick])

    const takePicture = useCallback(async (rect: SpotRect): Promise<string | null> => {
        const host = hostRef.current?.getBoundingClientRect()
        if (!host) return null
        const left = Math.max(host.left, host.left + rect.x)
        const top = Math.max(host.top, host.top + rect.y)
        const right = Math.min(host.right, host.left + rect.x + rect.width)
        const bottom = Math.min(host.bottom, host.top + rect.y + rect.height)
        if (right - left < 1 || bottom - top < 1) return null
        const taken = window.api.capturePluginFeedback({ x: left, y: top, width: right - left, height: bottom - top }).catch(() => null)
        const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), CAPTURE_WAIT_MS))
        return Promise.race([taken, late])
    }, [])

    const onFeedback = useCallback(
        (data: Record<string, unknown>) => {
            if (data.action === 'open') {
                if (enabled && modeRef.current === 'idle') startPick()
                return
            }
            if (data.action === 'spot') {
                const rect = rectFrom(data.rect)
                setFlash(rect)
                if (rect) setTimeout(() => setFlash((now) => (now === rect ? null : now)), SPOT_FLASH_MS)
                return
            }
            if (modeRef.current !== 'picking') return
            if (data.action === 'hover') setHover(rectFrom(data.rect))
            else if (data.action === 'cancel') reset()
            else if (data.action === 'picked') {
                const rect = rectFrom(data.rect)
                if (!rect) return
                const picked = { selector: textFrom(data.selector, PLUGIN_FEEDBACK_SELECTOR_MAX), text: textFrom(data.text, PLUGIN_FEEDBACK_TARGET_TEXT_MAX), rect }
                setHover(null)
                setMode('capturing')
                // the picture is taken before the window draws its own box and sheet over the spot
                setTimeout(() => {
                    void takePicture(rect).then((picture) => {
                        if (modeRef.current !== 'capturing') return
                        setCapture(picture)
                        setSpot(picked)
                        setMode('sheet')
                    })
                }, BEFORE_CAPTURE_MS)
            }
        },
        [enabled, reset, startPick, takePicture]
    )

    // Esc while picking with the keyboard in the window (inside the frame the bridge takes it)
    useEffect(() => {
        if (mode !== 'picking') return
        const onKey = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            reset()
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
    }, [mode, reset])

    const save = useCallback(
        async (text: string): Promise<boolean> => {
            if (!spot) return false
            const result = await window.api.savePluginFeedback(pluginId, { text, target: { selector: spot.selector, text: spot.text }, capture })
            if (result.status !== 'ok') {
                setError(result.message)
                return false
            }
            reset()
            await refresh()
            return true
        },
        [capture, pluginId, refresh, reset, spot]
    )

    const showSpot = useCallback(
        (item: PluginFeedbackItem) => {
            setFlash(null)
            post({ action: 'show', selector: item.target.selector })
        },
        [post]
    )

    const openCount = items.filter((item) => item.status !== 'done').length

    return {
        frameRef,
        hostRef,
        name,
        enabled,
        items,
        openCount,
        mode,
        hover,
        spot,
        flash,
        listOpen,
        error,
        setListOpen,
        pressButton,
        startPick,
        cancel: reset,
        save,
        showSpot,
        onFeedback,
        refresh
    }
}

export type PluginFeedbackController = ReturnType<typeof usePluginFeedback>
