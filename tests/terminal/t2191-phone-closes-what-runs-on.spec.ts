import { test, expect } from '@playwright/test'
import fs from 'fs'
import type http from 'http'
import Module from 'module'
import os from 'os'
import path from 'path'
import type { PhoneApiDeps } from '../../src/main/phone/phoneApi'
import { PHONE_API, type PhoneSession, type PhoneSessionsResponse } from '../../src/shared/phone'
import { openComponentPage } from './fixtures/component-page'

/** T2191 — The phone's list says which sessions go on once they are ended here, and its End sheet closes those instead of saying that they stop. */

function withoutElectron<T>(load: () => T): T {
    const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
    const real = loader._load
    loader._load = function (request, ...rest) {
        return request === 'electron' ? { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] }, powerMonitor: { getSystemIdleTime: () => 0 } } : real.call(this, request, ...rest)
    }
    try {
        return load()
    } finally {
        loader._load = real
    }
}

const SESSIONS = [
    { id: 'plain' },
    { id: 'ours', remote: { host: 'server', tmux: { socket: 'climanager', name: 'clim-1' } } },
    { id: 'owned', remote: { host: 'studio', via: 'daemon', hostOwned: true } },
    { id: 'theirs', fromOtherMac: { from: 'Laptop' } },
    { id: 'tmux', remote: { host: 'me@server', tmux: { socket: 'default', name: 'main' } } },
    { id: 'over', remote: { host: 'me@server', tmux: { socket: 'default', name: 'old' } } }
].map((one) => ({ name: one.id, cwd: '/shop', type: 'regular', createdAt: 1, ...one }))

async function listed(): Promise<PhoneSession[]> {
    const { setupPhone } = withoutElectron(() => require('../../src/main/phone/phoneSetup') as typeof import('../../src/main/phone/phoneSetup'))
    const { handlePhoneApi } = withoutElectron(() => require('../../src/main/phone/phoneApi') as typeof import('../../src/main/phone/phoneApi'))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2191-'))
    try {
        const data: Record<string, unknown> = { settings: {}, folders: [], sessionFolders: [], workspaces: [{ id: 'w', name: 'Shop', path: '/shop', sessions: SESSIONS, createdAt: 1 }] }
        const phone = setupPhone({
            store: { get: (key: string) => data[key], set: () => undefined }, userDataDir: dir, staticDir: dir,
            mask: {}, broadcast: () => undefined, recentSessions: () => [], sidebarSessionOrder: () => null,
            sessionRelations: () => [], toldByApprovalAlerts: () => false, screenStatus: { states: () => [], follow: () => () => undefined },
            terminals: { hasTerminal: () => true }, mirror: { hasExited: (id: string) => id === 'over' }, eventLog: {}, conversation: { onQueueChange: () => undefined },
            remoteState: () => 'connected'
        } as never)
        let body = ''
        const res = { writeHead: () => undefined, setHeader: () => undefined, end: (value: unknown) => { body = String(value) } }
        const deps = { ...(phone.server as unknown as { deps: PhoneApiDeps }).deps, access: { role: 'drive' }, stillAllowed: () => true } as PhoneApiDeps
        await handlePhoneApi({ method: 'GET', headers: { 'sec-fetch-site': 'same-origin' } } as http.IncomingMessage, res as unknown as http.ServerResponse, new URL(PHONE_API.sessions, 'http://localhost'), deps)
        return (JSON.parse(body) as PhoneSessionsResponse).sessions
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
}

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { PhoneEndSheet } from '@r/phone/PhoneEndSheet'
const root = createRoot(document.getElementById('root'))
root.render(<p>ready</p>)
window.show = (session) => root.render(<PhoneEndSheet key={session.id} session={session} onCancel={() => {}} onEnded={() => {}} />)
`

test('T2191 what the list says, and the sheet drawn from it', async () => {
    const rows = await listed()
    const view = await openComponentPage(ENTRY)
    try {
        view.page.setDefaultTimeout(5_000)
        const seen: Record<string, string[]> = {}
        const fromAnOlderMac = { ...rows[0], id: 'older', name: 'older', host: 'studio', hostOwned: true as const }
        for (const row of [...rows, fromAnOlderMac]) {
            await view.page.evaluate((session) => (window as unknown as { show: (one: object) => void }).show(session), { ...row, agent: 'claude', state: 'working' })
            await expect(view.page.locator('#phone-end-title')).toContainText(row.name)
            seen[row.id] = await Promise.all(['#phone-end-title', '#phone-end-note', '[data-testid="phone-end-warning"]', '[data-testid="phone-end-confirm"]'].map((part) => view.page.locator(part).innerText()))
        }
        const stops = (name: string): string[] => [`End ${name}?`, 'The terminal closes and the session leaves the list.', 'Claude is still working — it will be stopped.', 'End']
        const goesOn = (name: string, where: string): string[] => [`Close ${name}?`, `The session leaves this Mac’s list and keeps running ${where}.`, 'Claude is still working.', 'Close']
        expect(seen).toEqual({
            plain: stops('plain'), ours: stops('ours'), over: stops('over'), older: goesOn('older', 'on studio'),
            owned: goesOn('owned', 'on studio'), theirs: goesOn('theirs', 'for Laptop'), tmux: goesOn('tmux', 'in tmux on server')
        })
    } finally {
        await view.close()
    }
})
