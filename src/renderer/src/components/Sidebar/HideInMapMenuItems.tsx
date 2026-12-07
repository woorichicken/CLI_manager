import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, EyeOff, FolderX, GitFork, SquareDashed } from 'lucide-react'
import { MENU_Z_INDEX } from '../../constants/styles'
import { SUBMENU_ATTRIBUTE } from './SessionLabelMenuItems'
import type { MapHideUnit } from '../Map/mapHidden'

const ROW = 'w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2'

export interface HideInMapOptions {
    projectName: string
    below: number
    onHide: (unit: MapHideUnit) => void
}

interface HideInMapMenuItemsProps extends HideInMapOptions {
    sessionId: string
    onClose: () => void
}

export function HideInMapMenuItems({ sessionId, projectName, below, onHide, onClose }: HideInMapMenuItemsProps) {
    const rowRef = useRef<HTMLButtonElement>(null)
    const subRef = useRef<HTMLDivElement>(null)
    const [subOpen, setSubOpen] = useState(false)
    const [subPos, setSubPos] = useState<{ left: number; top: number } | null>(null)

    useLayoutEffect(() => {
        if (!subOpen || !rowRef.current) return
        const row = rowRef.current.getBoundingClientRect()
        const menu = rowRef.current.closest('[data-sidebar-menu]')?.getBoundingClientRect() ?? row
        const width = subRef.current?.offsetWidth ?? 200
        const height = subRef.current?.offsetHeight ?? 100
        const margin = 8
        const right = menu.right + 2
        const left = right + width + margin > window.innerWidth ? Math.max(margin, menu.left - width - 2) : right
        const top = Math.max(margin, Math.min(row.top - 4, window.innerHeight - height - margin))
        setSubPos({ left, top })
    }, [subOpen])

    useLayoutEffect(() => {
        const menu = rowRef.current?.closest('[data-sidebar-menu]')
        if (!subOpen || !menu) return
        const onOver = (e: Event): void => {
            if (!rowRef.current?.contains(e.target as Node)) setSubOpen(false)
        }
        menu.addEventListener('mouseover', onOver)
        return () => menu.removeEventListener('mouseover', onOver)
    }, [subOpen])

    const items = (): HTMLButtonElement[] => Array.from(subRef.current?.querySelectorAll<HTMLButtonElement>('[data-hide-in-map]:not(:disabled)') ?? [])
    const [focusFirst, setFocusFirst] = useState(false)
    useLayoutEffect(() => {
        if (!subOpen || !focusFirst || !subPos) return
        setFocusFirst(false)
        items()[0]?.focus()
    }, [subOpen, focusFirst, subPos])
    const openByKey = (): void => {
        setSubOpen(true)
        setFocusFirst(true)
    }
    const closeByKey = (): void => {
        setSubOpen(false)
        rowRef.current?.focus()
    }

    const choose = (unit: MapHideUnit): void => {
        onHide(unit)
        onClose()
    }

    return (
        <>
            <button
                ref={rowRef}
                data-testid="session-menu-hide-in-map"
                aria-haspopup="menu"
                aria-expanded={subOpen}
                className={`${ROW} ${subOpen ? 'bg-white/10 text-white' : ''}`}
                onMouseEnter={() => setSubOpen(true)}
                onClick={event => (event.detail === 0 ? openByKey() : setSubOpen(true))}
                onKeyDown={event => {
                    if (event.key !== 'ArrowRight') return
                    event.preventDefault()
                    openByKey()
                }}
                title="Leave it out of the Map for now — the sidebar, the Board and notifications still show it"
            >
                <EyeOff size={12} className="text-gray-400 shrink-0" />
                <span className="flex-1 truncate">Hide in Map</span>
                <ChevronRight size={10} className="text-gray-500 shrink-0" />
            </button>
            {subOpen && createPortal(
                <div
                    ref={subRef}
                    role="menu"
                    {...{ [SUBMENU_ATTRIBUTE]: sessionId }}
                    data-testid="session-menu-hide-in-map-submenu"
                    className="fixed bg-[#1e1e20] border border-white/10 rounded shadow-xl py-0.5 w-56"
                    style={{ zIndex: MENU_Z_INDEX + 1, left: subPos?.left ?? -9999, top: subPos?.top ?? -9999 }}
                    onClick={e => e.stopPropagation()}
                    onKeyDown={event => {
                        if (event.key === 'ArrowLeft') {
                            event.preventDefault()
                            closeByKey()
                            return
                        }
                        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
                        event.preventDefault()
                        const list = items()
                        const at = list.indexOf(document.activeElement as HTMLButtonElement)
                        const step = event.key === 'ArrowDown' ? 1 : -1
                        list[(at + step + list.length) % list.length]?.focus()
                    }}
                >
                    <button role="menuitem" className={ROW} onClick={() => choose('session')} data-hide-in-map="session" title="Only this session — what sits under it moves up to the nearest shown session above">
                        <SquareDashed size={12} className="text-gray-400 shrink-0" />
                        <span className="flex-1 truncate">This session</span>
                    </button>
                    <button
                        role="menuitem"
                        className={`${ROW} disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-gray-300`}
                        disabled={below === 0}
                        onClick={() => choose('branch')}
                        data-hide-in-map="branch"
                        title={below === 0 ? 'Nothing sits under it in the tree' : 'This session and everything under it in the tree'}
                    >
                        <GitFork size={12} className="text-gray-400 shrink-0" />
                        <span className="flex-1 truncate">This branch</span>
                        {below > 0 && <span className="text-[10px] text-gray-500">+{below}</span>}
                    </button>
                    <button role="menuitem" className={ROW} onClick={() => choose('project')} data-hide-in-map="project" title={`Every session of ${projectName}, its worktrees too`}>
                        <FolderX size={12} className="text-gray-400 shrink-0" />
                        <span className="flex-1 truncate">Project {projectName}</span>
                    </button>
                </div>,
                document.body
            )}
        </>
    )
}
