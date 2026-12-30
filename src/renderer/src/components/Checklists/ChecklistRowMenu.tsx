import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Hash, Info, Trash2, Type } from 'lucide-react'
import { ownerMacName } from '../../../../shared/sharedCrons'
import { MENU_Z_INDEX } from '../../constants/styles'
import type { HeaderChecklist } from '../../hooks/useChecklists'
import { checklistDetails } from '../../utils/checklistForAgent'
import { whyReadOnly } from '../../utils/checklistOps'
import { useCloseOnOutside } from '../Sidebar/ContextMenus'

const ROW = 'ds-focus !outline-offset-[-2px] w-full text-left px-2.5 py-1.5 text-ds-control text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2'
const EDGE_PX = 8

export interface ChecklistMenuAt {
    key: string
    x: number
    y: number
    row: HTMLElement
    /** Opened with the keyboard: the first entry takes it. */
    keyboard: boolean
}

interface ChecklistRowMenuProps {
    list: HeaderChecklist
    at: ChecklistMenuAt
    project?: string
    onCopy: (text: string, label: string) => void
    onDelete: () => void
    onClose: () => void
}

/** A checklist's right-click menu, with the names and the place that a session's has. */
export function ChecklistRowMenu({ list, at, project, onCopy, onDelete, onClose }: ChecklistRowMenuProps): React.ReactElement {
    const menuRef = useCloseOnOutside(onClose)
    const readOnly = whyReadOnly(list.other?.mac)
    useLayoutEffect(() => {
        const menu = menuRef.current
        if (!menu) return
        const { width, height } = menu.getBoundingClientRect()
        menu.style.left = `${Math.max(EDGE_PX, Math.min(at.x, window.innerWidth - width - EDGE_PX))}px`
        menu.style.top = `${Math.max(EDGE_PX, Math.min(at.y, window.innerHeight - height - EDGE_PX))}px`
    }, [at, menuRef])
    useEffect(() => {
        if (at.keyboard) menuRef.current?.querySelector('button')?.focus()
    }, [at, menuRef])

    const keys = (e: React.KeyboardEvent): void => {
        e.stopPropagation()
        if (e.key === 'Tab') {
            e.preventDefault()
            onClose()
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        const entries = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:enabled'))
        const from = entries.indexOf(document.activeElement as HTMLElement)
        entries[(from + (e.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length]?.focus()
    }
    const copy = (text: string, label: string): void => {
        onCopy(text, label)
        onClose()
    }
    const open = useRef(true)
    useEffect(() => {
        open.current = true
        return () => {
            open.current = false
        }
    }, [])
    const copyDetails = async (): Promise<void> => {
        const mac = list.other ? ownerMacName(list.other.mac) : await window.api.getResourceMacs().then(({ here }) => here).catch(() => 'This Mac')
        if (open.current) copy(checklistDetails(list, mac, list.other ? list.other.project ?? undefined : project), 'details')
    }

    return createPortal(
        <div
            ref={menuRef}
            role="menu"
            aria-label={list.title}
            data-sidebar-menu="checklist"
            className="fixed bg-ds-surface border border-white/10 rounded shadow-xl py-0.5 w-48 backdrop-blur-md"
            style={{ top: at.y, left: at.x, zIndex: MENU_Z_INDEX }}
            onKeyDown={keys}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
            }}
        >
            <button type="button" role="menuitem" className={ROW} onClick={() => copy(list.title, 'name')} title={list.title}>
                <Type size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Copy Name</span>
            </button>
            <button type="button" role="menuitem" className={ROW} onClick={() => copy(list.id, 'checklist ID')} title={`${list.id} — the ID the AI Control API uses for this checklist`}>
                <Hash size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Copy Checklist ID</span>
            </button>
            <button type="button" role="menuitem" className={ROW} onClick={() => void copyDetails()} title={list.other ? 'Its name, ID, Mac, project, tags and deadline' : 'Its name, ID, Mac, project, tags, deadline and how much is done'}>
                <Info size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Copy Details</span>
            </button>
            <div className="border-t border-white/10 my-0.5" />
            <span className="block" title={readOnly ?? 'Open it and ask whether to delete it'}>
                <button
                    type="button"
                    role="menuitem"
                    disabled={readOnly !== null}
                    className="ds-focus !outline-offset-[-2px] w-full text-left px-2.5 py-1.5 text-ds-control transition-colors flex items-center gap-2 disabled:opacity-40 text-red-300 enabled:hover:bg-red-500/20 enabled:hover:text-red-200"
                    onClick={onDelete}
                >
                    <Trash2 size={12} className="shrink-0" />
                    <span className="truncate">Delete</span>
                </button>
            </span>
        </div>,
        document.body
    )
}
