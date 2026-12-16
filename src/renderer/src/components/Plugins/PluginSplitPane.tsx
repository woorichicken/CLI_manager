import { useEffect, useState } from 'react'
import { PanelTop, Puzzle, RefreshCcwDot, RotateCw, X } from 'lucide-react'
import { PluginPanelView } from './PluginPanelView'
import { PluginFeedbackButton, PluginFeedbackLayer } from './PluginFeedbackLayer'
import { usePluginFeedback } from './usePluginFeedback'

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
    /** this pane's Restart: started, then ok or failed — a failed one keeps the pane open to show why */
    onRestart?: (phase: 'start' | 'ok' | 'failed') => void
}

/** A plugin's panel in split view: the same header place as a document's pane, and its page below (decision 0016). */
export function PluginSplitPane({ paneId, pluginId, title, isActive, wide, className = '', onActivate, onClose, onOpenAsTab, onRestart }: PluginSplitPaneProps) {
    const [reloadKey, setReloadKey] = useState(0)
    useEffect(() => {
        return window.api.onPluginRestarted((restartedId) => {
            if (restartedId === pluginId) setReloadKey((value) => value + 1)
        })
    }, [pluginId])
    const feedback = usePluginFeedback(pluginId, true, reloadKey)
    /** «Restart» (fb-1201 1b25118b) — as the tab page's: the server again, then the page */
    const [restart, setRestart] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
    const restartPlugin = (): void => {
        setRestart({ busy: true, error: null })
        // before the call: main's change notice can reach the app before this answer does
        onRestart?.('start')
        void window.api
            .restartPlugin(pluginId)
            .then((result) => {
                setRestart({ busy: false, error: result.status === 'ok' ? null : result.message })
                onRestart?.(result.status === 'ok' ? 'ok' : 'failed')
            })
            .catch((error: unknown) => {
                setRestart({ busy: false, error: error instanceof Error ? error.message : 'Restart failed' })
                onRestart?.('failed')
            })
    }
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
                <PluginFeedbackButton feedback={feedback} testId="plugin-pane-feedback" size={wide ? 15 : 13} />
                <button
                    type="button"
                    data-testid="plugin-pane-reload"
                    onClick={(event) => {
                        event.stopPropagation()
                        setReloadKey((value) => value + 1)
                    }}
                    className="p-1 shrink-0 hover:bg-white/10 rounded transition-colors text-gray-400 hover:text-white"
                    title="Reload panel (the page only — the plugin keeps running)"
                >
                    <RotateCw size={wide ? 15 : 13} />
                </button>
                <button
                    type="button"
                    data-testid="plugin-pane-restart"
                    data-state={restart.busy ? 'restarting' : restart.error ? 'failed' : undefined}
                    disabled={restart.busy}
                    onClick={(event) => {
                        event.stopPropagation()
                        restartPlugin()
                    }}
                    className={`p-1 shrink-0 hover:bg-white/10 rounded transition-colors disabled:opacity-40 ${restart.error ? 'text-red-400' : 'text-gray-400 hover:text-white'}`}
                    title={restart.error ? `Restart failed: ${restart.error}` : 'Restart plugin — stop its server, start it again (a folder plugin picks up its edits) and reload the panel'}
                >
                    <RefreshCcwDot size={wide ? 15 : 13} className={restart.busy ? 'animate-spin' : undefined} />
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
            <div ref={feedback.hostRef} className="relative flex-1 min-h-0">
                <PluginPanelView pluginId={pluginId} reloadKey={reloadKey} onFrameFocus={onActivate} frameRef={feedback.frameRef} onFeedback={feedback.onFeedback} />
                <PluginFeedbackLayer feedback={feedback} pluginId={pluginId} />
            </div>
        </div>
    )
}
