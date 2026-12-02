import { useEffect, useRef, useState } from 'react'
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

/**
 * `View ▾` at the head of the phone's session list (phone-gap-1202): one chip naming the view and a small menu with a
 * ✓ on it, as the Mac sidebar's View ▾ (SidebarViewMenu, T192) — it replaced the List · Tree buttons. Not that component:
 * it brings the desktop's portal, tab pages (Board · Map) and styles, none of which the phone has. Tree is offered only
 * while the Mac shows its Tree (`treeOffered`); the phone's saved choice is the caller's and is not cleared here.
 * A tap anywhere else closes the menu, as the row ⋯ menu does (SessionRowMenu).
 */
export function PhoneListViewMenu({ view, treeOffered, onChoose }: { view: ListLayout; treeOffered: boolean; onChoose: (view: ListLayout) => void }) {
    const [open, setOpen] = useState(false)
    const box = useRef<HTMLSpanElement>(null)
    useEffect(() => {
        if (!open) return
        const away = (event: Event): void => {
            if (box.current && !box.current.contains(event.target as Node)) setOpen(false)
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
            {open && (
                <div className="phone-list-view-menu" role="menu" aria-label="View" data-testid="phone-list-view-menu">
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
                </div>
            )}
        </span>
    )
}
