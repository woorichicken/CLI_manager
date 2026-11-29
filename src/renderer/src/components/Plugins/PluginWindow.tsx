import { useState } from 'react'
import { Puzzle, RotateCw } from 'lucide-react'
import { PluginPanelView } from './PluginPanelView'
import { isMac } from '../../utils/platform'

/** macOS keeps the traffic lights at the left of the top row (`trafficLightPosition` in main's pluginWindow.ts). */
const TRAFFIC_LIGHTS_SPACE = 80

interface PluginWindowProps {
    pluginId: string
    title: string
}

/**
 * A plugin's panel in a window of its own (`?mode=plugin`, decision 0016): a header row to drag the window by, and the
 * same sandboxed frame and bridge as the split pane, filling the rest. macOS full screen is the window's green button.
 * Main closes the window when the plugin goes off.
 */
export function PluginWindow({ pluginId, title }: PluginWindowProps) {
    const [reloadKey, setReloadKey] = useState(0)
    return (
        <div className="h-screen flex flex-col bg-[#121216] text-gray-200" data-plugin-window={pluginId}>
            <div
                className="draggable h-10 shrink-0 flex items-center gap-2 pr-3 border-b border-white/10 bg-black/30"
                style={{ paddingLeft: isMac ? TRAFFIC_LIGHTS_SPACE : 12 }}
            >
                <Puzzle size={13} className="shrink-0 text-violet-300" />
                <span className="truncate text-xs" data-testid="plugin-window-title">
                    {title}
                </span>
                <button
                    type="button"
                    data-testid="plugin-window-reload"
                    onClick={() => setReloadKey((value) => value + 1)}
                    className="no-drag ml-auto p-1 shrink-0 hover:bg-white/10 rounded transition-colors text-gray-400 hover:text-white"
                    title="Reload panel"
                >
                    <RotateCw size={14} />
                </button>
            </div>
            <div className="flex-1 min-h-0">
                <PluginPanelView pluginId={pluginId} reloadKey={reloadKey} />
            </div>
        </div>
    )
}
