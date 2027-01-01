/** The app's own main window with a `window.api` made here. `sessions` is JavaScript for the sessions of its one workspace. */
export const appWindowPage = (sessions = '[]'): string => `
window.sessions = ${sessions}
import { createRoot } from 'react-dom/client'
import App from '@r/App'

document.hasFocus = () => true
const settings = { hasCompletedOnboarding: true, theme: 'dark', fontSize: 14, defaultShell: 'zsh', defaultEditor: 'vscode' }
const api = {
    getSettings: async () => settings,
    setLoopConfig: async () => ({ success: true }),
    getLoopConfig: async () => ({ success: true, data: { countMode: 'start', patterns: [] } }),
    getLocalClaudeAccount: async () => ({ mode: 'none' }),
    setLocalClaudeAccount: async (account) => ({ ok: true, view: account }),
    getWorkspaces: async () => [{ id: 'w', name: 'Work', path: '/w', createdAt: 1, sessions: window.sessions ?? [] }],
    getFolders: async () => [],
    getTemplates: async () => [],
    getSessionTabs: async () => ({ ids: [], activeId: null, previewIds: [] }),
    getSessionRelations: async () => [],
    getRecentSessions: async () => [],
    syncWorktreeWorkspaces: async () => ({ success: true }),
    listBots: async () => ({ bots: [] }),
    listRemoteBots: async () => [],
    listRemoteHosts: async () => [],
    getSharedWork: async () => ({ macs: [], items: [] }),
    getChecklists: async () => [],
    getInbox: async () => [],
    getRemoteSessionStates: async () => ({}),
    getHostCatalog: async () => ({ hosts: [] }),
    getResourceMacs: async () => ({ here: 'MacBook', others: [] }),
    checkGitConfig: async () => null,
    getAppVersion: async () => '1.0.0',
}
const rest = (own) => new Proxy(own, { get: (_, name) => own[name] ?? (/^on[A-Z]/.test(String(name)) ? () => () => {} : rest(() => new Promise(() => {}))) })
Object.assign(window, { api: rest(api) })
createRoot(document.getElementById('root')).render(<App />)
`
