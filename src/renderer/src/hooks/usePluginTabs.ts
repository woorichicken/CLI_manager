import { useCallback, useEffect, useRef, useState } from 'react'
import { pluginsWithPanel, type PluginsOverview } from '../../../shared/plugins'
import type { AppPageTabWithStatus } from '../../../shared/types'
import type { PageTabSlot } from '../../../shared/sessionTabs'
import { noteScreenChoice } from '../utils/screenChoice'

export interface PluginTab {
    /** The plugin's id, or an app page's id (`app:…` — a plugin id cannot hold a colon) */
    pluginId: string
    title: string
    /**
     * Where the person dragged it among the session tabs (fb-1203 d9eeace2). Memory only, like the tab itself;
     * absent = after the session tabs, where a page tab opens.
     */
    slot?: PageTabSlot
}

/**
 * The app's own pages that open as tabs here, beside the plugins' (agent visualisation ③ the Board, ④ the Map). They
 * share the row, the covering and the ⌘W / ⌘K / session-in-front rules; only the plugin cleanup below leaves them alone.
 */
export const BOARD_TAB_ID = 'app:board'
export const MAP_TAB_ID = 'app:map'
/** The System Monitor as a tab (fb-1203 b5891d5d) — it was a popover under its header button. */
export const MONITOR_TAB_ID = 'app:monitor'
/** Settings › Plugins as a tab (fb-1203 49215849) — the Settings window stays a Save/Cancel window. */
export const PLUGINS_TAB_ID = 'app:plugins'
/** The Loop Dashboard as a tab (fb-1204 6a5d4ff2) — it was a window of its own (`?mode=loop`). */
export const LOOP_TAB_ID = 'app:loop'
/** The in-app Browser (decision 0026): one tab in this row per web page, `app:browser:<tab id>`. */
export const BROWSER_PAGE_PREFIX = 'app:browser:'

export function browserPageId(tabId: string): string {
    return `${BROWSER_PAGE_PREFIX}${tabId}`
}

/** The web tab a page tab shows, or null when it is not a Browser page. */
export function browserTabOfPage(pageId: string | null | undefined): string | null {
    return pageId && pageId.startsWith(BROWSER_PAGE_PREFIX) ? pageId.slice(BROWSER_PAGE_PREFIX.length) : null
}

/** Session notices (decision 0025): post one, and see which sessions have it. */
export const NOTICES_TAB_ID = 'app:notices'
/**
 * The bot screen (decision 0027, 2026-12-22): one bot at a time — what a wake starts, its notes, its items, the
 * Autocron jobs that wake it — for this Mac's bots and other Macs'. The sidebar's Bots section stays the way to talk.
 */
export const BOTS_TAB_ID = 'app:bots'
/** Every session's memo as a card. */
export const MEMOS_TAB_ID = 'app:memos'
export const CHECKLISTS_TAB_ID = 'app:checklists'

/** The app pages that draw session states, by the name main knows them by: main's status poller runs while one is open. */
export const STATUS_TAB_NAMES: Readonly<Record<string, AppPageTabWithStatus>> = { [BOARD_TAB_ID]: 'board', [MAP_TAB_ID]: 'map', [MEMOS_TAB_ID]: 'memos' }

export function isAppPageTab(id: string): boolean {
    return id.startsWith('app:')
}

const APP_PAGE_TAB_IDS: ReadonlySet<string> = new Set([BOARD_TAB_ID, MAP_TAB_ID, MONITOR_TAB_ID, PLUGINS_TAB_ID, LOOP_TAB_ID, NOTICES_TAB_ID, BOTS_TAB_ID, MEMOS_TAB_ID, CHECKLISTS_TAB_ID])

/** An app page this build draws: a request for any other `app:` id (an older or newer build's) opens no blank tab. */
export function isKnownAppPage(id: string): boolean {
    return APP_PAGE_TAB_IDS.has(id) || (id.startsWith(BROWSER_PAGE_PREFIX) && id.length > BROWSER_PAGE_PREFIX.length)
}

/** Asked from far away (the sidebar's View ▾) without threading a callback through the sidebar. */
const OPEN_APP_PAGE_EVENT = 'climanager:open-app-page-tab'

interface AppPageRequest {
    id: string
    title: string
}

/** Opens an app page's tab in this window's tab row, or brings it to the front when it is open. */
export function requestAppPageTab(id: string, title: string): void {
    window.dispatchEvent(new CustomEvent<AppPageRequest>(OPEN_APP_PAGE_EVENT, { detail: { id, title } }))
}

/** Hears every request to open an app page (the Map sets its scope to All sessions on one from View ▾). */
export function onAppPageTabRequest(callback: (id: string) => void): () => void {
    const listener = (event: Event): void => {
        const id = (event as CustomEvent<Partial<AppPageRequest>>).detail?.id
        if (typeof id === 'string' && isKnownAppPage(id)) callback(id)
    }
    window.addEventListener(OPEN_APP_PAGE_EVENT, listener)
    return () => window.removeEventListener(OPEN_APP_PAGE_EVENT, listener)
}

export interface PluginTabsApi {
    tabs: PluginTab[]
    /** The plugin page in front of the sessions, or null when a session is on screen. */
    activeId: string | null
    /** Opens the plugin's page as a tab (or brings its tab to the front). */
    open: (pluginId: string, title: string) => void
    /** Adds the tab without bringing it to the front (an agent opened a Browser tab while the person works). */
    add: (pluginId: string, title: string) => void
    /** Closes the tab; the session underneath shows again when it was the one in front. */
    close: (pluginId: string) => void
    /** Sends the page to the back — a session tab, a sidebar row or a link shows a session. */
    hide: () => void
    /** Sends the page to the back because the sessions on screen changed — not a choice of the person's. */
    sendBack: () => void
    /** A drag in the tab row placed page tabs among the sessions: their new order and places (fb-1203 d9eeace2). */
    arrange: (slots: Array<{ id: string; slot?: PageTabSlot }>) => void
    /** The Browser's web tabs as they are in main: a tab per page, titled by its name, gone with the page. */
    syncBrowser: (pages: Array<{ id: string; title: string }>) => void
}

/**
 * Plugin pages (and the app's own pages, BOARD_TAB_ID · MAP_TAB_ID) as tabs in the main tab row (decision 0016, review 11-30: "a header button and a tab screen" — no
 * window of its own). A page covers the session area while it is in front; the terminals stay where they are
 * underneath (no PTY resize). Not saved: after a restart the row has only sessions, like document panes. A tab whose
 * plugin can no longer show a panel (turned off, removed, the global switch off) closes.
 */
export function usePluginTabs(overview: PluginsOverview, onClosed?: (id: string) => void): PluginTabsApi {
    const [tabs, setTabs] = useState<PluginTab[]>([])
    const [activeId, setActiveId] = useState<string | null>(null)
    const closedListener = useRef(onClosed)
    closedListener.current = onClosed

    useEffect(() => {
        const canShow = pluginsWithPanel(overview)
        setTabs((current) => {
            const kept = current.filter((tab) => isAppPageTab(tab.pluginId) || canShow.has(tab.pluginId))
            return kept.length === current.length ? current : kept
        })
        setActiveId((current) => (current && !isAppPageTab(current) && !canShow.has(current) ? null : current))
    }, [overview])

    const open = useCallback((pluginId: string, title: string) => {
        noteScreenChoice()
        setTabs((current) => (current.some((tab) => tab.pluginId === pluginId) ? current : [...current, { pluginId, title }]))
        setActiveId(pluginId)
    }, [])

    const add = useCallback((pluginId: string, title: string) => {
        setTabs((current) => (current.some((tab) => tab.pluginId === pluginId) ? current : [...current, { pluginId, title }]))
    }, [])

    const close = useCallback((pluginId: string) => {
        noteScreenChoice()
        setTabs((current) => current.filter((tab) => tab.pluginId !== pluginId))
        setActiveId((current) => (current === pluginId ? null : current))
        closedListener.current?.(pluginId)
    }, [])

    const syncBrowser = useCallback((pages: Array<{ id: string; title: string }>) => {
        const wanted = new Map(pages.map((page) => [page.id, page.title]))
        setTabs((current) => {
            let changed = false
            const kept = current.flatMap((tab) => {
                if (!tab.pluginId.startsWith(BROWSER_PAGE_PREFIX)) return [tab]
                const title = wanted.get(tab.pluginId)
                if (title === undefined) {
                    changed = true
                    return []
                }
                if (title === tab.title) return [tab]
                changed = true
                return [{ ...tab, title }]
            })
            const added = pages.filter((page) => !current.some((tab) => tab.pluginId === page.id)).map((page) => ({ pluginId: page.id, title: page.title }))
            return changed || added.length ? [...kept, ...added] : current
        })
        setActiveId((current) => (current && current.startsWith(BROWSER_PAGE_PREFIX) && !wanted.has(current) ? null : current))
    }, [])

    const sendBack = useCallback(() => setActiveId(null), [])
    const hide = useCallback(() => {
        noteScreenChoice()
        setActiveId(null)
    }, [])

    const arrange = useCallback((slots: Array<{ id: string; slot?: PageTabSlot }>) => {
        setTabs((current) => {
            const byId = new Map(current.map((tab) => [tab.pluginId, tab]))
            const placed = slots.flatMap(({ id, slot }) => {
                const tab = byId.get(id)
                return tab ? [{ ...tab, slot }] : []
            })
            // a tab the drag did not know about (opened mid-drag) keeps its place at the end
            const rest = current.filter((tab) => !slots.some((entry) => entry.id === tab.pluginId))
            return [...placed, ...rest]
        })
    }, [])

    useEffect(() => {
        const onRequest = (event: Event): void => {
            const detail = (event as CustomEvent<{ id?: unknown; title?: unknown }>).detail
            if (typeof detail?.id === 'string' && isKnownAppPage(detail.id) && typeof detail.title === 'string') open(detail.id, detail.title)
        }
        window.addEventListener(OPEN_APP_PAGE_EVENT, onRequest)
        return () => window.removeEventListener(OPEN_APP_PAGE_EVENT, onRequest)
    }, [open])

    return { tabs, activeId, open, add, close, hide, sendBack, arrange, syncBrowser }
}
