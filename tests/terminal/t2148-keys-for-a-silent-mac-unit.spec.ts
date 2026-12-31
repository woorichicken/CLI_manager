import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { Duplex } from 'stream'
import { PtyDaemonClient, ptyDaemonPaths, type PtyDaemonTransport } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { commandTransport } from '../../src/main/ptyDaemon/remoteTransport'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TerminalManager } from './fixtures/terminal-manager'
import { APP_ROOT } from './helpers'

/**
 * T2148 — What a person types into another Mac's session while that Mac does not answer is not sent, so it does not run
 * later. A real terminal daemon and bridge, with a pipe that can stop both ways and then deliver all it held, as a network does.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const HOST = 'other-mac'
const NOT_SENT = /Not sent — the terminal host is not answering/g
const REQUEST_TIMEOUT_MS = 10_000

class Network {
    private stopped = false
    private held: (() => void)[] = []

    private pass(deliver: () => void): void {
        if (this.stopped) this.held.push(deliver)
        else deliver()
    }

    wrap(inner: Duplex): Duplex {
        const outer = new Duplex({
            read() {},
            write: (chunk, _encoding, done) => { this.pass(() => inner.write(chunk)); done() },
            destroy: (error, done) => { inner.destroy(); done(error) }
        })
        inner.on('data', (chunk) => this.pass(() => outer.push(chunk)))
        inner.on('error', () => outer.destroy())
        inner.on('close', () => { if (!outer.destroyed) outer.destroy() })
        return outer
    }

    stop(): void { this.stopped = true }
    resume(): void {
        this.stopped = false
        for (const deliver of this.held.splice(0)) deliver()
    }
}

const temps: string[] = []
const clients: PtyDaemonClient[] = []
const daemons: number[] = []
const temp = (): string => {
    temps.push(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2148-')))
    return temps.at(-1)!
}
test.afterEach(() => {
    for (const client of clients.splice(0)) client.disconnect()
    for (const pid of daemons.splice(0)) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
})

async function shownFromAnotherMac(): Promise<{
    network: Network
    verdict: { isUnreachable: boolean; asked: number }
    type: (data: string, source?: 'control' | 'startup') => boolean
    screen: () => Promise<string>
    askUnanswered: () => Promise<void>
    client: PtyDaemonClient
    home: string
    manager: InstanceType<typeof TerminalManager>
}> {
    const userData = temp()
    const home = temp()
    const saved = process.env.CLIMANGER_TEST_USERDATA
    process.env.CLIMANGER_TEST_USERDATA = userData
    const host = new PtyDaemonClient(ptyDaemonPaths(userData), { execPath: electronBinary, entry: path.join(APP_ROOT, 'out/main/ptyDaemon.js') })
    clients.push(host)
    try {
        await host.ensure()
    } finally {
        if (saved === undefined) delete process.env.CLIMANGER_TEST_USERDATA
        else process.env.CLIMANGER_TEST_USERDATA = saved
    }
    daemons.push(host.daemon!.pid)
    const network = new Network()
    const bridge = commandTransport('sh', ['-c', 'ELECTRON_RUN_AS_NODE=1 exec "$0" "$1" --user-data "$2"', electronBinary, path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js'), userData], HOST, { ...process.env, HOME: home, SHELL: '/bin/sh' })
    const transport: PtyDaemonTransport = { describe: bridge.describe, open: () => network.wrap(bridge.open()) }
    const client = new PtyDaemonClient(ptyDaemonPaths(temp()), { execPath: '/nonexistent', entry: '/nonexistent' }, { transport })
    clients.push(client)
    const verdict = { isUnreachable: false, asked: 0 }
    const manager = new TerminalManager()
    const mirror = new TerminalMirror(manager)
    manager.setHistoryProvider({
        prepare: async () => undefined,
        snapshot: async () => null,
        clear: () => undefined,
        adopt: (id, copy) => mirror.adopt(id, { cols: copy.cols, rows: copy.rows }, copy.data, copy.title ?? null)
    })
    manager.setRemoteDaemons({
        route: () => ({ target: HOST, cwd: '~', meta: { name: 'Export', from: 'This Mac' } }),
        client: () => client,
        unreachable: () => { verdict.asked++; return verdict.isUnreachable }
    })
    await (manager as unknown as { attachView(id: string, cwd: string, cols: number, rows: number): Promise<unknown> }).attachView('s', '~', 90, 24)
    const screen = async (): Promise<string> => { await mirror.flush('s'); return (await mirror.logicalTail('s', 200)).join('\n') }
    const type = (data: string, source?: 'control' | 'startup'): boolean => manager.writeInput('s', data, source)
    await expect.poll(async () => { type('echo READY-$((1+1))\r'); return screen() }, { timeout: 15_000 }).toContain('READY-2')
    const askUnanswered = async (): Promise<void> => {
        const real = globalThis.setTimeout
        globalThis.setTimeout = ((run: () => void, ms = 0) => real(run, ms === REQUEST_TIMEOUT_MS ? 200 : ms)) as typeof setTimeout
        try {
            const asked = client.list()
            await new Promise((resolve) => real(resolve, 20))
            globalThis.setTimeout = real
            expect(await asked).toBeNull()
        } finally {
            globalThis.setTimeout = real
        }
    }
    return { network, verdict, type, screen, askUnanswered, client, home, manager }
}

test('T2148 what is typed while the Mac does not answer never runs, is said once, and typing works again at once', async () => {
    const { network, verdict, type, screen, askUnanswered, home } = await shownFromAnotherMac()
    network.stop()
    await askUnanswered()
    verdict.isUnreachable = true
    for (const key of 'touch LATE-KEYS') expect(type(key)).toBe(false)
    expect(type('\r')).toBe(false)
    expect(type('\x1b[200~touch LATE-PASTE\ntouch LATE-PASTE-2\x1b[201~\r')).toBe(false)
    expect(type('한글')).toBe(false)
    expect((await screen()).match(NOT_SENT)).toHaveLength(1)

    network.resume()
    await expect.poll(async () => { type('echo BACK-$((2+2))\r'); return screen() }, { timeout: 5_000, intervals: [20] }).toContain('BACK-4')
    expect(verdict.isUnreachable, 'the last look still says it does not answer').toBe(true)
    await expect.poll(async () => (await screen()).match(NOT_SENT)).toBeNull()
    expect(fs.readdirSync(home).filter((name) => name.startsWith('LATE'))).toEqual([])
    expect(await screen()).not.toContain('한글')
})

test('T2148 a second silence is said again', async () => {
    const { network, verdict, type, screen, askUnanswered } = await shownFromAnotherMac()
    verdict.isUnreachable = true
    for (let round = 0; round < 2; round++) {
        network.stop()
        await askUnanswered()
        expect(type('x')).toBe(false)
        expect((await screen()).match(NOT_SENT)).toHaveLength(1)
        network.resume()
        await expect.poll(async () => (await screen()).match(NOT_SENT)).toBeNull()
    }
})

test('T2148 keys are not held back from a Mac that is heard, whatever the last look said', async () => {
    const { verdict, type, screen, client } = await shownFromAnotherMac()
    verdict.isUnreachable = true
    expect(type('echo HEARD-$((3+3))\r')).toBe(true)
    await expect.poll(screen).toContain('HEARD-6')
    expect(await client.list()).not.toBeNull()
    expect(type('echo STILL-$((4+4))\r')).toBe(true)
    await expect.poll(screen).toContain('STILL-8')
})

test('T2148 a slow list with output still coming is not silence', async () => {
    const { verdict, type, client, screen } = await shownFromAnotherMac()
    verdict.isUnreachable = true
    const send = client.send.bind(client)
    client.send = (message, left) => message.t === 'list' ? true : send(message, left)
    type('for i in 1 2 3 4 5 6 7 8 9; do echo tick; sleep 0.1; done\r')
    const real = globalThis.setTimeout
    globalThis.setTimeout = ((run: () => void, ms = 0) => real(run, ms === REQUEST_TIMEOUT_MS ? 500 : ms)) as typeof setTimeout
    const asked = client.list()
    await new Promise((resolve) => real(resolve, 20))
    globalThis.setTimeout = real
    expect(await asked, 'the list went unanswered').toBeNull()
    expect(type('echo TYPED-$((5+5))\r')).toBe(true)
    await expect.poll(screen, { timeout: 5_000 }).toContain('TYPED-10')
})

test('T2148 what the terminal itself reports in the silence still gets there, in order; what is typed between does not', async () => {
    const { network, verdict, type, screen, askUnanswered } = await shownFromAnotherMac()
    type('cat -v\r')
    await expect.poll(screen).toContain('cat -v')
    network.stop()
    await askUnanswered()
    verdict.isUnreachable = true
    const reports = ['\x1b[I', '\x1b[24;80R', '\x1b[?62;22c', '\x1b[<35;7;9M', '\x1b[?2026;2$y', '\x1b[O']
    for (const report of reports) expect(type(report), JSON.stringify(report)).toBe(true)
    expect(await screen()).not.toMatch(NOT_SENT)
    for (const typed of ['LATE', '\x1b[A', '\x1b[<0;7;9M', '\r']) {
        expect(type(typed), JSON.stringify(typed)).toBe(false)
        expect(type('\x1b[1;1R')).toBe(true)
    }
    expect((await screen()).match(NOT_SENT)).toHaveLength(1)
    network.resume()
    const arrived = [...reports, ...Array(4).fill('\x1b[1;1R')].map((report) => report.replaceAll('\x1b', '^[')).join('')
    await expect.poll(async () => (await screen()).replaceAll('\n', '')).toContain(arrived)
    expect(await screen()).not.toContain('LATE')
})

const POINTER = {
    SGR: { moves: ['\x1b[<35;7;9M', '\x1b[<39;7;9M', '\x1b[<63;7;9M'], presses: ['\x1b[<0;7;9M', '\x1b[<0;7;9m', '\x1b[<32;7;9M', '\x1b[<64;7;9M'] },
    'first X11': { moves: ["\x1b[MC')", "\x1b[MG')", "\x1b[M_')", '\x1b[MC\u0145)'], presses: ["\x1b[M ')", "\x1b[M#')", "\x1b[M@')", "\x1b[M`')"] },
    urxvt: { moves: ['\x1b[67;7;9M', '\x1b[71;7;9M', '\x1b[95;7;9M'], presses: ['\x1b[32;7;9M', '\x1b[35;7;9M', '\x1b[64;7;9M', '\x1b[96;7;9M'] }
}
for (const [shape, { moves, presses }] of Object.entries(POINTER)) {
    test(`T2148 a pointer that only moves over a silent Mac says nothing and is reported there; a press, a drag and the wheel are not (${shape})`, async () => {
        const { network, verdict, type, screen, askUnanswered } = await shownFromAnotherMac()
        type('cat -v\r')
        await expect.poll(screen).toContain('cat -v')
        network.stop()
        await askUnanswered()
        verdict.isUnreachable = true
        for (const move of moves) expect(type(move), JSON.stringify(move)).toBe(true)
        expect(await screen()).not.toMatch(NOT_SENT)
        for (const press of presses) expect(type(press), JSON.stringify(press)).toBe(false)
        expect((await screen()).match(NOT_SENT)).toHaveLength(1)
        expect(type('\x1b[1;1R')).toBe(true)
        network.resume()
        const shown = (report: string): string => report.replaceAll('\x1b', '^[')
        await expect.poll(async () => (await screen()).replaceAll('\n', '')).toContain(moves.map(shown).join('') + '^[[1;1R')
    })
}

test('T2148 its own start command still waits for a silent Mac', async () => {
    const { network, verdict, type, screen, askUnanswered } = await shownFromAnotherMac()
    network.stop()
    await askUnanswered()
    verdict.isUnreachable = true
    expect(type('echo STARTED-$((6+6))\r', 'startup')).toBe(true)
    network.resume()
    await expect.poll(screen).toContain('STARTED-12')
})

test('T2148 sessions of this Mac are never asked about', async () => {
    const written: string[] = []
    const manager = new TerminalManager()
    let asked = 0
    manager.setRemoteDaemons({ route: () => null, client: () => { throw new Error('no other Mac') }, unreachable: () => { asked++; return true } })
    ;(manager as unknown as { terminals: Map<string, unknown> }).terminals.set('own', { pid: 1, write: (data: string) => written.push(data) })
    for (const key of 'ls\r') expect(manager.writeInput('own', key)).toBe(true)
    expect(written.join('')).toBe('ls\r')
    expect(asked).toBe(0)
})
