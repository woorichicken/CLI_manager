import { useState } from 'react'
import { PanelTop, Puzzle, RotateCw, X } from 'lucide-react'
import { PluginPanelView } from './PluginPanelView'

interface PluginSplitPaneProps {
    paneId: string
    pluginId: string
    title: string
    isActive: boolean
    wide: boolean
    className?: string
    onActivate: () => void
    onClose: () => void
    /** moves the panel out of the split into a tab of its own */
    onOpenAsTab: () => void
}

/** A plugin's panel in split view: the same header place as a document's pane, and its page below (decision 0016). */
export function PluginSplitPane({ paneId, pluginId, title, isActive, wide, className = '', onActivate, onClose, onOpenAsTab }: PluginSplitPaneProps) {
    const [reloadKey, setReloadKey] = useState(0)
    return (
        <div
            className={`flex flex-col overflow-hidden pointer-events-auto bg-[#121216] outline-none ${className}`}
            data-doc-pane={paneId}
            data-plugin-pane={pluginId}
            tabIndex={-1}
            onMouseDown={onActivate}
            onFocus={onActivate}
        >
            <div
                data-pane-header={paneId}
                className={`pane-header ${wide ? 'h-10 pl-3 pr-4 gap-2' : 'h-8 px-2 gap-1'} flex items-center border-b shrink-0 transition-colors ${
                    isActive ? 'bg-blue-500/10 border-blue-500/30' : 'bg-black/30 border-white/10'
                }`}
            >
                <div className="flex items-center gap-1.5 min-w-0 flex-1 text-xs" title={`${title} — a plugin's panel`}>
                    <Puzzle size={12} className="shrink-0 text-violet-300" />
                    <span className="truncate text-gray-200">{title}</span>
                </div>
                <button
                    type="button"
                    data-testid="plugin-pane-tab"
                    onClick={(event) => {
                        event.stopPropagation()
                        onOpenAsTab()
                    }}
                    className="p-1 shrink-0 hover:bg-white/10 rounded transition-colors text-gray-400 hover:text-white"
                    title="Open as a tab"
                >
                    <PanelTop size={wide ? 15 : 13} />
                </button>
                <button
                    type="button"
                    data-testid="plugin-pane-reload"
                    onClick={(event) => {
                        event.stopPropagation()
                        setReloadKey((value) => value + 1)
                    }}
                    className="p-1 shrink-0 hover:bg-white/10 rounded transition-colors text-gray-400 hover:text-white"
                    title="Reload panel"
                >
                    <RotateCw size={wide ? 15 : 13} />
                </button>
                <button
                    type="button"
                    data-testid="plugin-pane-close"
                    onClick={(event) => {
                        event.stopPropagation()
                        onClose()
                    }}
                    className="p-1 shrink-0 hover:bg-red-500/20 rounded transition-colors text-gray-400 hover:text-red-400"
                    title="Remove from split"
                >
                    <X size={wide ? 16 : 14} />
                </button>
            </div>
            <div className="flex-1 min-h-0">
                <PluginPanelView pluginId={pluginId} reloadKey={reloadKey} onFrameFocus={onActivate} />
            </div>
        </div>
    )
}
