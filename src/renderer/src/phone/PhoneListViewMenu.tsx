import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'

/** List or Tree — the phone's two ways to draw the Mac's All sessions (the Mac also has Folders; the phone does not). */
export type ListLayout = 'list' | 'tree'

/**
 * List or Tree (7c4165af) — this phone's own choice, as the Mac keeps its own (`sidebar-all-sessions-layout`).
 * Storage can throw (a private window): then it is List each time.
 */
const LAYOUT_KEY = 'phone-session-layout'
export function readLayout(): ListLayout {
    try {
        return localStorage.getItem(LAYOUT_KEY) === 'tree' ? 'tree' : 'list'
    } catch {
        return 'list'
    }
}
export function keepLayout(layout: ListLayout): void {
    try {
        localStorage.setItem(LAYOUT_KEY, layout)
    } catch {
        // not kept: the next visit starts at List
    }
}
const LABELS: Record<ListLayout, string> = { list: 'List', tree: 'Tree' }
const HINTS: Record<ListLayout, string> = {
    list: 'Every session, by session folder',
    tree: 'Each session under the session that opened it'
}

/** Room kept between the portaled menu and the viewport edges. */
const MENU_MARGIN_PX = 8
/** Vertical offset from the chip wrapper's top to the menu's top (matches the old inline `top: 28px`). */
const MENU_TOP_OFFSET_PX = 28

/**
 * `View ▾` at the head of the phone's session list (phone-gap-1202): one chip naming the view and a small menu with a
 * ✓ on it, as the Mac sidebar's View ▾ (SidebarViewMenu, T192) — it replaced the List · Tree buttons. Tree is offered
 * only while the Mac shows its Tree (`treeOffered`); the phone's saved choice is the caller's and is not cleared here.
 * Portaled to `document.body` so the 86vw drawer's `.phone-list` scroll box does not clip its right side on narrow
 * phones (fb-1206 dcaf18b6). A tap anywhere else closes the menu, as the row ⋯ menu does (SessionRowMenu).
 */
export function PhoneListViewMenu({ view, treeOffered, onChoose }: { view: ListLayout; treeOffered: boolean; onChoose: (view: ListLayout) => void }) {
    const [open, setOpen] = useState(false)
    const box = useRef<HTMLSpanElement>(null)
    const menuRef = useRef<HTMLDivElement>(null)
    useEffect(() => {
        if (!open) return
        const away = (event: Event): void => {
            const target = event.target as Node
            if (box.current?.contains(target) || menuRef.current?.contains(target)) return
            setOpen(false)
        }
        const key = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', away, true)
        document.addEventListener('keydown', key)
        return () => {
            document.removeEventListener('pointerdown', away, true)
            document.removeEventListener('keydown', key)
        }
    }, [open])
    useLayoutEffect(() => {
        if (!open) return
        const place = (): void => {
            const anchor = box.current
            const menu = menuRef.current
            if (!anchor || !menu) return
            const rect = anchor.getBoundingClientRect()
            const width = menu.offsetWidth
            const height = menu.offsetHeight
            const left = Math.max(MENU_MARGIN_PX, Math.min(rect.left, window.innerWidth - width - MENU_MARGIN_PX))
            const below = rect.top + MENU_TOP_OFFSET_PX
            const top = below + height + MENU_MARGIN_PX <= window.innerHeight
                ? below
                : Math.max(MENU_MARGIN_PX, rect.top - height - 4)
            menu.style.left = `${left}px`
            menu.style.top = `${top}px`
        }
        place()
        const list = box.current?.closest('.phone-list')
        const closeOnScroll = (): void => setOpen(false)
        list?.addEventListener('scroll', closeOnScroll, { passive: true })
        window.addEventListener('resize', place)
        return () => {
            list?.removeEventListener('scroll', closeOnScroll)
            window.removeEventListener('resize', place)
        }
    }, [open, treeOffered])
    const views: ListLayout[] = treeOffered ? ['list', 'tree'] : ['list']

    return (
        <span className="phone-list-view" ref={box}>
            <button
                type="button"
                className="phone-list-view-chip"
                data-testid="phone-list-view"
                data-view={view}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={`View: ${LABELS[view]}`}
                onClick={() => setOpen((was) => !was)}
            >
                <span>{LABELS[view]}</span>
                <ChevronDown size={12} aria-hidden="true" />
            </button>
            {open && createPortal(
                <div ref={menuRef} className="phone-list-view-menu" role="menu" aria-label="View" data-testid="phone-list-view-menu">
                    <div className="phone-list-view-label">View</div>
                    {views.map((option) => (
                        <button
                            key={option}
                            type="button"
                            role="menuitemradio"
                            aria-checked={view === option}
                            data-view-option={option}
                            onClick={() => {
                                setOpen(false)
                                // the view shown is not always the one saved: with the Mac's Tree off a saved Tree shows as
                                // List, and tapping List then must not overwrite it (independent review) — only a real switch is kept
                                if (option !== view) onChoose(option)
                            }}
                        >
                            <span className="phone-list-view-option">
                                <span>{LABELS[option]}</span>
                                <span className="phone-list-view-hint">{HINTS[option]}</span>
                            </span>
                            {view === option && <span aria-hidden="true">✓</span>}
                        </button>
                    ))}
                </div>,
                document.body
            )}
        </span>
    )
}
