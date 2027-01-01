/** For openComponentPage: the app's own window over a `window.api` made here. The test gives `workspaces`, `settings` and `own` api calls as TSX. */
export const wholeApp = ({ workspaces, settings = '{}', own = '{}' }: { workspaces: string; settings?: string; own?: string }): string => `
import { createRoot } from 'react-dom/client'
import App from '@r/App'
import '@r/design/tokens.css'

document.hasFocus = () => true
const session = (id, more = {}) => ({ id, name: id, cwd: '/w', type: 'regular', notificationStatus: 'none', createdAt: 1, ...more })
const workspace = (id, name, sessions, more = {}) => ({ id, name, path: '/' + id, createdAt: 1, sessions, ...more })
const workspaces = ${workspaces}
const api = {
    getSettings: async () => ({ hasCompletedOnboarding: true, showSessionStatus: true, showHomeWorkspace: false, showBots: false, ...${settings} }),
    getWorkspaces: async () => workspaces,
    getFolders: async () => [],
    getTemplates: async () => [],
    getSessionTabs: async () => ({ ids: [], activeId: null, previewIds: [] }),
    getSessionScreenStatuses: async () => ({ enabled: true, reset: true, changes: [] }),
    getSessionRelations: async () => [],
    getRecentSessions: async () => [],
    syncWorktreeWorkspaces: async () => ({ success: true }),
    createTerminal: async () => ({ existed: true, snapshot: '', attachToken: 1 }),
    listRemoteBots: async () => [],
    listRemoteHosts: async () => [],
    getSharedWork: async () => ({ macs: [], items: [] }),
    getChecklists: async () => [],
    getInbox: async () => [],
    getRemoteSessionStates: async () => ({}),
    getHostCatalog: async () => ({ hosts: [] }),
    ...${own}
}
const rest = (own) => new Proxy(own, { get: (_, name) => own[name] ?? (/^on[A-Z]/.test(String(name)) ? () => () => {} : rest(() => new Promise(() => {}))) })
Object.assign(window, { api: rest(api) })
createRoot(document.getElementById('root')).render(<App />)
`
