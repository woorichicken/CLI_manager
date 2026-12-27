import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import Module from 'module'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { commandTransport } from '../../src/main/ptyDaemon/remoteTransport'
import { CLISessionTracker } from '../../src/main/CLISessionTracker'
import { APP_ROOT, fakeAgentShell } from './helpers'

/** T1587 — quitting while the terminal host is silent (decision 0023): the built host, stopped with SIGSTOP; no app. */

type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const loading = Module as unknown as { _load: Loader }
const realLoad = loading._load
loading._load = function (request, parent, isMain) {
    if (request === 'node-pty') return {}
    if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
    return realLoad.call(this, request, parent, isMain)
}
for (const key of Object.keys(require.cache)) if (/src[\\/]main[\\/]TerminalManager\.ts$/.test(key)) delete require.cache[key]
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
loading._load = realLoad

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

type Manager = InstanceType<typeof TerminalManager>

test.describe('T1587 what is not in yet when the app quits', () => {
    let userData: string
    let host: number
    const clients: PtyDaemonClient[] = []
    const before = process.env.CLIMANGER_TEST_USERDATA
    let envBefore: Record<string, string | undefined> = {}

    /** An app's terminals on this folder's host. */
    const openApp = (reader?: () => Promise<'prompt'>): { terminals: Manager; client: PtyDaemonClient } => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const client = new PtyDaemonClient(ptyDaemonPaths(userData), { execPath: require('electron') as unknown as string, entry: path.join(APP_ROOT, 'out/main/ptyDaemon.js') })
        clients.push(client)
        const terminals = reader ? new TerminalManager(new CLISessionTracker(), reader) : new TerminalManager()
        terminals.setPtyDaemon(client, { spawnNew: true })
        return { terminals, client }
    }

    test.beforeEach(() => {
        userData = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t1587-'))
        process.env.CLIMANGER_TEST_USERDATA = userData
    })
    test.afterEach(async () => {
        for (const [name, value] of Object.entries(envBefore)) {
            if (value === undefined) delete process.env[name]
            else process.env[name] = value
        }
        envBefore = {}
        if (before === undefined) delete process.env.CLIMANGER_TEST_USERDATA
        else process.env.CLIMANGER_TEST_USERDATA = before
        try { process.kill(host, 'SIGCONT') } catch { /* gone */ }
        const last = clients[clients.length - 1]
        await last?.shutdown()
        for (const client of clients.splice(0)) client.disconnect()
        try { process.kill(host, 'SIGKILL') } catch { /* gone */ }
        fs.rmSync(userData, { recursive: true, force: true })
    })

    const quietly = (starting: Promise<unknown>): void => void starting.catch(() => undefined)

    test('a shell the host was asked for, and one without its start command, are not in yet; a quit all the same ends neither', async () => {
        test.setTimeout(60_000)
        const first = openApp()
        await first.terminals.startUnseen('bare', os.tmpdir())
        host = first.client.daemon!.pid
        const [bare] = (await first.client.list())!
        expect(first.terminals.startsNotIn([])).toEqual([])
        expect(first.terminals.startsNotIn(['bare'])).toEqual(['bare'])
        process.kill(host, 'SIGSTOP')
        quietly(first.terminals.startUnseen('late', os.tmpdir()))
        await sleep(200)
        expect(first.terminals.startsNotIn([])).toEqual(['late'])
        const asked = await first.terminals.sessionsHostKeeps()
        expect([asked.answers, asked.ids.sort()]).toEqual([false, ['bare', 'late']])
        await first.terminals.killAll({ keepDaemonPtys: true })
        process.kill(host, 'SIGCONT')

        const second = openApp()
        for (const id of ['bare', 'late']) expect(await second.terminals.startUnseen(id, os.tmpdir()), `${id} is taken over`).toBe(true)
        expect((await second.client.list())!.find((row) => row.id === 'bare')!.gen).toBe(bare.gen)
        second.terminals.writeInput('bare', 'x', 'direct')
        expect(second.terminals.startsNotIn(['bare']), 'a key is not its start command').toEqual(['bare'])
    })

    test('a host that stopped reading has not taken in a long paste, and has once it reads again', async () => {
        const { terminals, client } = openApp()
        await terminals.startUnseen('s', os.tmpdir())
        host = client.daemon!.pid
        await expect.poll(() => terminals.hostsBehind()).toEqual([])
        process.kill(host, 'SIGSTOP')
        terminals.writeInput('s', 'x'.repeat(2_000), 'direct')
        await sleep(200)
        expect(terminals.hostsBehind(), 'the system holds a short one for it').toEqual([])
        terminals.writeInput('s', 'x'.repeat(9_000), 'direct')
        await sleep(200)
        expect(terminals.hostsBehind()).toEqual([''])
        process.kill(host, 'SIGCONT')
        await expect.poll(() => terminals.hostsBehind()).toEqual([])
    })

    const onAnotherMac = async (): Promise<{ terminals: Manager; bridge: number }> => {
        const { client } = openApp()
        await client.ensure()
        host = client.daemon!.pid
        const pidFile = path.join(userData, 'bridge-pid')
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const bridge = [require('electron') as unknown as string, path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js'), userData]
        const transport = commandTransport('sh', ['-c', `echo $$ > '${pidFile}'; ELECTRON_RUN_AS_NODE=1 exec "$0" "$1" --user-data "$2"`, ...bridge], 'mini')
        const far = new PtyDaemonClient(ptyDaemonPaths(path.join(userData, 'unused')), { execPath: '/nonexistent', entry: '/nonexistent' }, { transport })
        clients.unshift(far)
        const terminals = new TerminalManager()
        terminals.setRemoteDaemons({ route: () => ({ target: 'mini', cwd: '~', meta: { name: 'there', from: 'MacBook' } }), client: () => far })
        await terminals.startUnseen('there', os.tmpdir())
        return { terminals, bridge: Number(fs.readFileSync(pidFile, 'utf8')) }
    }

    test('the same for another Mac\'s host, by its name', async () => {
        const { terminals, bridge: pid } = await onAnotherMac()
        expect(terminals.hostsBehind()).toEqual([])
        process.kill(pid, 'SIGSTOP')
        terminals.writeInput('there', 'x'.repeat(400_000), 'direct')
        await sleep(200)
        expect(terminals.hostsBehind()).toEqual(['mini'])
        process.kill(pid, 'SIGCONT')
        await expect.poll(() => terminals.hostsBehind()).toEqual([])
        expect(terminals.typedNotIn({ since: 0, host: null })).toEqual([])
    })

    test('what was on its way to another Mac when the connection ended is lost, not in', async () => {
        const { terminals, bridge } = await onAnotherMac()
        const watch = terminals.hostLink()
        terminals.writeInput('there', 'echo in\r', 'direct')
        await sleep(300)
        process.kill(bridge, 'SIGSTOP')
        terminals.writeInput('there', 'x'.repeat(400_000), 'direct')
        await sleep(200)
        expect(terminals.typedNotIn(watch)).toEqual([])
        process.kill(bridge, 'SIGKILL')
        await expect.poll(() => terminals.hostsBehind()).toEqual([])
        expect(terminals.typedNotIn(watch)).toEqual(['there'])
        expect(terminals.typedNotIn(terminals.hostLink()), 'the next quit').toEqual([])
    })

    for (const [comes, away] of [['back before they are looked at', 0], ['back too late for them', 1_500]] as const) {
        test(`the connection is lost while typed words wait, and ${comes}: ${away ? 'they are not taken for typed' : 'they go in'}`, async () => {
            test.setTimeout(60_000)
            const file = path.join(userData, 'and-this')
            const { env } = fakeAgentShell(userData)
            for (const [name, value] of Object.entries(env)) {
                envBefore[name] = process.env[name]
                process.env[name] = value
            }
            const { terminals, client } = openApp(() => new Promise((resolve) => setTimeout(resolve, 600, 'prompt')))
            await terminals.startUnseen('typed', os.tmpdir())
            host = client.daemon!.pid
            const watch = terminals.hostLink()
            expect(terminals.typedNotIn(watch)).toEqual([])
            for (const data of [...'claude', '\r', `touch '${file}'\r`]) terminals.writeInput('typed', data, 'direct')
            expect(terminals.typedNotIn(watch), 'they wait to hear what reads them').toEqual(['typed'])
            const inside = client as unknown as { socket: { destroy(): void }; connectExisting: () => Promise<void> }
            const connect = inside.connectExisting.bind(client)
            const backAt = performance.now() + away
            inside.connectExisting = async () => {
                if (performance.now() < backAt) throw new Error('not yet')
                return connect()
            }
            inside.socket.destroy()
            await expect.poll(() => terminals.lostHostSince(watch), { intervals: [5] }).toBe(true)
            await expect.poll(() => terminals.lostHostSince(watch), { timeout: 10_000, message: 'it is back' }).toBe(false)
            await sleep(1_500)
            expect(terminals.typedNotIn(watch)).toEqual(away ? ['typed'] : [])
            if (away) expect(fs.existsSync(file)).toBe(false)
            else await expect.poll(() => fs.existsSync(file), { timeout: 15_000, message: 'a busy Mac runs it later' }).toBe(true)
            expect(terminals.typedNotIn(terminals.hostLink()), 'the next quit').toEqual([])
        })
    }
})
