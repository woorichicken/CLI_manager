import { expect, test } from '@playwright/test'
import fs from 'fs'
import type http from 'http'
import Module from 'module'
import os from 'os'
import path from 'path'
import type { PhoneApiDeps } from '../../src/main/phone/phoneApi'
import { PHONE_API, type PhoneSessionsResponse } from '../../src/shared/phone'
import { catalogRowState, readHostCatalogRows, type HostCatalogRow } from '../../src/shared/hostCatalog'
import { HostCatalog } from '../../src/main/HostCatalog'
import { CatalogNet, sessionRows } from './fixtures/host-catalog-net'

/** T2132 — «its subagents run» on its way to another Mac and to a phone, beside a state that stays as it was judged. */

const catalogOf = (net: CatalogNet, name: string): HostCatalog => net.macs.get(name)!.catalog as unknown as HostCatalog
const rowOf = (net: CatalogNet, mac: string, id: string): HostCatalogRow | undefined => catalogOf(net, mac).state().hosts.flatMap((host) => host.rows).find((row) => row.id === id)

async function twoMacs() {
    const net = new CatalogNet()
    const [first] = sessionRows('b', 1)
    const resting: HostCatalogRow = { ...first, state: 'idle' }
    net.add('A')
    const b = net.add('B', { rows: [resting] })
    net.link('A', 'B')
    const say = async (rows: HostCatalogRow[]): Promise<void> => {
        b.rows = rows
        net.now += 10_000
        await net.macs.get('A')!.catalog.tick()
    }
    return { net, b, resting, say }
}

test('T2132 another Mac hears that subagents run and that they stopped, though nothing else of the session changed', async () => {
    const { net, resting, say } = await twoMacs()
    await say([resting])
    expect(catalogOf(net, 'A').agentsRun(resting.id)).toBe(false)
    expect(catalogRowState(rowOf(net, 'A', resting.id)!).state).toBe('idle')
    await say([{ ...resting, agentsRun: true }])
    expect(catalogOf(net, 'A').agentsRun(resting.id)).toBe(true)
    expect(catalogRowState(rowOf(net, 'A', resting.id)!)).toEqual({ state: 'working', words: 'Working' })
    await say([resting])
    expect(catalogOf(net, 'A').agentsRun(resting.id)).toBe(false)
    expect(rowOf(net, 'A', resting.id)).not.toHaveProperty('agentsRun')
    await say([{ ...resting, agentsRun: true }])
    await say([])
    expect(catalogOf(net, 'A').agentsRun(resting.id)).toBe(false)
    net.close()
})

for (const [how, away] of [['cannot be reached', { down: true }], ['only runs its daemon, its app quit', { appClosed: true }]] as const) {
    test(`T2132 a Mac that ${how} is not taken at its last word, until it answers again`, async () => {
        const { net, b, resting, say } = await twoMacs()
        const marked = [{ ...resting, agentsRun: true as const }]
        const says = (): boolean => catalogOf(net, 'A').agentsRun(resting.id)
        for (let time = 0; time < 3; time++) {
            for (let look = 0; look < 4; look++) {
                await say(marked)
                expect(says()).toBe(true)
            }
            Object.assign(b, away)
            for (let look = 0; look < 6; look++) {
                await say(marked)
                expect(says(), 'not from one look to the next either').toBe(false)
            }
            expect(rowOf(net, 'A', resting.id), 'the row stays as it was').toMatchObject({ agentsRun: true })
            Object.assign(b, { down: false, appClosed: false })
        }
        // no window showing: it is asked every five minutes, and its answer holds between two looks
        await say(marked)
        for (let second = 0; second < 280; second += 20) {
            net.now += 20_000
            expect(says()).toBe(true)
        }
        net.close()
    })
}

test('T2132 a Mac that went back to an older app is not taken at its last word, until it runs this one again', async () => {
    const { net, b, resting, say } = await twoMacs()
    const says = (): boolean => catalogOf(net, 'A').agentsRun(resting.id)
    await say([{ ...resting, agentsRun: true }])
    expect(says()).toBe(true)
    // an older app knows the list of sessions only, and nothing of agents
    Object.defineProperty(b.catalog, 'answer', { value: undefined, configurable: true })
    for (let look = 0; look < 6; look++) {
        await say([resting])
        expect(says()).toBe(false)
        expect(catalogRowState(rowOf(net, 'A', resting.id)!).state).toBe('idle')
    }
    Reflect.deleteProperty(b.catalog, 'answer')
    await say([{ ...resting, agentsRun: true }])
    expect(says()).toBe(true)
    await say([resting])
    expect(says()).toBe(false)
    net.close()
})

/** 1.72.0 answers the same exchange, knows nothing of agents, and keeps a row it reads back without the mark at the version it had. */
class Version172 extends HostCatalog {
    answer(body: unknown): ReturnType<HostCatalog['answer']> {
        const { tellsAgents: _, ...answer } = super.answer(body) as ReturnType<HostCatalog['answer']> & { tellsAgents?: true }
        return answer
    }
}

test('T2132 a Mac put back to 1.72.0 is not taken at its last word, though its session stays as it was', async () => {
    const { net, b, resting, say } = await twoMacs()
    const marked = [{ ...resting, agentsRun: true as const }]
    const shown = (): unknown[] => [catalogOf(net, 'A').agentsRun(resting.id), catalogRowState(rowOf(net, 'A', resting.id)!).state]
    await say(marked)
    await say(marked)
    expect(shown()).toEqual([true, 'working'])

    b.source = Version172
    b.rows = [resting]
    net.restart('B')
    net.restart('B', { restore: net.snapshot('B').replaceAll(/,"agentsRun":true/g, '') })
    for (let look = 0; look < 4; look++) {
        await say([resting])
        expect(shown()).toEqual([false, 'idle'])
    }
    net.restart('A')
    await say([resting])
    expect(shown(), 'nor after this Mac started again').toEqual([false, 'idle'])

    b.source = undefined
    b.rows = marked
    net.restart('B')
    await say(marked)
    expect(shown(), 'this version again').toEqual([true, 'working'])
    net.close()
})

test('T2132 a Mac does not take its own rows for another Mac\'s word', async () => {
    const { net, resting, say } = await twoMacs()
    await say([{ ...resting, agentsRun: true }])
    expect(catalogOf(net, 'B').agentsRun(resting.id)).toBe(false)
    net.close()
})

test('T2132 a question and an ended session go before the mark; an odd value is no mark', () => {
    const [row] = sessionRows('x', 1)
    const marked: HostCatalogRow = { ...row, state: 'idle', agentsRun: true }
    expect(catalogRowState({ ...marked, awaitingInput: true }).state).toBe('waiting')
    expect(catalogRowState({ ...marked, state: 'exited' }).state).toBe('exited')
    expect(catalogRowState({ ...marked, state: 'starting' }).state).toBe('starting')
    for (const value of ['yes', 1, null, false]) expect(readHostCatalogRows([{ ...row, agentsRun: value }])[0]).not.toHaveProperty('agentsRun')
    expect(readHostCatalogRows([marked])).toEqual([marked])
})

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

async function phoneList(running: string[] | null): Promise<PhoneSessionsResponse> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2132-phone-'))
    try {
        const session = (id: string, more = {}) => ({ id, name: id, cwd: '/shop', type: 'regular', cliToolName: 'claude', ...more })
        const data: Record<string, unknown> = {
            settings: { showBots: true }, folders: [], sessionFolders: [],
            workspaces: [
                { id: 'w', name: 'Shop', path: '/shop', createdAt: 1, sessions: [session('done'), session('idle'), session('asks'), session('failed'), session('gone')] },
                { id: 'b', name: 'guide', path: '/bots/guide', createdAt: 1, sessions: [session('bot', { bot: 'guide' })] }
            ]
        }
        const phone = setupPhone({
            store: { get: (key: string) => data[key], set: () => undefined }, userDataDir: dir, staticDir: dir,
            mask: {}, broadcast: () => undefined, recentSessions: () => [], sidebarSessionOrder: () => null, sessionRelations: () => [], toldByApprovalAlerts: () => false,
            screenStatus: {
                states: () => [{ sessionId: 'done', state: 'done' }, { sessionId: 'bot', state: 'done' }, { sessionId: 'asks', state: 'waiting' }, { sessionId: 'failed', state: 'error' }],
                follow: () => () => undefined, ...(running ? { agentsRun: (id: string) => running.includes(id) } : {})
            },
            terminals: { hasTerminal: () => true }, mirror: { hasExited: (id: string) => id === 'gone' }, eventLog: {}, conversation: { onQueueChange: () => undefined },
            bots: { homes: () => [{ name: 'guide', home: '/bots/guide', homeWorkspacePaths: ['/bots/guide'] }], checklists: () => [], open: async () => ({ sessionId: 'bot', status: 'live' }) },
            remoteState: () => undefined, remoteBots: () => []
        } as never)
        let body = ''
        const res = { statusCode: 200, writeHead: () => undefined, setHeader: () => undefined, end: (value: unknown) => { body = String(value) } }
        const deps = { ...(phone.server as unknown as { deps: PhoneApiDeps }).deps, access: { role: 'drive' }, stillAllowed: () => true } as PhoneApiDeps
        await handlePhoneApi({ method: 'GET', headers: { 'sec-fetch-site': 'same-origin' } } as http.IncomingMessage, res as unknown as http.ServerResponse, new URL(PHONE_API.sessions, 'http://localhost'), deps)
        return JSON.parse(body) as PhoneSessionsResponse
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
}

test('T2132 the phone\'s list says it beside the state an alert goes by, and draws a bot\'s row at work', async () => {
    const plain = await phoneList(null)
    const marked = await phoneList(['done', 'idle', 'asks', 'failed', 'gone', 'bot'])
    expect(marked.sessions.map(({ id, state }) => [id, state])).toEqual(plain.sessions.map(({ id, state }) => [id, state]))
    expect(marked.sessions.every((session) => session.agentsRun)).toBe(true)
    expect(plain.sessions.some((session) => 'agentsRun' in session)).toBe(false)
    expect(plain.bots?.map((bot) => bot.state)).toEqual(['done'])
    expect(marked.bots?.map((bot) => bot.state)).toEqual(['working'])
    expect(await phoneList([])).toEqual(plain)
})
