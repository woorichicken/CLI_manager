import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MENU_Z_INDEX } from '../../constants/styles'

/** The items ↑/↓ and the first focus land on: a greyed-out one is passed over. */
const ENABLED_ITEM = '[data-board-menu-item]:not(:disabled)'

export interface BoardMenuItem {
    key: string
    label: string
    checked: boolean
    /** faint words at the right (`or question`, `↳ 1/3`) */
    hint?: string
    /** greyed out and skipped by ↑/↓ (Agent ▾'s agents with no session) */
    disabled?: boolean
}

export interface BoardMenuSection {
    title?: string
    items: BoardMenuItem[]
}

interface BoardMenuButtonProps {
    /** data-board-menu on the button and the list */
    id: string
    /** the chip's content */
    label: React.ReactNode
    ariaLabel: string
    title?: string
    sections: BoardMenuSection[]
    /** radio: one choice, the menu closes on it; check: toggles, the menu stays */
    kind: 'radio' | 'check'
    onToggle: (key: string) => void
    /** a line under the items (the eye menu's 「Saved for this board · Reset」) */
    footer?: (close: () => void) => React.ReactNode
    /** highlighted chip (a filter is on) */
    active?: boolean
    /** an icon-only chip */
    iconOnly?: boolean
    /** the list's right edge on the button's (the eye menu, mock r5); else the left edges meet */
    alignRight?: boolean
    width?: number
}

/**
 * A chip with a dropdown, for the Board's top row: Group ▾ (radio), Agent ▾ / Role ▾ (filters) and the eye menu
 * (what cards show). Esc and a press outside close it; ↑/↓ move between the items.
 */
export function BoardMenuButton({ id, label, ariaLabel, title, sections, kind, onToggle, footer, active, iconOnly, alignRight, width = 220 }: BoardMenuButtonProps): React.ReactElement {
    const [open, setOpen] = useState(false)
    const buttonRef = useRef<HTMLButtonElement>(null)
    const close = (refocus: boolean): void => {
        setOpen(false)
        if (refocus) buttonRef.current?.focus()
    }
    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                data-board-menu={id}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={ariaLabel}
                title={title ?? ariaLabel}
                onClick={() => setOpen(prev => !prev)}
                className={`shrink-0 inline-flex items-center gap-1 rounded-md border text-[11.5px] transition-colors ${iconOnly ? 'px-1.5 py-[3px]' : 'px-2 py-[3px]'} ${
                    open || active ? 'border-blue-500 text-gray-100 bg-blue-500/10' : 'border-white/10 text-gray-400 hover:bg-white/5'
                }`}
            >
                {label}
            </button>
            {open && buttonRef.current && (
                <BoardMenuList
                    id={id}
                    anchor={buttonRef.current}
                    sections={sections}
                    kind={kind}
                    alignRight={alignRight}
                    width={width}
                    onToggle={key => {
                        onToggle(key)
                        if (kind === 'radio') close(true)
                    }}
                    footer={footer ? footer(() => close(true)) : null}
                    onClose={close}
                />
            )}
        </>
    )
}

function BoardMenuList({ id, anchor, sections, kind, alignRight, width, onToggle, footer, onClose }: {
    id: string
    anchor: HTMLElement
    sections: BoardMenuSection[]
    kind: 'radio' | 'check'
    alignRight?: boolean
    width: number
    onToggle: (key: string) => void
    footer: React.ReactNode
    onClose: (refocus: boolean) => void
}): React.ReactElement {
    const menuRef = useRef<HTMLDivElement>(null)
    const closeRef = useRef(onClose)
    closeRef.current = onClose
    useEffect(() => {
        const onPointerDown = (e: PointerEvent): void => {
            const target = e.target as Node
            if (menuRef.current?.contains(target) || anchor.contains(target)) return
            closeRef.current(false)
        }
        const onKeyDown = (e: KeyboardEvent): void => {
            if (e.key !== 'Escape') return
            e.preventDefault()
            e.stopPropagation()
            closeRef.current(true)
        }
        window.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('keydown', onKeyDown, true)
        return () => {
            window.removeEventListener('pointerdown', onPointerDown, true)
            window.removeEventListener('keydown', onKeyDown, true)
        }
    }, [anchor])
    useLayoutEffect(() => {
        const menu = menuRef.current
        if (!menu) return
        const box = anchor.getBoundingClientRect()
        const margin = 8
        const left = alignRight ? box.right - menu.offsetWidth : box.left
        menu.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - menu.offsetWidth - margin))}px`
        menu.style.top = `${Math.min(box.bottom + 6, window.innerHeight - menu.offsetHeight - margin)}px`
        menu.querySelector<HTMLElement>(ENABLED_ITEM)?.focus()
    }, [anchor, alignRight])
    // Unticking an agent with no sessions disables the button that has focus, and the browser drops focus to the
    // body — the arrow keys would then do nothing. Put it back on the first item that can still be chosen. Only when
    // an item's disabled state changes: on every render (the status poller's) a click on the menu's padding would
    // pull the focus back to the top (#260 review 2, N2).
    const disabledKey = sections.flatMap(section => section.items.map(item => (item.disabled ? '1' : '0'))).join('')
    useEffect(() => {
        const menu = menuRef.current
        if (!menu) return
        const active = document.activeElement
        const lost = active === document.body || (active instanceof HTMLButtonElement && active.disabled && menu.contains(active))
        if (lost) menu.querySelector<HTMLElement>(ENABLED_ITEM)?.focus()
    }, [disabledKey])

    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
        const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
        if (!step) return
        e.preventDefault()
        const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>(ENABLED_ITEM) ?? [])
        if (items.length === 0) return
        const at = items.indexOf(document.activeElement as HTMLElement)
        items[(at + step + items.length) % items.length].focus()
    }

    return createPortal(
        <div
            ref={menuRef}
            role="menu"
            data-board-menu-list={id}
            className="fixed bg-[#1b1b22] border border-[#34343e] rounded-[9px] shadow-[0_12px_30px_rgba(0,0,0,0.55)] p-1.5 text-xs text-gray-100"
            style={{ zIndex: MENU_Z_INDEX, width }}
            onKeyDown={onKeyDown}
        >
            {sections.map((section, index) => (
                <div key={section.title ?? index} className={index > 0 ? 'border-t border-white/10 mt-1 pt-1' : ''}>
                    {section.title && <div className="px-2 pt-1.5 pb-1 text-[10.5px] tracking-wider text-gray-500 uppercase">{section.title}</div>}
                    {section.items.map(item => (
                        <button
                            key={item.key}
                            type="button"
                            role={kind === 'radio' ? 'menuitemradio' : 'menuitemcheckbox'}
                            aria-checked={item.checked}
                            data-board-menu-item={item.key}
                            disabled={item.disabled}
                            aria-disabled={item.disabled || undefined}
                            onClick={() => onToggle(item.key)}
                            className={`w-full flex items-center gap-2 px-2 py-[5px] rounded-[5px] text-left outline-none ${
                                item.disabled ? 'opacity-40 cursor-default' : 'hover:bg-white/10 focus:bg-white/10'
                            } ${item.checked ? 'text-gray-100' : 'text-gray-400'}`}
                        >
                            <span className={`w-3.5 h-3.5 rounded inline-flex items-center justify-center text-[10px] shrink-0 border ${
                                item.checked ? 'bg-blue-500 border-blue-500 text-white' : 'border-[#4a4a54]'
                            } ${kind === 'radio' ? 'rounded-full' : ''}`}
                            >
                                {item.checked ? '✓' : ''}
                            </span>
                            <span className="flex-1 truncate">{item.label}</span>
                            {item.hint && <span className="text-[11px] text-gray-500 shrink-0">{item.hint}</span>}
                        </button>
                    ))}
                </div>
            ))}
            {footer}
        </div>,
        document.body
    )
}
