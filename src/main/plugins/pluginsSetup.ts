import { app, BrowserWindow, dialog, ipcMain, protocol } from 'electron'
import path from 'path'
import { PLUGIN_SCHEME, type PluginActionResult, type PluginsOverview } from '../../shared/plugins'
import { parseGithubSpec, PluginInstaller } from './pluginInstall'
import { PluginManager, type PluginStore } from './PluginManager'
import { servePluginPanel } from './pluginPanel'
import { PluginWindows, type PluginWindowOptions } from './pluginWindow'

/**
 * Wiring for plugins (decision 0016): the panel scheme's answers, the renderer's IPC, start and quit. The scheme itself
 * is registered with the report scheme in `docPreviewProtocol.ts` — Electron reads privileged schemes once.
 */

const sessionInfoOf = (lookup: (id: string) => { name: string; cwd: string } | null, id: unknown): { id: string; name: string; cwd: string } | null => {
    if (typeof id !== 'string') return null
    const found = lookup(id)
    return found ? { id, ...found } : null
}

/** A plugin may show a panel (in a split pane or its own window) only while it runs with the global switch on. */
const panelTitleIn = (overview: PluginsOverview, pluginId: string): string | null => {
    if (!overview.enabled) return null
    const plugin = overview.plugins.find((entry) => entry.id === pluginId)
    if (!plugin?.panel || (plugin.state !== 'running' && plugin.state !== 'ready')) return null
    return plugin.panel.title
}

export function setupPlugins(
    store: PluginStore,
    sessionLookup: (id: string) => { name: string; cwd: string } | null,
    windowOptions: PluginWindowOptions
): PluginManager {
    const userData = app.getPath('userData')
    // tests clone from a local repository instead of github.com (never outside the test mode)
    const testGitBase = process.env.CLIMANGER_TEST_USERDATA ? process.env.CLIMANAGER_TEST_PLUGIN_GIT_BASE : undefined
    const installer = new PluginInstaller({
        pluginsRoot: path.join(userData, 'plugins'),
        stagingRoot: path.join(userData, 'plugin-staging'),
        cloneUrl: testGitBase ? (repo) => path.join(testGitBase, repo) : undefined
    })
    const windows = new PluginWindows(windowOptions)
    const broadcast = (): void => {
        for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('plugins-changed')
        // a window whose plugin went off (or the global switch) closes — it would only show a refusal
        if (windows.openIds().length > 0) {
            void manager.overview().then((overview) => windows.closeWhere((pluginId) => panelTitleIn(overview, pluginId) === null))
        }
    }
    const manager = new PluginManager({
        store,
        installer,
        appVersion: app.getVersion(),
        dataRoot: path.join(userData, 'plugin-data'),
        onChange: broadcast
    })

    protocol.handle(PLUGIN_SCHEME, (request) => servePluginPanel(request.url, request.method, manager.panelTokens))

    const id = (value: unknown): string => (typeof value === 'string' ? value : '')
    ipcMain.handle('plugins-overview', () => manager.overview())
    ipcMain.handle('plugins-set-global', (_event, enabled: unknown) => manager.setGlobal(enabled === true))
    ipcMain.handle('plugins-set-enabled', (_event, pluginId: unknown, enabled: unknown) => manager.setEnabled(id(pluginId), enabled === true))
    ipcMain.handle('plugins-restart', (_event, pluginId: unknown) => manager.restart(id(pluginId)))
    ipcMain.handle('plugins-remove', (_event, pluginId: unknown) => manager.remove(id(pluginId)))
    ipcMain.handle('plugins-choose-folder', async (event) => {
        const win = BrowserWindow.fromWebContents(event.sender)
        const options = { title: 'Choose a plugin folder', properties: ['openDirectory' as const] }
        const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
        return picked.canceled ? null : (picked.filePaths[0] ?? null)
    })
    ipcMain.handle('plugins-preview-folder', (_event, folder: unknown) => manager.previewFolder(folder))
    // the Settings field's line under the box: what the text would install, read by the one parser the install uses
    ipcMain.handle('plugins-parse-github', (_event, spec: unknown) => parseGithubSpec(spec))
    ipcMain.handle('plugins-preview-github', (_event, spec: unknown) => manager.previewGithub(spec))
    ipcMain.handle('plugins-check-update', (_event, pluginId: unknown) => manager.checkUpdate(id(pluginId)))
    ipcMain.handle('plugins-approve', (_event, token: unknown) => manager.approve(token))
    ipcMain.handle('plugins-cancel', (_event, token: unknown) => manager.cancel(token))
    ipcMain.handle('plugins-mentions', (_event, query: unknown, sessionId: unknown) =>
        manager.mentions(typeof query === 'string' ? query : '', sessionInfoOf(sessionLookup, sessionId))
    )
    ipcMain.handle('plugins-open-window', async (_event, pluginId: unknown): Promise<PluginActionResult> => {
        const title = panelTitleIn(await manager.overview(), id(pluginId))
        if (title === null) return { status: 'refused', message: 'The plugin is off or has no panel' }
        windows.open(id(pluginId), title)
        return { status: 'ok' }
    })
    ipcMain.handle('plugins-open-panel', (_event, pluginId: unknown) => manager.openPanel(id(pluginId)))
    // the window's frame host says which plugin a frame belongs to — it made the frame from openPanel's answer
    ipcMain.handle('plugins-call', (_event, pluginId: unknown, method: unknown, params: unknown) => manager.call(id(pluginId), method, params))

    void manager.start()
    app.on('will-quit', () => manager.stopAll(true))
    return manager
}
