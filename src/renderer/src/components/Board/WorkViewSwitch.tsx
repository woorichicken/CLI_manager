import React, { useLayoutEffect, useRef, useState } from 'react'
import { LayoutDashboard, List, ListTree } from 'lucide-react'
import clsx from 'clsx'
import { workView, type WorkView } from '../../utils/workViews'
import { Button } from '../ui'

const KEY = 'work-view'
const choices = [
    ['list', List, 'List'],
    ['tree', ListTree, 'Tree'],
    ['teams', LayoutDashboard, 'Teams']
] as const

export function WorkViewSwitch({ view, onView }: { view: WorkView; onView: (view: WorkView) => void }) {
    return (
        <div className="flex rounded-lg bg-white/[0.06] p-0.5" role="group" aria-label="Work view">
            {choices.map(([id, Icon, label]) => (
                <Button key={id} iconOnly aria-label={label} title={label} aria-pressed={view === id} data-work-view={id}
                    className={clsx('!h-6 !w-[30px] !border-transparent', view === id ? 'bg-white/15 !text-white' : '!text-ds-ink-2')}
                    onMouseDown={event => {
                        if (document.activeElement?.closest('[data-board-scroll]')) event.preventDefault()
                    }}
                    onClick={() => onView(id)}><Icon /></Button>
            ))}
        </div>
    )
}

function rememberFocus(container: HTMLElement | null) {
    const active = document.activeElement
    if (!active || !container?.contains(active)) return
    const key = active.closest<HTMLElement>('[data-work-turn-key]')?.dataset.workTurnKey
    const id = active.closest<HTMLElement>('[data-board-card]')?.dataset.boardCard
    const input = active instanceof HTMLTextAreaElement
    const selector = input ? 'textarea' : active.matches('[data-work-turn-reply]') ? '[data-work-turn-reply]' : '[data-work-turn-open]'
    const position = input ? [active.selectionStart, active.selectionEnd] : null
    return () => {
        const next = (key && container.querySelector<HTMLElement>(`[data-work-turn-key="${CSS.escape(key)}"] ${selector}`))
            || (id && container.querySelector<HTMLElement>(`[data-board-card="${CSS.escape(id)}"]`))
        if (!next) return
        next.focus({ preventScroll: true })
        if (position && next instanceof HTMLTextAreaElement) next.setSelectionRange(position[0], position[1])
    }
}

export function moveWorkFocus(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const target = event.target as HTMLElement
    if (!target.matches('[data-board-card]')) return
    const horizontal = target.closest('[data-work-team]') && ['ArrowLeft', 'ArrowRight'].includes(event.key)
    if (!horizontal && !['ArrowUp', 'ArrowDown'].includes(event.key)) return
    const cards = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-board-card]'))
    const next = cards[cards.indexOf(target) + (['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 1)]
    if (next) {
        event.preventDefault()
        next.focus()
    }
}

export function useWorkView(opened: string | null, running: boolean) {
    const [view, setView] = useState<WorkView>(() => {
        try { return workView(localStorage.getItem(KEY)) } catch { return 'tree' }
    })
    const scroll = useRef<HTMLDivElement>(null)
    const positions = useRef(new Map<string, number>())
    const focus = useRef<ReturnType<typeof rememberFocus>>(undefined)
    const key = opened ? 'team:' + opened : view
    useLayoutEffect(() => {
        const el = scroll.current
        if (!el) return
        const top = positions.current.get(key) ?? 0
        focus.current?.()
        focus.current = undefined
        el.scrollTop = top
        const observer = new ResizeObserver(() => {
            el.scrollTop = top
            if (el.scrollTop >= top) observer.disconnect()
        })
        if (el.scrollTop < top && el.firstElementChild) observer.observe(el.firstElementChild)
        const stop = () => observer.disconnect()
        const remember = () => positions.current.set(key, el.scrollTop)
        el.addEventListener('scroll', remember)
        el.addEventListener('wheel', stop)
        el.addEventListener('pointerdown', stop)
        el.addEventListener('keydown', stop)
        return () => {
            stop()
            el.removeEventListener('scroll', remember)
            el.removeEventListener('wheel', stop)
            el.removeEventListener('pointerdown', stop)
            el.removeEventListener('keydown', stop)
        }
    }, [key, running])
    const onView = (next: WorkView) => {
        try { localStorage.setItem(KEY, next) } catch {}
        if (next === view) return
        if (scroll.current) positions.current.set(key, scroll.current.scrollTop)
        focus.current = rememberFocus(scroll.current)
        setView(next)
    }
    return { view, onView, scroll }
}
