import { useEffect, useRef, useState } from 'react'
import { Puzzle } from 'lucide-react'
import type { PluginsOverview } from '../../../../shared/plugins'

interface PluginsHeaderButtonProps {
    overview: PluginsOverview
    /** puts that plugin's panel beside the session on screen; false when the split is full */
    onOpenPanel: (pluginId: string, title: string) => boolean
    blockedReason: string | null
    /** the split view's low header row */
    compact?: boolean
}

/**
 * The header's way to a plugin's panel (decision 0016). Only there while plugins are on and one that runs has a panel —
 * with nothing to open, the header keeps its old buttons.
 */
export function PluginsHeaderButton({ overview, onOpenPanel, blockedReason, compact = false }: PluginsHeaderButtonProps) {
    const [open, setOpen] = useState(false)
    const root = useRef<HTMLDivElement>(null)
    const panels = overview.enabled
        ? overview.plugins.filter((plugin) => plugin.panel && (plugin.state === 'running' || plugin.state === 'ready'))
        : []

    useEffect(() => {
        if (!open) return
        const onDown = (event: MouseEvent): void => {
            if (root.current && !root.current.contains(event.target as Node)) setOpen(false)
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
                onClick={() => setOpen((value) => !value)}
                className={`${compact ? 'p-1' : 'p-2'} hover:bg-white/10 rounded transition-colors ${open ? 'bg-white/10' : ''}`}
                title="Plugin panels"
                aria-expanded={open}
            >
                <Puzzle size={compact ? 14 : 16} className="text-gray-400" />
            </button>
            {open && (
                <div className="absolute right-0 top-full mt-1 z-[120] min-w-[200px] rounded-md border border-white/10 bg-[#1e1e20] shadow-xl py-1" role="menu" data-testid="plugins-header-menu">
                    {blockedReason && <p className="px-3 py-1.5 text-[11px] text-amber-300/90">{blockedReason}</p>}
                    {panels.map((plugin) => (
                        <button
                            key={plugin.id}
                            type="button"
                            role="menuitem"
                            data-plugin-panel-open={plugin.id}
                            disabled={blockedReason !== null}
                            onClick={() => {
                                if (onOpenPanel(plugin.id, plugin.panel!.title)) setOpen(false)
                            }}
                            className="w-full text-left px-3 py-1.5 text-sm text-gray-200 hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent flex items-center gap-2"
                        >
                            <Puzzle size={13} className="text-violet-300 shrink-0" />
                            <span className="truncate">{plugin.panel!.title}</span>
                            <span className="ml-auto text-[11px] text-gray-500 truncate">{plugin.name}</span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    )
}
