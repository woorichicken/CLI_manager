import { test, expect } from '@playwright/test'
import fs from 'fs'
import type http from 'http'
import Module from 'module'
import os from 'os'
import path from 'path'
import type { PhoneApiDeps } from '../../src/main/phone/phoneApi'
import { PHONE_API } from '../../src/shared/phone'
import type { RemoteBotHost, RemoteBotView } from '../../src/shared/remoteBots'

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
const { setupPhone } = withoutElectron(() => require('../../src/main/phone/phoneSetup') as typeof import('../../src/main/phone/phoneSetup'))
const { handlePhoneApi } = withoutElectron(() => require('../../src/main/phone/phoneApi') as typeof import('../../src/main/phone/phoneApi'))

let dir = ''
test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1788-')) })
test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function phoneList(apiOff = false) {
    const settings = { showBots: true, hiddenBots: ['h2/guide', 'h3/guide'] }
    const session = (id: string, host?: string, more = {}) => ({
        id, name: id, cwd: '/shop', type: 'regular', cliToolName: 'claude',
        ...(host ? { remote: { via: 'daemon', host, hostOwned: true } } : {}), ...more
    })
    const sessions = [
        session('here'), session('shown', 'mini'), session('other', 'desk'),
        session('background', 'mini', { hidden: true }), session('away', 'mini', { putAway: true }),
        session('outgoing', 'mini', { remote: { via: 'daemon', host: 'mini' } }),
        session('terminal', 'mini', { cliToolName: undefined }), session('retry', 'mini')
    ]
    const data = { settings, folders: [], sessionFolders: [], workspaces: [{ id: 'w', name: 'Shop', path: '/shop', sessions, createdAt: 1 }] }
    const bot = (name: string, sessionId: string | null): RemoteBotView => ({ name, sessionId, needsYou: 2, openItems: 5 })
    const host = (hostId: string, hostName: string, bots: RemoteBotView[], problem: string | null = null): RemoteBotHost => ({
        hostId, hostName, host: hostName.toLowerCase(), bots, problem
    })
    const hosts = apiOff ? ['Mini', 'Studio'].map(name => ({ ...host(name, name, [], 'API off'), apiOff: true })) : [
        host('h1', 'Mini', [
            { ...bot('guide', 'shown'), displayName: 'Tour Guide', picture: 'private-picture' },
            bot('sleeping', null), bot('missing', 'unknown'), bot('wrong', 'other'), bot('local', 'here'),
            bot('hidden', 'background'), bot('away', 'away'), bot('outgoing', 'outgoing'), bot('terminal', 'terminal'), bot('retry', 'retry')
        ]),
        host('h2', 'Desk', [bot('guide', 'other')]),
        host('h3', 'Hidden', [bot('guide', null)], 'private problem'),
        host('h4', 'Studio', [bot('guide', 'shown')], 'private problem'),
        host('h5', 'Laptop', [], 'private problem'),
        host('h7', 'Empty', [])
    ]
    let reads = 0
    const phone = setupPhone({
        store: { get: (key: keyof typeof data) => data[key], set: () => undefined }, userDataDir: dir, staticDir: dir,
        mask: {}, broadcast: () => undefined, recentSessions: () => [], sidebarSessionOrder: () => null,
        sessionRelations: () => [], toldByApprovalAlerts: () => false, screenStatus: { states: () => [], follow: () => () => undefined },
        terminals: { hasTerminal: () => true }, mirror: { hasExited: () => false }, eventLog: {}, conversation: { onQueueChange: () => undefined },
        bots: {
            homes: () => [{ name: 'guide', home: '/bots/guide', homeWorkspacePaths: [] }], checklists: () => [],
            open: async (name: string) => ({ sessionId: 'local-' + name, status: 'live' })
        },
        remoteState: (id: string) => id === 'retry' ? 'waiting' : 'connected',
        remoteBots: () => { reads++; return hosts }
    } as never)
    const api = (phone.server as unknown as { deps: PhoneApiDeps }).deps
    const get = async (query = '?remoteBots=1', role: 'drive' | 'watch' = 'drive', site = 'same-origin') => {
        let body = ''
        const res = { statusCode: 200, writeHead(status: number) { this.statusCode = status }, setHeader: () => undefined, end: (value: unknown) => { body = String(value) } }
        const deps = { ...api, access: { role }, stillAllowed: () => true } as PhoneApiDeps
        await handlePhoneApi({ method: 'GET', headers: { 'sec-fetch-site': site } } as http.IncomingMessage, res as unknown as http.ServerResponse, new URL(PHONE_API.sessions + query, 'http://localhost'), deps)
        return { status: res.statusCode, body: JSON.parse(body) }
    }
    return { settings, get, reads: () => reads, open: api.openBot! }
}

test('T1788 only an explicit sessions list from the page reads remote bots while Show Bots is on', async () => {
    const phone = phoneList()
    expect((await phone.get('')).body.remoteBots).toBeUndefined()
    expect((await phone.get('?remoteBots=0')).body.remoteBots).toBeUndefined()
    expect((await phone.get('?remoteBots=1', 'watch', 'cross-site')).status).toBe(403)
    phone.settings.showBots = false
    const { body } = await phone.get()
    expect(body.bots).toBeUndefined()
    expect(body.remoteBots).toBeUndefined()
    expect(body.remoteBotProblems).toBeUndefined()
    expect(phone.reads()).toBe(0)
})

test('T1788 two hosts share the connected Mac’s API-off notice', async () => {
    const { body } = await phoneList(true).get()
    expect(body.remoteBotsApiOff).toBe(true)
    expect(body.remoteBotProblems).toBeUndefined()
    expect(body.remoteBots).toBeUndefined()
})

test('T1788 both roles see the right Mac, only its visible host session opens, and local bot actions stay local', async () => {
    const phone = phoneList()
    for (const role of ['drive', 'watch'] as const) {
        const { status, body } = await phone.get('?remoteBots=1', role)
        expect(status).toBe(200)
        expect(body.bots).toEqual([expect.objectContaining({ name: 'guide', sessionId: null })])
        expect(body.remoteBots).toHaveLength(11)
        expect(body.remoteBots[0]).toMatchObject({ hostId: 'h1', hostName: 'Mini', name: 'guide', displayName: 'Tour Guide', sessionId: 'shown', needsYou: 2, todo: 3 })
        expect(body.remoteBots[0]).not.toHaveProperty('host')
        expect(body.remoteBots[1]).toMatchObject({ name: 'sleeping', sessionId: null, unavailable: 'asleep' })
        for (const row of body.remoteBots.slice(2, 9)) expect(row).toMatchObject({ sessionId: null, unavailable: 'not_shown' })
        expect(body.remoteBots[9]).toMatchObject({ name: 'retry', sessionId: null, unavailable: 'offline' })
        expect(body.remoteBots[10]).toMatchObject({ hostId: 'h4', name: 'guide', sessionId: null, unavailable: 'offline' })
        expect(body.remoteBotProblems).toEqual([{ hostId: 'h5', hostName: 'Laptop', reason: 'offline' }])
        expect(JSON.stringify(body)).not.toContain('private')
    }
    expect(await phone.open('guide')).toEqual({ status: 'live', sessionId: 'local-guide' })
    expect(await phone.open('h1/guide')).toMatchObject({ refused: { code: 'unknown_bot' } })
    expect(await phone.open('sleeping')).toMatchObject({ refused: { code: 'unknown_bot' } })
    expect(phone.reads()).toBe(2)
})
