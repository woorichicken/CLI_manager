import { BrowserWindow, shell, type WebContents } from 'electron'

/**
 * A plugin's panel in a window of its own (decision 0016) — the header 🧩 menu's "Open in window" and the split pane's
 * button. The same page and the same bridge as the split pane: the window loads our renderer with `?mode=plugin`, which
 * draws `PluginPanelView` full size. One window per plugin; main closes it when the plugin can no longer show a panel.
 */

export interface PluginWindowOptions {
    preload: string
    icon: string
    /** tests: the window is made but never shown */
    headless: boolean
    /** dev server address, or null to load the built file */
    rendererUrl: string | null
    rendererFile: string
    /** the same frame guard as the main window's (a plugin's frame never leaves its scheme) */
    guardFrames: (contents: WebContents) => void
}

export class PluginWindows {
    private readonly windows = new Map<string, BrowserWindow>()

    constructor(private readonly options: PluginWindowOptions) {}

    /** Opens the plugin's window, or brings the one already open to the front. */
    open(pluginId: string, title: string): void {
        const existing = this.windows.get(pluginId)
        if (existing && !existing.isDestroyed()) {
            if (existing.isMinimized()) existing.restore()
            existing.focus()
            return
        }
        const { options } = this
        const win = new BrowserWindow({
            width: 1100,
            height: 780,
            minWidth: 360,
            minHeight: 240,
            show: false,
            title,
            autoHideMenuBar: true,
            titleBarStyle: 'hiddenInset',
            trafficLightPosition: { x: 15, y: 13 },
            backgroundColor: '#121216',
            icon: options.icon,
            webPreferences: {
                preload: options.preload,
                sandbox: false,
                contextIsolation: true,
                nodeIntegration: false,
                backgroundThrottling: !options.headless
            }
        })
        this.windows.set(pluginId, win)
        win.on('ready-to-show', () => {
            if (!options.headless) win.show()
        })
        win.on('closed', () => {
            if (this.windows.get(pluginId) === win) this.windows.delete(pluginId)
        })
        win.webContents.setWindowOpenHandler((details) => {
            void shell.openExternal(details.url)
            return { action: 'deny' }
        })
        options.guardFrames(win.webContents)
        const query = { mode: 'plugin', plugin: pluginId, title }
        if (options.rendererUrl) win.loadURL(`${options.rendererUrl}?${new URLSearchParams(query).toString()}`)
        else win.loadFile(options.rendererFile, { query })
    }

    /** Closes every window whose plugin `canShow` no longer allows (turned off, removed, the global switch off). */
    closeWhere(cannotShow: (pluginId: string) => boolean): void {
        for (const [pluginId, win] of [...this.windows]) {
            if (win.isDestroyed()) this.windows.delete(pluginId)
            else if (cannotShow(pluginId)) win.close()
        }
    }

    openIds(): string[] {
        return [...this.windows].filter(([, win]) => !win.isDestroyed()).map(([id]) => id)
    }
}
