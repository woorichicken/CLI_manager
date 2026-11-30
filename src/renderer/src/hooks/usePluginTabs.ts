import { useCallback, useEffect, useState } from 'react'
import type { PluginsOverview } from '../../../shared/plugins'

export interface PluginTab {
    pluginId: string
    title: string
}

export interface PluginTabsApi {
    tabs: PluginTab[]
    /** The plugin page in front of the sessions, or null when a session is on screen. */
    activeId: string | null
    /** Opens the plugin's page as a tab (or brings its tab to the front). */
    open: (pluginId: string, title: string) => void
    /** Closes the tab; the session underneath shows again when it was the one in front. */
    close: (pluginId: string) => void
    /** Sends the page to the back — a session tab, a sidebar row or a link shows a session. */
    hide: () => void
}

/**
 * Plugin pages as tabs in the main tab row (decision 0016, review 11-30: "a header button and a tab screen" — no
 * window of its own). A page covers the session area while it is in front; the terminals stay where they are
 * underneath (no PTY resize). Not saved: after a restart the row has only sessions, like document panes. A tab whose
 * plugin can no longer show a panel (turned off, removed, the global switch off) closes.
 */
export function usePluginTabs(overview: PluginsOverview): PluginTabsApi {
    const [tabs, setTabs] = useState<PluginTab[]>([])
    const [activeId, setActiveId] = useState<string | null>(null)

    useEffect(() => {
        const canShow = new Set(
            overview.enabled
                ? overview.plugins.filter((plugin) => plugin.panel && (plugin.state === 'running' || plugin.state === 'ready')).map((plugin) => plugin.id)
                : []
        )
        setTabs((current) => {
            const kept = current.filter((tab) => canShow.has(tab.pluginId))
            return kept.length === current.length ? current : kept
        })
        setActiveId((current) => (current && !canShow.has(current) ? null : current))
    }, [overview])

    const open = useCallback((pluginId: string, title: string) => {
        setTabs((current) => (current.some((tab) => tab.pluginId === pluginId) ? current : [...current, { pluginId, title }]))
        setActiveId(pluginId)
    }, [])

    const close = useCallback((pluginId: string) => {
        setTabs((current) => current.filter((tab) => tab.pluginId !== pluginId))
        setActiveId((current) => (current === pluginId ? null : current))
    }, [])

    const hide = useCallback(() => setActiveId(null), [])

    return { tabs, activeId, open, close, hide }
}
