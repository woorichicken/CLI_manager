import React, { useEffect, useRef } from 'react'

interface NarrowListDrawerProps {
    open: boolean
    label: string
    /** Which data attribute to attach (`data-loop-list-drawer` or `data-autocron-list-drawer`). */
    kind: 'loop' | 'autocron'
    /** Called when Esc or the backdrop closes the drawer; `restoreFocus` tells the parent to focus the toggle button. */
    onClose: (restoreFocus: boolean) => void
    children: React.ReactNode
}

const FOCUSABLE = '[data-loop-project], [data-testid="autocron-item"], button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusableIn(container: HTMLElement): HTMLElement[] {
    return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => {
        if (el.getAttribute('aria-hidden') === 'true') return false
        const style = window.getComputedStyle(el)
        return style.display !== 'none' && style.visibility !== 'hidden'
    })
}

/**
 * Overlay list drawer for the narrow Loop tab (fb-1205b bae0d852, PR #301 review nit 1).
 *
 * - Marked `role="dialog" aria-modal="true"` so `usePageTabEscape` yields the first Esc to this drawer
 *   instead of leaving the Loop tab; the next Esc (once closed) leaves the tab.
 * - Moves focus to the first list row on open and traps Tab/Shift+Tab inside the drawer so keys never
 *   reach the covered loop terminal or detail view behind it.
 */
export function NarrowListDrawer({ open, label, kind, onClose, children }: NarrowListDrawerProps): React.ReactElement | null {
    const panelRef = useRef<HTMLDivElement>(null)
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    useEffect(() => {
        if (!open) return
        const panel = panelRef.current
        if (!panel) return

        // Move focus to the first list item (or first control, or the panel itself when empty) on open.
        const first =
            panel.querySelector<HTMLElement>('[data-loop-project], [data-testid="autocron-item"]') ??
            focusableIn(panel)[0] ??
            panel
        first.focus()

        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.isComposing) return
            if (event.key === 'Escape') {
                if (event.defaultPrevented) return
                event.preventDefault()
                event.stopPropagation()
                onCloseRef.current(true)
                return
            }
            if (event.key !== 'Tab') return
            const items = focusableIn(panel)
            if (items.length === 0) {
                event.preventDefault()
                panel.focus()
                return
            }
            const firstItem = items[0]
            const lastItem = items[items.length - 1]
            const current = document.activeElement as HTMLElement | null
            if (!current || !panel.contains(current)) {
                event.preventDefault()
                ;(event.shiftKey ? lastItem : firstItem).focus()
                return
            }
            if (event.shiftKey && (current === firstItem || current === panel)) {
                event.preventDefault()
                lastItem.focus()
            } else if (!event.shiftKey && current === lastItem) {
                event.preventDefault()
                firstItem.focus()
            }
        }

        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [open])

    if (!open) return null

    const dataProps = kind === 'loop' ? { 'data-loop-list-drawer': '' } : { 'data-autocron-list-drawer': '' }

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label={label}
            className="absolute inset-0 z-20 flex"
            {...dataProps}
        >
            <div
                ref={panelRef}
                tabIndex={-1}
                className="flex flex-col border-r border-white/10 bg-[#121216] shrink-0 overflow-hidden shadow-2xl w-[260px] max-w-[85%] outline-none"
            >
                {children}
            </div>
            <div
                aria-hidden="true"
                className="flex-1 bg-black/40 cursor-default"
                onClick={() => onClose(true)}
            />
        </div>
    )
}
