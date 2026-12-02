import { useCallback, useEffect, useState } from 'react'
import type { PluginsOverview } from '../../../shared/plugins'

export interface PluginTab {
    /** The plugin's id, or an app page's id (`app:…` — a plugin id cannot hold a colon) */
    pluginId: string
    title: string
}

/**
 * The app's own pages that open as tabs here, beside the plugins' (agent visualisation ③: the Board). They share the
 * row, the covering and the ⌘W / ⌘K / session-in-front rules; only the plugin cleanup below leaves them alone.
 */
export const BOARD_TAB_ID = 'app:board'

export function isAppPageTab(id: string): boolean {
    return id.startsWith('app:')
}

/** Asked from far away (the sidebar's View ▾) without threading a callback through the sidebar. */
const OPEN_APP_PAGE_EVENT = 'climanager:open-app-page-tab'

/** Opens an app page's tab in this window's tab row, or brings it to the front when it is open. */
export function requestAppPageTab(id: string, title: string): void {
    window.dispatchEvent(new CustomEvent(OPEN_APP_PAGE_EVENT, { detail: { id, title } }))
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
 * Plugin pages (and the app's own pages, BOARD_TAB_ID) as tabs in the main tab row (decision 0016, review 11-30: "a header button and a tab screen" — no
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
            const kept = current.filter((tab) => isAppPageTab(tab.pluginId) || canShow.has(tab.pluginId))
            return kept.length === current.length ? current : kept
        })
        setActiveId((current) => (current && !isAppPageTab(current) && !canShow.has(current) ? null : current))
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

    useEffect(() => {
        const onRequest = (event: Event): void => {
            const detail = (event as CustomEvent<{ id?: unknown; title?: unknown }>).detail
            if (typeof detail?.id === 'string' && isAppPageTab(detail.id) && typeof detail.title === 'string') open(detail.id, detail.title)
        }
        window.addEventListener(OPEN_APP_PAGE_EVENT, onRequest)
        return () => window.removeEventListener(OPEN_APP_PAGE_EVENT, onRequest)
    }, [open])

    return { tabs, activeId, open, close, hide }
}
