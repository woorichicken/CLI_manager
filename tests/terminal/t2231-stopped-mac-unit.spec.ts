import { expect, test } from '@playwright/test'
import fs from 'fs'
import net from 'net'
import path from 'path'
import { InboxStore } from '../../src/main/InboxStore'
import { RemoteApiError, RemoteControlApi } from '../../src/main/RemoteControlApi'
import { SharedWorkRows, type SharedWorkSources } from '../../src/main/sharedWorkRows'
import { STOPPED_FOR_MS, StoppedMacs } from '../../src/main/stoppedMacs'
import { ABOUT_THIS_MAC, aboutMac } from '../../src/shared/sharedInbox'
import { CatalogNet } from './fixtures/host-catalog-net'
import { sandbox } from './fixtures/fake-ssh-host'

/** T2231 — the app on another Mac went away: said once in this Mac's Inbox, and only when that is what happened. No Electron. */

const MINI = { id: 'mac-mini', name: 'Mini' }

function watch({ enabled = true } = {}) {
    let now = 0
    const said: string[] = []
    const macs = new StoppedMacs({ enabled: () => enabled, tell: (mac) => said.push(`+${mac.name}`), takeBack: (id) => said.push(`-${id}`), now: () => now })
    return { macs, said, after: (ms: number) => { now += ms } }
}

test('T2231 said once after some minutes, taken back by the next answer, and said again the next time', () => {
    const { macs, said, after } = watch()
    macs.saw(MINI, 'answers')
    said.length = 0
    macs.saw(MINI, 'stopped')
    after(STOPPED_FOR_MS - 1)
    macs.saw(MINI, 'stopped')
    expect(said).toEqual([])
    after(1)
    macs.saw(MINI, 'stopped')
    macs.saw(MINI, 'stopped')
    expect(said).toEqual(['+Mini'])
    macs.saw(MINI, 'answers')
    macs.saw(MINI, 'answers')
    expect(said).toEqual(['+Mini', '-mac-mini'])
    macs.saw(MINI, 'stopped')
    after(STOPPED_FOR_MS)
    macs.saw(MINI, 'stopped')
    expect(said).toEqual(['+Mini', '-mac-mini', '+Mini'])
})

test('T2231 not for a Mac that cannot be reached, one that restarted, one never heard from, or with the switch off', () => {
    const asleep = watch()
    asleep.macs.saw(MINI, 'answers')
    for (let i = 0; i < 20; i++) {
        asleep.after(60_000)
        asleep.macs.saw(MINI, 'unknown')
    }
    expect(asleep.said).toEqual(['-mac-mini'])

    const restarted = watch()
    restarted.macs.saw(MINI, 'answers')
    restarted.macs.saw(MINI, 'stopped')
    restarted.after(60_000)
    restarted.macs.saw(MINI, 'answers')
    restarted.after(STOPPED_FOR_MS)
    restarted.macs.saw(MINI, 'stopped')
    expect(restarted.said).toEqual(['-mac-mini'])

    for (const quiet of [watch(), watch({ enabled: false })]) {
        quiet.macs.saw(MINI, 'stopped')
        quiet.after(STOPPED_FOR_MS)
        quiet.macs.saw(MINI, 'stopped')
        expect(quiet.said).toEqual([])
    }
    const off = watch({ enabled: false })
    off.macs.saw(MINI, 'answers')
    off.macs.saw(MINI, 'stopped')
    off.after(STOPPED_FOR_MS)
    off.macs.saw(MINI, 'stopped')
    expect(off.said).toEqual(['-mac-mini'])
})

test('T2231 over ssh: an app that went away is told from one that was quit and from a Mac that does not answer', async () => {
    const box = sandbox({ tmux: false, apiForward: true })
    try {
        const taken = net.createServer().listen(0, '127.0.0.1')
        await new Promise((resolve) => taken.once('listening', resolve))
        const { port } = taken.address() as net.AddressInfo
        await new Promise((resolve) => taken.close(resolve))
        const discovery = path.join(box.home, '.climanager', 'control-api.json')
        fs.mkdirSync(path.dirname(discovery), { recursive: true })
        fs.writeFileSync(discovery, JSON.stringify({ url: `http://127.0.0.1:${port}`, port, token: 'a'.repeat(64) }))
        const api = new RemoteControlApi({ sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'control'), thisMac: 'Book', killGraceMs: 300 })
        const failure = (): Promise<RemoteApiError> => api.forward('mini', 'Mini', { method: 'GET', path: '/v1/health', client: 't2231' }).then(() => { throw new Error('answered') }, (error) => error)

        expect(await failure()).toMatchObject({ code: 'remote_api_off', appStopped: true })
        fs.writeFileSync(path.join(box.root, 'fail-hosts'), 'mini\n')
        expect(await failure()).toMatchObject({ code: 'ssh_failed', appStopped: false })
        fs.rmSync(path.join(box.root, 'fail-hosts'))
        fs.rmSync(discovery)
        expect(await failure()).toMatchObject({ code: 'remote_api_off', appStopped: false })
    } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})

test('T2231 the look at the other Macs tells which Mac, and a Mac taken out of the list goes', async () => {
    const macs = new CatalogNet()
    const looks: string[] = []
    macs.extras = (mac) => (mac.name === 'book' ? { onAppLook: ({ id }, look) => looks.push(`${id} ${look}`) } : {})
    const book = macs.add('book')
    const mini = macs.add('mini')
    macs.link('book', 'mini')
    const exchange = macs.exchange.bind(macs)
    let failing: Error | null = null
    macs.exchange = (...call) => (failing ? Promise.reject(failing) : exchange(...call))
    const look = async (error: Error | null): Promise<string[]> => {
        failing = error
        looks.length = 0
        macs.now += 10_000
        await book.catalog.tick()
        return [...looks]
    }
    const id = mini.catalog.macId
    expect(await look(null)).toEqual([`${id} answers`])
    expect(await look(new RemoteApiError(409, 'remote_api_off', 'gone', undefined, false, true))).toEqual([`${id} stopped`])
    expect(await look(new RemoteApiError(502, 'ssh_failed', 'asleep'))).toEqual([`${id} unknown`])
    book.hosts = []
    expect(await look(null)).toEqual([`${id} gone`])
})

test('T2231 a request about a Mac has no session, survives a start, and only the one about this Mac goes to the others', () => {
    const kept = new Map<string, unknown>()
    const inbox = new InboxStore({ get: (key: string) => kept.get(key), set: (key: string, value: unknown) => void kept.set(key, value) } as never)
    inbox.add({ sessionId: aboutMac('mac-mini'), macName: 'Mini', kind: 'other', text: 'Mini stopped', client: 'app' }, 1)
    inbox.add({ sessionId: ABOUT_THIS_MAC, macName: 'Book', kind: 'other', text: 'Book was logged out', client: 'app' }, 2)
    inbox.add({ sessionId: 's-gone', kind: 'review', text: 'Look', client: 'clim' }, 3)
    inbox.prune(new Set(), 4)
    expect(inbox.list().map((r) => r.macName)).toEqual(['Book', 'Mini'])

    const none = { workspaces: new Map(), sessions: new Map() }
    const sources: SharedWorkSources = { crons: () => [], checklists: () => [], loops: () => ({ projects: [], sessions: [] }) as never, loopRunning: () => false, inbox: () => inbox.list(), names: () => none, homeDir: '/Users/me', mask: (text) => text } as SharedWorkSources
    const shared = new SharedWorkRows(sources).rows(5).filter((item) => item.kind === 'inbox')
    expect(shared).toMatchObject([{ sessionId: ABOUT_THIS_MAC, sessionName: 'Book', text: 'Book was logged out' }])

    inbox.forget(aboutMac('mac-mini'))
    expect(inbox.list().map((r) => r.macName)).toEqual(['Book'])
})
