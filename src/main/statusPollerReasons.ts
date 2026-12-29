import { APP_PAGE_TABS_WITH_STATUS, type AppPageTabWithStatus } from '../shared/types'

/**
 * Why main's session status poller runs. It runs for any reason: the sidebar's dots (Settings › Sidebar 「Show Session
 * Status」), an app page tab in the main window that draws states — the Board (agent visualisation ③) or the Map (④) — or
 * the phone connection, whose Work shows the turns this poller sees end (`YourTurnStore`).
 * The sidebar rows follow the setting alone.
 *
 * The tabs are the main window's: when that window closes or its renderer dies, they are gone with it, so their reasons
 * are cleared there — not left to a reload that may never come (③ review: the Board's reason outlived a closed window).
 */
export class StatusPollerReasons {
    private sidebar = false
    private phone = false
    private readonly tabs = new Set<AppPageTabWithStatus>()

    get sidebarShown(): boolean {
        return this.sidebar
    }

    get running(): boolean {
        return this.sidebar || this.phone || this.tabs.size > 0
    }

    /** The open tabs that keep the poller running, in a fixed order (for logs and tests). */
    get openTabs(): AppPageTabWithStatus[] {
        return APP_PAGE_TABS_WITH_STATUS.filter(tab => this.tabs.has(tab))
    }

    /** True when the answer changed. */
    setSidebar(shown: boolean): boolean {
        if (shown === this.sidebar) return false
        this.sidebar = shown
        return true
    }

    /** True when the answer changed. */
    setPhone(on: boolean): boolean {
        if (on === this.phone) return false
        this.phone = on
        return true
    }

    /** A tab the renderer named; anything else is ignored. True when the answer changed. */
    setTab(tab: unknown, open: unknown): boolean {
        if (!APP_PAGE_TABS_WITH_STATUS.includes(tab as AppPageTabWithStatus)) return false
        const name = tab as AppPageTabWithStatus
        const next = open === true
        if (next === this.tabs.has(name)) return false
        if (next) this.tabs.add(name)
        else this.tabs.delete(name)
        return true
    }

    /** The main window closed or its renderer died. True when something was open. */
    clearTabs(): boolean {
        if (this.tabs.size === 0) return false
        this.tabs.clear()
        return true
    }
}
