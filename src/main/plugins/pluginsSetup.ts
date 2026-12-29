import { app, BrowserWindow, dialog, ipcMain, protocol } from 'electron'
import path from 'path'
import { PLUGIN_SCHEME } from '../../shared/plugins'
import { GITHUB_API_BASE, searchPlugins } from './pluginBrowse'
import { parseGithubSpec, PluginInstaller } from './pluginInstall'
import type { PluginGroupDeps } from './PluginGroupInstall'
import { PluginManager, type PluginStore } from './PluginManager'
import { servePluginPanel } from './pluginPanel'

/**
 * Wiring for plugins (decision 0016): the panel scheme's answers, the renderer's IPC, start and quit. The scheme itself
 * is registered with the report scheme in `docPreviewProtocol.ts` — Electron reads privileged schemes once.
 */

const sessionInfoOf = (lookup: (id: string) => { name: string; cwd: string } | null, id: unknown): { id: string; name: string; cwd: string } | null => {
    if (typeof id !== 'string') return null
    const found = lookup(id)
    return found ? { id, ...found } : null
}

export function setupPlugins(store: PluginStore, sessionLookup: (id: string) => { name: string; cwd: string } | null, onChange: () => void, blockCapture: () => boolean, group: PluginGroupDeps): PluginManager {
    const userData = app.getPath('userData')
    // tests clone from a local repository instead of github.com (never outside the test mode)
    const testGitBase = process.env.CLIMANGER_TEST_USERDATA ? process.env.CLIMANAGER_TEST_PLUGIN_GIT_BASE : undefined
    // Browse (0019): a local search server in the test mode; without one the test mode never asks api.github.com
    const searchBase = process.env.CLIMANGER_TEST_USERDATA ? (process.env.CLIMANAGER_TEST_PLUGIN_SEARCH_BASE ?? null) : GITHUB_API_BASE
    const installer = new PluginInstaller({
        pluginsRoot: path.join(userData, 'plugins'),
        stagingRoot: path.join(userData, 'plugin-staging'),
        cloneUrl: testGitBase ? (repo) => path.join(testGitBase, repo) : undefined
    })
    const broadcast = (): void => {
        onChange()
        for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('plugins-changed')
    }
    const manager = new PluginManager({
        store,
        group,
        installer,
        appVersion: app.getVersion(),
        dataRoot: path.join(userData, 'plugin-data'),
        onChange: broadcast,
        onInstallRequest: (preview) => {
            const windows = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed())
            for (const win of windows) win.webContents.send('plugins-install-request', preview)
            return windows.length > 0
        }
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
    // only on the person's action in Settings › Plugins › Browse — nothing here runs at start-up or on a timer (0019)
    ipcMain.handle('plugins-browse', (_event, query: unknown, sort: unknown) => searchPlugins(query, sort, { base: searchBase }))
    ipcMain.handle('plugins-check-update', (_event, pluginId: unknown) => manager.checkUpdate(id(pluginId)))
    const installs = manager.groupInstall!
    ipcMain.handle('plugins-preview-other-macs', (_event, pluginId: unknown) => manager.previewOtherMacs(id(pluginId)))
    ipcMain.handle('plugins-install-macs', (_event, token: unknown) => installs.macs(id(token)))
    ipcMain.handle('plugins-install-check', (_event, token: unknown, mac: unknown) => installs.check(id(token), id(mac)))
    ipcMain.handle('plugins-approve', ({ sender }, token: unknown, choices) => installs.approve(id(token), choices, results => {
        if (!sender.isDestroyed()) sender.send('plugins-install-progress', { token, results })
    }))
    ipcMain.handle('plugins-cancel', (_event, token: unknown) => installs.cancel(id(token)))
    ipcMain.handle('plugins-mentions', (_event, query: unknown, sessionId: unknown, trigger: unknown) =>
        manager.mentions(typeof query === 'string' ? query : '', sessionInfoOf(sessionLookup, sessionId), typeof trigger === 'string' ? trigger : undefined)
    )
    ipcMain.handle('plugins-mention-triggers', () => manager.mentionTriggers())
    ipcMain.handle('plugins-open-panel', (_event, pluginId: unknown) => manager.openPanel(id(pluginId)))
    // the window's frame host says which plugin a frame belongs to — it made the frame from openPanel's answer
    ipcMain.handle('plugins-call', (_event, pluginId: unknown, method: unknown, params: unknown) => manager.call(id(pluginId), method, params))
    const feedbackId = (value: unknown): string => (typeof value === 'string' ? value : '')
    ipcMain.handle('plugins-feedback-list', (_event, pluginId: unknown) => manager.feedbackList(id(pluginId)))
    ipcMain.handle('plugins-feedback-save', (_event, pluginId: unknown, input: unknown) => manager.saveFeedback(id(pluginId), input))
    ipcMain.handle('plugins-feedback-edit', (_event, pluginId: unknown, fid: unknown, text: unknown) => manager.editFeedback(id(pluginId), feedbackId(fid), text))
    ipcMain.handle('plugins-feedback-reopen', (_event, pluginId: unknown, fid: unknown) => manager.reopenFeedback(id(pluginId), feedbackId(fid)))
    ipcMain.handle('plugins-feedback-delete', (_event, pluginId: unknown, fid: unknown) => manager.deleteFeedback(id(pluginId), feedbackId(fid)))
    ipcMain.handle('plugins-feedback-capture', async (event, rect: unknown): Promise<string | null> => {
        if (blockCapture()) return null
        const r = rect && typeof rect === 'object' ? (rect as Record<string, unknown>) : {}
        const [x, y, width, height] = [r.x, r.y, r.width, r.height].map((value) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : NaN))
        if ([x, y, width, height].some(Number.isNaN) || width < 1 || height < 1 || width > 4000 || height > 4000) return null
        try {
            const image = await event.sender.capturePage({ x: Math.max(0, x), y: Math.max(0, y), width, height })
            return blockCapture() || image.isEmpty() ? null : image.toDataURL()
        } catch {
            return null
        }
    })
    ipcMain.handle('plugins-panel-log', (_event, pluginId: unknown, text: unknown) => manager.recordPanelLog(id(pluginId), text))

    void manager.start()
    app.on('will-quit', () => manager.stopAll(true))
    return manager
}
