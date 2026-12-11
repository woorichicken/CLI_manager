import { useEffect, useRef, useState } from 'react'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { Columns2, Puzzle, RefreshCcwDot, RotateCw, X } from 'lucide-react'
import { PluginPanelView } from './PluginPanelView'
import { PluginFeedbackButton, PluginFeedbackLayer } from './PluginFeedbackLayer'
import { usePluginFeedback } from './usePluginFeedback'

interface PluginTabPageProps {
    pluginId: string
    title: string
    /** in front of the sessions; a page behind stays loaded (its frame keeps its state) but hidden */
    active: boolean
    /** null when the split is full — the button is then off and says why */
    onOpenBeside: (() => void) | null
    besideBlockedReason: string | null
    onClose: () => void
}

/**
 * A plugin's page as a tab (decision 0016): it covers the session area, the terminals stay underneath at their size.
 * z-60: above the Chat view (chat.css, z 45 in the same stacking context) and the split headers.
 * Its own header carries the way out (×), so it works with the tab row turned off too.
 */
export function PluginTabPage({ pluginId, title, active, onOpenBeside, besideBlockedReason, onClose }: PluginTabPageProps) {
    const [reloadKey, setReloadKey] = useState(0)
    useEffect(() => {
        return window.api.onPluginRestarted((restartedId) => {
            if (restartedId === pluginId) setReloadKey((value) => value + 1)
        })
    }, [pluginId])
    /** «Restart» (fb-1201 1b25118b): the plugin's server stopped and started again, then the page reloaded — what a
     *  plugin author needs after editing a folder plugin. Reload alone only loads the page again. */
    const [restart, setRestart] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
    const restartPlugin = (): void => {
        setRestart({ busy: true, error: null })
        void window.api
            .restartPlugin(pluginId)
            .then((result) => {
                setRestart({ busy: false, error: result.status === 'ok' ? null : result.message })
            })
            .catch((error: unknown) => setRestart({ busy: false, error: error instanceof Error ? error.message : 'Restart failed' }))
    }
    const feedback = usePluginFeedback(pluginId, active, reloadKey)
    const root = useRef<HTMLDivElement>(null)
    // the terminal under the page keeps no keyboard while the page is in front
    usePageTabFocus(root, active)

    return (
        <div
            ref={root}
            tabIndex={-1}
            data-plugin-tab-page={pluginId}
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            <div className="h-8 px-2 gap-1 flex items-center border-b border-white/10 bg-black/30 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0 flex-1 text-xs" title={`${title} — a plugin's page`}>
                    <Puzzle size={12} className="shrink-0 text-violet-300" />
                    <span className="truncate text-gray-200" data-testid="plugin-tab-title">{title}</span>
                </div>
                <button
                    type="button"
                    data-testid="plugin-tab-beside"
                    disabled={!onOpenBeside}
                    onClick={() => onOpenBeside?.()}
                    className="p-1 shrink-0 hover:bg-white/10 rounded transition-colors text-gray-400 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent"
                    title={besideBlockedReason ?? 'Open beside the session'}
                >
                    <Columns2 size={14} />
                </button>
                <PluginFeedbackButton feedback={feedback} testId="plugin-tab-feedback" size={14} />
                <button
                    type="button"
                    data-testid="plugin-tab-reload"
                    onClick={() => setReloadKey((value) => value + 1)}
                    className="p-1 shrink-0 hover:bg-white/10 rounded transition-colors text-gray-400 hover:text-white"
                    title="Reload panel (the page only — the plugin keeps running)"
                >
                    <RotateCw size={14} />
                </button>
                <button
                    type="button"
                    data-testid="plugin-tab-restart"
                    data-state={restart.busy ? 'restarting' : restart.error ? 'failed' : undefined}
                    disabled={restart.busy}
                    onClick={restartPlugin}
                    className={`p-1 shrink-0 hover:bg-white/10 rounded transition-colors disabled:opacity-40 ${restart.error ? 'text-red-400' : 'text-gray-400 hover:text-white'}`}
                    title={restart.error ? `Restart failed: ${restart.error}` : 'Restart plugin — stop its server, start it again (a folder plugin picks up its edits) and reload the panel'}
                >
                    <RefreshCcwDot size={14} className={restart.busy ? 'animate-spin' : undefined} />
                </button>
                <button
                    type="button"
                    data-testid="plugin-tab-close"
                    onClick={onClose}
                    className="p-1 shrink-0 hover:bg-red-500/20 rounded transition-colors text-gray-400 hover:text-red-400"
                    title="Close tab (the plugin keeps running)"
                >
                    <X size={14} />
                </button>
            </div>
            <div ref={feedback.hostRef} className="relative flex-1 min-h-0">
                <PluginPanelView pluginId={pluginId} reloadKey={reloadKey} frameRef={feedback.frameRef} onFeedback={feedback.onFeedback} />
                <PluginFeedbackLayer feedback={feedback} pluginId={pluginId} />
            </div>
        </div>
    )
}
