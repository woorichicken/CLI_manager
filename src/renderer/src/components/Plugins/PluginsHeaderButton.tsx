import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Columns2, Puzzle } from 'lucide-react'
import type { PluginsOverview } from '../../../../shared/plugins'

interface PluginsHeaderButtonProps {
    overview: PluginsOverview
    /** opens that plugin's page as a tab in the tab row */
    onOpenTab: (pluginId: string, title: string) => void
    /** puts that plugin's panel beside the session on screen; false when the split is full */
    onOpenPanel: (pluginId: string, title: string) => boolean
    blockedReason: string | null
    /** the split view's low header row */
    compact?: boolean
    /** «Manage plugins…» at the menu's foot: Settings › Plugins as a tab (fb-1203 49215849) */
    onManage?: () => void
}

/**
 * The header's way to a plugin's page (decision 0016): a row opens it as a tab (review 11-30 — the page in the tab
 * row, no window of its own), the row's side button puts it beside the session. Only there while plugins are on and
 * one that runs has a panel — with nothing to open, the header keeps its old buttons. Settings › Sidebar › Header
 * buttons hides it like the others.
 */
export function PluginsHeaderButton({ overview, onOpenTab, onOpenPanel, blockedReason, compact = false, onManage }: PluginsHeaderButtonProps) {
    const [open, setOpen] = useState(false)
    const root = useRef<HTMLDivElement>(null)
    const menuRef = useRef<HTMLDivElement>(null)
    // the menu sits on <body>: under the header it was covered by the split view's panes (they stack above the header)
    const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null)
    const panels = overview.enabled
        ? overview.plugins.filter((plugin) => plugin.panel && (plugin.state === 'running' || plugin.state === 'ready'))
        : []

    useEffect(() => {
        if (!open) return
        const onDown = (event: MouseEvent): void => {
            const target = event.target as Node
            if (root.current?.contains(target) || menuRef.current?.contains(target)) return
            setOpen(false)
        }
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') setOpen(false)
        }
        window.addEventListener('mousedown', onDown, true)
        window.addEventListener('keydown', onKey, true)
        return () => {
            window.removeEventListener('mousedown', onDown, true)
            window.removeEventListener('keydown', onKey, true)
        }
    }, [open])

    if (panels.length === 0) return null
    return (
        <div className="relative no-drag" ref={root}>
            <button
                type="button"
                data-testid="plugins-header-button"
                onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect()
                    setAnchor({ top: rect.bottom + 4, right: window.innerWidth - rect.right })
                    setOpen((value) => !value)
                }}
                className={`${compact ? 'p-1' : 'h-7 w-7 flex items-center justify-center'} hover:bg-white/10 rounded transition-colors ${open ? 'bg-white/10' : ''}`}
                title="Plugin panels"
                aria-expanded={open}
            >
                <Puzzle size={compact ? 14 : 16} className="text-gray-400" />
            </button>
            {open && anchor && createPortal(
                <div
                    ref={menuRef}
                    style={{ top: anchor.top, right: anchor.right }}
                    className="fixed z-[120] min-w-[220px] rounded-md border border-white/10 bg-[#1e1e20] shadow-xl py-1 no-drag"
                    role="menu"
                    data-testid="plugins-header-menu"
                >
                    {panels.map((plugin) => (
                        <div key={plugin.id} className="flex items-center pr-1 hover:bg-white/5">
                            <button
                                type="button"
                                role="menuitem"
                                data-plugin-tab-open={plugin.id}
                                onClick={() => {
                                    setOpen(false)
                                    onOpenTab(plugin.id, plugin.panel!.title)
                                }}
                                className="flex-1 min-w-0 text-left px-3 py-1.5 text-sm text-gray-200 hover:bg-white/10 flex items-center gap-2"
                                title="Open as a tab"
                            >
                                <Puzzle size={13} className="text-violet-300 shrink-0" />
                                <span className="truncate">{plugin.panel!.title}</span>
                                <span className="ml-auto text-[11px] text-gray-500 truncate">{plugin.name}</span>
                            </button>
                            <button
                                type="button"
                                role="menuitem"
                                data-plugin-panel-open={plugin.id}
                                disabled={blockedReason !== null}
                                onClick={() => {
                                    if (onOpenPanel(plugin.id, plugin.panel!.title)) setOpen(false)
                                }}
                                className="p-1.5 shrink-0 rounded text-gray-400 hover:text-white hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent"
                                title={blockedReason ?? 'Open beside the session'}
                                aria-label={`Open ${plugin.panel!.title} beside the session`}
                            >
                                <Columns2 size={14} />
                            </button>
                        </div>
                    ))}
                    {onManage && (
                        <>
                            <div className="my-1 border-t border-white/10" />
                            <button
                                type="button"
                                role="menuitem"
                                data-plugins-manage
                                onClick={() => {
                                    setOpen(false)
                                    onManage()
                                }}
                                className="w-full text-left px-3 py-1.5 text-sm text-gray-300 hover:bg-white/10"
                            >
                                Manage plugins…
                            </button>
                        </>
                    )}
                </div>,
                document.body
            )}
        </div>
    )
}
