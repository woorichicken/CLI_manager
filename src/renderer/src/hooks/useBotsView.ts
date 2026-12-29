import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { botsView, type BotsView } from '../utils/sidebarLeads'

const SECOND_PRESS_MS = 500
const PRESS_RADIUS = 12

export function useBotsView(key: 'sidebar-bots-view' | 'phone-bots-view') {
    const [view, setView] = useState<BotsView>(() => {
        try {
            return botsView(localStorage.getItem(key))
        } catch {
            return 'bots'
        }
    })
    const stopGuard = useRef<(() => void) | null>(null)
    useEffect(() => () => stopGuard.current?.(), [])
    const select = useCallback((next: BotsView, event?: ReactMouseEvent) => {
        stopGuard.current?.()
        if (event?.detail) {
            const { clientX, clientY } = event
            const guard = (press: MouseEvent): void => {
                if (!press.detail || Math.hypot(press.clientX - clientX, press.clientY - clientY) > PRESS_RADIUS) return
                press.preventDefault()
                press.stopPropagation()
            }
            const stop = (): void => {
                window.removeEventListener('click', guard, true)
                window.clearTimeout(timer)
                stopGuard.current = null
            }
            const timer = window.setTimeout(stop, SECOND_PRESS_MS)
            stopGuard.current = stop
            window.addEventListener('click', guard, true)
        }
        setView(next)
        try {
            localStorage.setItem(key, next)
        } catch {
            return
        }
    }, [key])
    return { view, select }
}
