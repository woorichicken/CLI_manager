import { useCallback, useLayoutEffect, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'

/** Until dragged the section grows with its rows up to this share of the sidebar, then scrolls inside. */
const DEFAULT_MAX_HEIGHT = '40%'
/** Dragged by its top edge (report b72e10db): up to this share of the sidebar, down to its heading and one row. */
export const DRAGGED_MAX_SHARE = 0.7
export const BOTS_HEIGHT_KEY = 'sidebar-bots-height'
const KEY_STEP = 16
const ROW_FALLBACK_PX = 36
/** The list above keeps a row's worth of room however tall the section is dragged. */
const LIST_RESERVE_PX = 48

export interface BotsHeightMetrics {
    /** The heading and one row. */
    min: number
    /** 70% of the sidebar, and no more than the room the sidebar's other fixed parts leave. */
    max: number
    /** As tall as its rows. */
    natural: number
}

export function botsMaxHeight(sidebar: number, fixedOthers: number, min: number): number {
    return Math.max(min, Math.min(Math.floor(sidebar * DRAGGED_MAX_SHARE), Math.floor(sidebar - fixedOthers)))
}

/** The height drawn for a kept one: never taller than the rows (no empty room), within today's min and max. */
export function fitBotsHeight(kept: number | null, metrics: BotsHeightMetrics | null): number | null {
    if (kept === null) return null
    if (!metrics) return kept
    return Math.round(Math.max(metrics.min, Math.min(kept, metrics.natural, metrics.max)))
}

function readKept(): number | null {
    try {
        const value = Number(window.localStorage.getItem(BOTS_HEIGHT_KEY))
        return Number.isFinite(value) && value > 0 ? value : null
    } catch {
        return null
    }
}

function keep(height: number | null): void {
    try {
        if (height === null) window.localStorage.removeItem(BOTS_HEIGHT_KEY)
        else window.localStorage.setItem(BOTS_HEIGHT_KEY, String(Math.round(height)))
    } catch {
        // a blocked storage only loses the height for the next start
    }
}

function px(value: string): number {
    return Number.parseFloat(value) || 0
}

function measure(section: HTMLElement, content: HTMLElement): BotsHeightMetrics {
    const inner = (content.firstElementChild as HTMLElement | null) ?? content
    const heading = content.querySelector<HTMLElement>('[data-sidebar-bots-heading]')
    const row = content.querySelector<HTMLElement>('[data-sidebar-lead], [data-sidebar-leads-empty], [data-sidebar-bot-row], [data-sidebar-bots-all-asleep], [data-sidebar-bots-new]')
    const border = px(getComputedStyle(section).borderTopWidth)
    const pads = px(getComputedStyle(inner).paddingTop) + px(getComputedStyle(inner).paddingBottom)
    const headingSpace = heading ? heading.getBoundingClientRect().height + px(getComputedStyle(heading).marginBottom) : 0
    const min = Math.ceil(border + pads + headingSpace + (row?.getBoundingClientRect().height ?? ROW_FALLBACK_PX))
    const natural = Math.ceil(border + inner.getBoundingClientRect().height)
    const parent = section.parentElement
    let fixedOthers = 0
    if (parent) {
        for (const child of Array.from(parent.children) as HTMLElement[]) {
            if (child === section) continue
            const style = getComputedStyle(child)
            if (style.position === 'absolute' || style.position === 'fixed' || px(style.flexGrow) > 0) continue
            fixedOthers += child.getBoundingClientRect().height
        }
    }
    return { min, max: botsMaxHeight(parent?.clientHeight ?? 0, fixedOthers + LIST_RESERVE_PX, min), natural: Math.max(min, natural) }
}

function sameMetrics(a: BotsHeightMetrics | null, b: BotsHeightMetrics): boolean {
    return a !== null && a.min === b.min && a.max === b.max && a.natural === b.natural
}

/**
 * The Bots section's height: dragged by its top edge, kept in the window, fitted to its rows and to the room the
 * sidebar has left (the Playground and the footer stay on screen).
 */
export function useBotsSectionHeight(sectionRef: RefObject<HTMLDivElement | null>, contentRef: RefObject<HTMLDivElement | null>) {
    const [kept, setKept] = useState<number | null>(readKept)
    const [metrics, setMetrics] = useState<BotsHeightMetrics | null>(null)
    const [shown, setShown] = useState<number | null>(null)
    const [dragging, setDragging] = useState(false)

    const remeasure = useCallback((): BotsHeightMetrics | null => {
        const section = sectionRef.current
        const content = contentRef.current
        if (!section || !content) return null
        const next = measure(section, content)
        setMetrics((current) => (sameMetrics(current, next) ? current : next))
        const height = Math.round(section.getBoundingClientRect().height)
        setShown((current) => (current === height ? current : height))
        return next
    }, [sectionRef, contentRef])

    useLayoutEffect(() => {
        const section = sectionRef.current
        const content = contentRef.current
        if (!section || !content) return
        remeasure()
        const observer = new ResizeObserver(() => remeasure())
        observer.observe(section)
        if (content.firstElementChild) observer.observe(content.firstElementChild)
        const parent = section.parentElement
        if (parent) {
            observer.observe(parent)
            for (const child of Array.from(parent.children)) if (child !== section) observer.observe(child)
        }
        return () => observer.disconnect()
    }, [sectionRef, contentRef, remeasure])

    const height = fitBotsHeight(kept, metrics)
    const shownHeight = (): number => sectionRef.current?.getBoundingClientRect().height ?? 0
    const resizeTo = (next: number): number => {
        const fresh = remeasure() ?? metrics
        const clamped = Math.round(fresh ? Math.max(fresh.min, Math.min(fresh.max, next)) : next)
        setKept(clamped)
        return clamped
    }

    const startDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
        if (event.button !== 0) return
        event.preventDefault()
        const handle = event.currentTarget
        const startY = event.clientY
        const startHeight = shownHeight()
        handle.setPointerCapture(event.pointerId)
        setDragging(true)
        let last: number | null = null
        const move = (moved: PointerEvent): void => { last = resizeTo(startHeight + startY - moved.clientY) }
        const end = (): void => {
            handle.removeEventListener('pointermove', move)
            handle.removeEventListener('pointerup', end)
            handle.removeEventListener('pointercancel', end)
            setDragging(false)
            if (last !== null) keep(last)
        }
        handle.addEventListener('pointermove', move)
        handle.addEventListener('pointerup', end)
        handle.addEventListener('pointercancel', end)
    }
    const reset = (): void => {
        setKept(null)
        keep(null)
    }
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        const step = event.key === 'ArrowUp' ? KEY_STEP : event.key === 'ArrowDown' ? -KEY_STEP : 0
        const fresh = remeasure() ?? metrics
        let next: number | null = null
        if (event.key === 'Home') next = fresh?.max ?? null
        else if (event.key === 'End') next = fresh?.min ?? null
        else if (step) next = shownHeight() + step
        if (next === null) return
        event.preventDefault()
        event.stopPropagation()
        keep(resizeTo(next))
    }

    const style: CSSProperties = height === null
        ? { maxHeight: DEFAULT_MAX_HEIGHT, flexShrink: 0 }
        : { height, maxHeight: `${DRAGGED_MAX_SHARE * 100}%`, minHeight: metrics?.min, flexShrink: 1 }
    const handleProps = {
        role: 'separator' as const,
        'aria-orientation': 'horizontal' as const,
        'aria-valuemin': metrics?.min,
        'aria-valuemax': metrics?.max,
        'aria-valuenow': shown ?? undefined,
        onPointerDown: startDrag,
        onDoubleClick: reset,
        onKeyDown
    }
    return { resized: kept !== null, dragging, style, handleProps }
}
