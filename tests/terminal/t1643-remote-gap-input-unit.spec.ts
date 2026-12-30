import { test, expect } from '@playwright/test'
import Module from 'module'
import os from 'os'
import { Duplex } from 'stream'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'

/**
 * T1643 — words written between «the connection is back» and «this session is attached again» are not said to be sent.
 * A look at the other Mac's list makes the connection while the recovery sleeps (up to 30 s). A daemon that started
 * again, or a session opened anew under the id, drops input that names the old incarnation, so the writer must hear no.
 */
type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const loader = Module as unknown as { _load: Loader }
const realLoad = loader._load
const { TerminalManager } = (() => {
    const key = require.resolve('../../src/main/TerminalManager')
    const previous = require.cache[key]
    delete require.cache[key]
    try {
        loader._load = function (request, parent, isMain) {
            if (request === 'node-pty') return {}
            if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
            return realLoad.call(this, request, parent, isMain)
        }
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
    } finally {
        loader._load = realLoad
        if (previous) require.cache[key] = previous
        else delete require.cache[key]
    }
})()

/** The other Mac's daemon: `generation` is the daemon's, `gen` the incarnation of its one session. */
class Host {
    generation = 'daemon-1'
    gen = 'shell-1'
    ended = false
    listedLive = false
    down = false
    got = ''
    asked: string[] = []
    opened = 0
    /** What it does not answer. */
    silentOn: string[] = []
    /** The link stalls: its list comes this late. */
    listLateMs = 0
    pipe: Duplex | null = null

    open(): Duplex {
        if (this.down) throw new Error('ssh: connect to host mini port 22: Operation timed out')
        this.opened++
        const pipe: Duplex = new Duplex({
            read() {},
            write: (chunk, _encoding, done) => {
                for (const line of String(chunk).split('\n').filter(Boolean)) this.answer(pipe, JSON.parse(line))
                done()
            }
        })
        return (this.pipe = pipe)
    }

    private answer(pipe: Duplex, m: { t: string; rid?: number; gen?: string; data?: string }): void {
        const say = (o: object): void => void pipe.push(JSON.stringify(o) + '\n')
        this.asked.push(m.t)
        if (this.silentOn.includes(m.t)) return
        if (m.t === 'hello') say({ t: 'hello', ok: true, protocol: 3, pid: 1, generation: this.generation, features: ['meta', 'foreign', 'host-sessions', 'mouse-encoding'] })
        const list = { t: 'reply', rid: m.rid, ok: true, terminals: [{ id: 's', gen: this.gen, pid: 2, cols: 80, rows: 24, exited: this.ended && !this.listedLive ? { exitCode: 0 } : null, hostOwn: true }] }
        if (m.t === 'list' && this.listLateMs) setTimeout(say, this.listLateMs, list)
        else if (m.t === 'list') say(list)
        if (m.t === 'attach') say({ t: 'reply', rid: m.rid, ok: true, attach: { gen: this.gen, pid: 2, snapshot: '', cols: 80, rows: 24, exited: this.ended ? { exitCode: 0 } : null, title: null } })
        if (m.t === 'input' && this.ended) return
        if (m.t === 'input' && m.gen === this.gen) this.got += m.data
        else if (m.t === 'input') say({ t: 'exit', id: 's', gen: m.gen, exitCode: -1 })
    }
}

async function shown() {
    const host = new Host()
    const tm = new TerminalManager()
    tm.setRemoteDaemons({
        route: () => ({ target: 'mini', attachOnly: true, meta: {} }),
        client: () => new PtyDaemonClient(ptyDaemonPaths(os.tmpdir()), { execPath: '/nonexistent', entry: '/nonexistent' }, { transport: { describe: 'mini', open: () => host.open() } })
    })
    const states: boolean[] = []
    tm.onRemoteConnection = (_id, connected) => void states.push(connected)
    await (tm as any).attachView('s', os.tmpdir(), 80, 24)
    await expect.poll(() => tm.hasTerminal('s')).toBe(true)
    expect(tm.writeInput('s', 'before.', 'control')).toBe(true)
    /** The pipe drops and the host is out of reach for the first tries, so the recovery sleeps. */
    const drop = async (): Promise<void> => {
        host.down = true
        host.pipe!.destroy()
        await expect.poll(() => states.at(-1)).toBe(false)
        await new Promise((resolve) => setTimeout(resolve, 1_300))
        host.down = false
    }
    return { host, tm, states, drop }
}

for (const [what, change] of [
    ['its daemon started again', (host: Host) => { host.generation = 'daemon-2'; host.gen = 'shell-2' }],
    ['the session was opened anew in the same daemon', (host: Host) => { host.gen = 'shell-2' }]
] as const) {
    test(`T1643 ${what} while the connection was down: words the host drops are refused, not sent`, async () => {
        const { host, tm, states, drop } = await shown()
        await drop()
        change(host)
        await tm.listRemoteDaemon('mini')
        const said = tm.writeInput('s', 'lost.', 'control')
        expect({ said, got: host.got }, 'said to be written, and the host has not got it').toEqual({ said: false, got: 'before.' })
        expect(states.at(-1), 'not shown as connected before it is attached').toBe(false)
        tm.leaveHost('mini')
    })
}

test('T1643 only the connection dropped: the look at the list brings the session back at once, and words go through', async () => {
    const { host, tm, states, drop } = await shown()
    await drop()
    const opened = host.opened
    await tm.listRemoteDaemon('mini')
    await expect.poll(() => tm.writeInput('s', 'after.', 'control'), { timeout: 500, intervals: [20] }).toBe(true)
    expect(host.got).toBe('before.after.')
    expect(states.at(-1)).toBe(true)
    expect(host.opened - opened, 'the woken recovery uses the connection the look made').toBe(1)
    const asked = host.asked.length
    for (let i = 0; i < 100; i++) tm.writeInput('s', 'x', 'control')
    expect(host.asked.length - asked, 'an ordinary write asks the host nothing more').toBe(100)
    tm.leaveHost('mini')
})

test('T1643 the connection drops again before the host says the session runs: it is not left refused', async () => {
    const { host, tm, states, drop } = await shown()
    for (let round = 0; round < 3; round++) {
        await drop()
        host.silentOn = ['list', 'attach']
        const before = host.asked.length
        void tm.listRemoteDaemon('mini').catch(() => undefined)
        await expect.poll(() => host.asked.slice(before)).toContain('attach')
        expect(tm.writeInput('s', 'early.', 'control')).toBe(false)
        host.silentOn = []
        host.pipe!.destroy()
        await expect.poll(() => tm.writeInput('s', `${round}.`, 'control'), { timeout: 3_000, intervals: [20] }).toBe(true)
        expect(states.at(-1)).toBe(true)
    }
    expect(host.got).toBe('before.0.1.2.')
    tm.leaveHost('mini')
})

test('T1643 a slow link, where the screen does not come in time: the host says the session runs, and words go through', async () => {
    const { host, tm, states, drop } = await shown()
    await drop()
    host.silentOn = ['attach']
    await tm.listRemoteDaemon('mini')
    await expect.poll(() => tm.writeInput('s', 'after.', 'control'), { timeout: 500, intervals: [20] }).toBe(true)
    expect(host.got).toBe('before.after.')
    expect(states.at(-1)).toBe(true)
    tm.leaveHost('mini')
})

test('T1643 a link that stalls longer than a request waits: the late list still says the session runs, and words go through', async () => {
    test.setTimeout(30_000)
    const { host, tm, states, drop } = await shown()
    await drop()
    host.silentOn = ['attach']
    host.listLateMs = 10_500
    await expect(tm.listRemoteDaemon('mini')).rejects.toThrow('did not answer')
    expect(tm.writeInput('s', 'early.', 'control')).toBe(false)
    await expect.poll(() => tm.writeInput('s', 'after.', 'control'), { timeout: 2_000, intervals: [20] }).toBe(true)
    expect(host.got).toBe('before.after.')
    expect(states.at(-1)).toBe(true)
    tm.leaveHost('mini')
})

test('T1643 attached again, its screen still being drawn: words go through', async () => {
    const { host, tm, states, drop } = await shown()
    tm.setHistoryProvider({ prepare: async () => {}, snapshot: async () => null, clear() {}, adopt: () => new Promise(() => {}) } as any)
    await drop()
    await tm.listRemoteDaemon('mini')
    await expect.poll(() => tm.writeInput('s', 'after.', 'control'), { timeout: 500, intervals: [20] }).toBe(true)
    expect(host.got).toBe('before.after.')
    expect(states.at(-1)).toBe(true)
    tm.leaveHost('mini')
})

test('T1643 a session that ended has no connection to lose: a later drop does not mark it unreachable', async () => {
    const { host, tm, states } = await shown()
    tm.events.once('exited', () => void states.splice(0))
    host.pipe!.push(JSON.stringify({ t: 'exit', id: 's', gen: host.gen, exitCode: 0 }) + '\n')
    await expect.poll(() => tm.isAlive('s')).toBe(false)
    host.pipe!.destroy()
    await tm.listRemoteDaemon('mini')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(states).toEqual([])
    tm.leaveHost('mini')
})

for (const listedLive of [false, true]) {
    test(`T1643 a shell that exited offline refuses input during restore, listed as ${listedLive ? 'live' : 'ended'}`, async () => {
        const { host, tm, states, drop } = await shown()
        let adopting = false
        tm.setHistoryProvider({
            prepare: async () => {}, snapshot: async () => null, clear() {},
            adopt: () => { adopting = true; return new Promise(() => {}) }
        } as any)
        try {
            await drop()
            host.ended = true
            host.listedLive = listedLive
            await tm.listRemoteDaemon('mini')
            await expect.poll(() => adopting).toBe(true)
            expect({ connected: states.at(-1), sent: tm.writeInput('s', 'lost.', 'control'), got: host.got })
                .toEqual({ connected: false, sent: false, got: 'before.' })
        } finally {
            tm.leaveHost('mini')
        }
    })
}
