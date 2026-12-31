import { test, expect } from '@playwright/test'
import fs from 'fs'
import Module from 'module'
import net from 'net'
import os from 'os'
import path from 'path'
import { Duplex } from 'stream'
import { PtyDaemonClient, PtyDaemonSilentError, ptyDaemonPaths, type DaemonPty, type DaemonPtyExit, type PtyDaemonTransport } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { RemoteSessions } from '../../src/main/RemoteSessions'
import { commandTransport } from '../../src/main/ptyDaemon/remoteTransport'
import { APP_ROOT } from './helpers'

/**
 * T548 — a remote session in another Mac's daemon is not ended because the host was slow to answer (decision 0024).
 * 12-17: three sessions on macmini-company showed «exited» on the MacBook while their shells ran on — no exit in the
 * host's daemon.log, no «Terminal host stopped» line. The MacBook's ssh bridge had been opened again (recover), and a
 * reattach over a slow pipe that takes longer than the request timeout read «no answer» as «ended»: the remote client's
 * `daemonAlive()` looks at a local daemon.pid that never exists.
 *
 * Electron-less, as T420: the built daemon started by a «host app» client, the «remote» client's pipe is
 * `sh -c "<bridge>"`, and a gate in front of that pipe holds what the host sends (after the hello) — a slow network.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const daemonEntry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')

/** Longer than the client's request timeout (REQUEST_TIMEOUT_MS, 10 s — here 1 s while the host is slow). */
const SLOW_MS = 3_500
let requests = 0
const requestTimeout = (ms: number): number => (ms === 10_000 ? (requests++, 1_000) : ms)

/** Timers set until the answer is called last as long as `of` says: for a wait of this process with nothing else at work. */
function shorterTimers(of: (ms: number) => number): () => void {
    const real = globalThis.setTimeout
    globalThis.setTimeout = ((run: () => void, ms = 0, ...args: []) => real(run, of(ms), ...args)) as typeof setTimeout
    return () => { globalThis.setTimeout = real }
}

/** What main sent to the renderer: an open view is told to draw again from the mirror (`terminal-redraw-<id>`). */
const sentToWindows: string[] = []
const fakeWindow = { isDestroyed: () => false, webContents: { send: (channel: string) => sentToWindows.push(channel) } }

type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
// Other daemon specs in the same worker cache a manager bound to an empty
// BrowserWindow list. Load this spec's manager with its own window, then restore it.
const { TerminalManager, TerminalMirror } = (() => {
    const key = require.resolve('../../src/main/TerminalManager')
    const previous = require.cache[key]
    delete require.cache[key]
    try {
        moduleWithLoad._load = function (request, parent, isMain) {
            if (request === 'node-pty') return {}
            if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [fakeWindow] } }
            return realLoad.call(this, request, parent, isMain)
        }
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { TerminalMirror } = require('../../src/main/TerminalMirror') as typeof import('../../src/main/TerminalMirror')
        return { TerminalManager, TerminalMirror }
    } finally {
        moduleWithLoad._load = realLoad
        if (previous) require.cache[key] = previous
        else delete require.cache[key]
    }
})()

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

function collect(p: DaemonPty): () => string {
    let out = ''
    p.onData((d) => {
        out += d
    })
    return () => out
}

function exits(p: DaemonPty): DaemonPtyExit[] {
    const seen: DaemonPtyExit[] = []
    p.onExit((e) => seen.push(e))
    return seen
}

async function until(read: () => string, text: string, ms = 10_000): Promise<void> {
    await expect.poll(read, { timeout: ms }).toContain(text)
}

/**
 * A pipe whose inbound bytes can be held back once armed: the first line (the hello) passes, later bytes wait until
 * released. What the client writes goes out at once.
 */
class Gate {
    armed = false
    /** The host cannot be reached: a new pipe fails to open. */
    down = false
    private helloSeen = false
    private held: Buffer[] = []
    private outer: Duplex | null = null

    wrap(inner: Duplex): Duplex {
        if (this.down) {
            inner.on('error', () => undefined)
            inner.destroy()
            throw new Error('no route to host')
        }
        const outer = new Duplex({
            read() {},
            write(chunk, _encoding, callback) {
                inner.write(chunk, callback)
            },
            final(callback) {
                inner.end()
                callback()
            },
            destroy(error, callback) {
                inner.destroy()
                callback(error)
            }
        })
        this.outer = outer
        inner.on('data', (chunk: Buffer) => {
            if (!this.armed) {
                outer.push(chunk)
                return
            }
            if (!this.helloSeen) {
                const newline = chunk.indexOf(0x0a)
                if (newline < 0) {
                    outer.push(chunk)
                    return
                }
                this.helloSeen = true
                outer.push(chunk.subarray(0, newline + 1))
                if (newline + 1 < chunk.length) this.held.push(chunk.subarray(newline + 1))
                return
            }
            this.held.push(chunk)
        })
        inner.on('end', () => outer.push(null))
        inner.on('error', (e) => outer.destroy(e))
        inner.on('close', () => {
            if (!outer.destroyed) outer.destroy()
        })
        return outer
    }

    /** Hold from the next pipe's second line on (a reconnect), or from now on this pipe (`now`). */
    arm(now = false): void {
        this.armed = true
        this.helloSeen = now
        this.held = []
    }

    release(): void {
        this.armed = false
        for (const chunk of this.held.splice(0)) this.outer?.push(chunk)
    }
}

test.describe('T548 a slow host does not end a remote daemon session', () => {
    test.setTimeout(90_000)
    const dirs: string[] = []
    const daemons: number[] = []
    const clients: PtyDaemonClient[] = []

    test.afterEach(async () => {
        for (const c of clients.splice(0)) c.disconnect()
        for (const pid of daemons.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    function tempDir(name: string): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t548-${name}-`))
        dirs.push(dir)
        return dir
    }

    async function hostApp(userData: string): Promise<PtyDaemonClient> {
        const saved = process.env.CLIMANGER_TEST_USERDATA
        process.env.CLIMANGER_TEST_USERDATA = 'pty-daemon-test'
        const client = new PtyDaemonClient(ptyDaemonPaths(userData), { execPath: electronBinary, entry: daemonEntry })
        try {
            await client.ensure()
        } finally {
            if (saved === undefined) delete process.env.CLIMANGER_TEST_USERDATA
            else process.env.CLIMANGER_TEST_USERDATA = saved
        }
        clients.push(client)
        if (client.daemon) daemons.push(client.daemon.pid)
        return client
    }

    /** The MacBook's client for the host: every pipe goes through `gate`; `pipes` keeps the inner ones to cut. */
    function remoteMac(userData: string, home: string, gate: Gate, pipes: Duplex[] = []): PtyDaemonClient {
        const inner = commandTransport(
            'sh',
            ['-c', `ELECTRON_RUN_AS_NODE=1 exec "$0" "$1" --user-data "$2"`, electronBinary, bridgeEntry, userData],
            'macmini-company',
            { ...process.env, HOME: home, SHELL: '/bin/sh' }
        )
        const transport: PtyDaemonTransport = {
            describe: inner.describe,
            open() {
                const pipe = inner.open()
                pipes.push(pipe)
                return gate.wrap(pipe)
            }
        }
        const client = new PtyDaemonClient(ptyDaemonPaths(tempDir('unused')), { execPath: '/nonexistent', entry: '/nonexistent' }, { transport })
        clients.push(client)
        return client
    }

    const spawnRemote = (client: PtyDaemonClient, id: string): Promise<DaemonPty> =>
        client.spawn({ id, file: '', args: [], cwd: '~', cols: 90, rows: 24, env: { TERM: 'xterm-256color' }, meta: { name: '기획', from: 'MacBook' } })

    test('the pipe drops and the new one is slow to answer the reattach: the session runs on, nothing ended', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const gate = new Gate()
        const pipes: Duplex[] = []
        const remote = remoteMac(userData, tempDir('home'), gate, pipes)
        const pty = await spawnRemote(remote, 'slow-reconnect')
        const out = collect(pty)
        const seen = exits(pty)
        pty.write('echo BEFORE-$((1+1))\n')
        await until(out, 'BEFORE-2')

        gate.arm()
        requests = 0
        const restore = shorterTimers(requestTimeout)
        pipes[0].destroy()
        await expect.poll(() => pipes.length, { timeout: 15_000 }).toBeGreaterThan(1)
        await sleep(SLOW_MS).finally(restore)
        expect(requests, 'the host was asked').toBeGreaterThan(0)
        expect(seen, 'a reattach the host was slow to answer is not an exit').toEqual([])
        gate.release()

        await expect.poll(() => remote.connected, { timeout: 15_000 }).toBe(true)
        await sleep(500)
        pty.write('echo AFTER-$((2+2))\n')
        await until(out, 'AFTER-4', 20_000)
        expect(seen).toEqual([])
        expect(alive(pty.pid)).toBe(true)
        expect((await host.list())?.filter((t) => t.id === 'slow-reconnect' && !t.exited)).toHaveLength(1)
    })

    test('a reattach after a gap that the host answers late does not end the session', async () => {
        const userData = tempDir('ud')
        await hostApp(userData)
        const gate = new Gate()
        const remote = remoteMac(userData, tempDir('home'), gate)
        const pty = await spawnRemote(remote, 'slow-gap')
        const out = collect(pty)
        const seen = exits(pty)
        pty.write('echo BEFORE-$((3+3))\n')
        await until(out, 'BEFORE-6')

        gate.arm(true)
        requests = 0
        const restore = shorterTimers(requestTimeout)
        const reattached = remote.reattach(pty)
        await sleep(SLOW_MS).finally(restore)
        expect(requests, 'the host was asked').toBeGreaterThan(0)
        expect(seen, 'no answer within the timeout is not an exit').toEqual([])
        gate.release()
        await reattached
        pty.write('echo AFTER-$((4+4))\n')
        await until(out, 'AFTER-8')
        expect(seen).toEqual([])
    })

    test('a first attach the host does not answer in time throws instead of reading as «nothing there»', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const gate = new Gate()
        const first = remoteMac(userData, tempDir('home'), gate)
        await spawnRemote(first, 'slow-attach')
        // The next app run's client: its attach must not come back null, or the app would spawn the id again.
        const gate2 = new Gate()
        const later = remoteMac(userData, tempDir('home2'), gate2)
        await later.ensure()
        gate2.arm(true)
        const restore = shorterTimers(requestTimeout)
        const asked = later.attach('slow-attach').then(
            (r) => ({ value: r }),
            (e: unknown) => ({ error: e })
        )
        const result = await asked.finally(restore)
        gate2.release()
        expect('error' in result && result.error instanceof PtyDaemonSilentError, `attach answered ${JSON.stringify('value' in result ? result.value : null)}`).toBe(true)
        expect((await host.list())?.filter((t) => t.id === 'slow-attach')).toHaveLength(1)
    })

    test('control: the host\'s shell really ends — that exit arrives', async () => {
        const userData = tempDir('ud')
        await hostApp(userData)
        const remote = remoteMac(userData, tempDir('home'), new Gate())
        const pty = await spawnRemote(remote, 'ends')
        const seen = exits(pty)
        pty.write('exit 7\n')
        await expect.poll(() => seen.length, { timeout: 10_000 }).toBe(1)
        expect(seen[0].exitCode).toBe(7)
        expect(seen[0].hostLost).toBeUndefined()
    })

    test('control: the host app ended the pty while the pipe was down — the reattach reads it as ended', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const pipes: Duplex[] = []
        const remote = remoteMac(userData, tempDir('home'), new Gate(), pipes)
        const pty = await spawnRemote(remote, 'killed-meanwhile')
        const seen = exits(pty)
        const listed = (await host.list())?.find((t) => t.id === 'killed-meanwhile')
        pipes[0].destroy()
        host.killDetached('killed-meanwhile', listed!.gen)
        await expect.poll(() => seen.length, { timeout: 20_000 }).toBe(1)
        expect(seen[0].hostLost).toBeUndefined()
    })

    /** The app side: TerminalManager (Electron and node-pty stubbed) with the real mirror, its remote route over the bridge. */
    function macApp(userData: string, route: { on: boolean } = { on: true }, gate = new Gate(), pipes: Duplex[] = []): { tm: InstanceType<typeof TerminalManager>; mirror: InstanceType<typeof TerminalMirror>; out: () => string; created: () => number } {
        const tm = new TerminalManager()
        const mirror = new TerminalMirror(tm)
        let out = ''
        let created = 0
        tm.events.on('output', (_id: string, data: string) => {
            out += data
        })
        tm.events.on('created', () => {
            created++
        })
        tm.setHistoryProvider({
            prepare: async () => undefined,
            snapshot: async () => null,
            clear: () => undefined,
            adopt: (id, snapshot) => mirror.adopt(id, { cols: snapshot.cols, rows: snapshot.rows }, snapshot.data, snapshot.title ?? null)
        })
        const home = tempDir('home')
        tm.setRemoteDaemons({
            route: () => (route.on ? { target: 'macmini-company', meta: { name: '기획', from: 'MacBook' } } : null),
            client: () => remoteMac(userData, home, gate, pipes)
        })
        return { tm, mirror, out: () => out, created: () => created }
    }

    test('the app reads a remote pty as ended without an exit code: still running on the host, it is taken over again', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const { tm, mirror, out } = macApp(userData)
        await (tm as any).attachView('r1', os.tmpdir(), 90, 24)
        await expect.poll(() => tm.hasTerminal('r1'), { timeout: 10_000 }).toBe(true)
        tm.writeInput('r1', 'echo ONE-$((5+5))\r')
        await until(out, 'ONE-10')
        const shell = (await host.list())?.find((t) => t.id === 'r1')?.pid

        const first = (tm as any).terminals.get('r1') as DaemonPty
        sentToWindows.length = 0
        first.emitExit({ exitCode: -1 })
        // Typed while the host is asked: not sent to the old pty (it would reach the agent unseen, as on 12-17).
        tm.writeInput('r1', 'LEAKED-KEYS')
        await expect.poll(() => (tm as any).terminals.get('r1') !== first, { timeout: 10_000 }).toBe(true)
        const seenByHost = await host.attach('r1')
        expect(seenByHost?.attach.snapshot, 'keys typed during the check never reached the host').not.toContain('LEAKED-KEYS')
        seenByHost?.pty.confirmAttached()
        if (seenByHost) host.detach(seenByHost.pty)
        await expect.poll(() => sentToWindows, { timeout: 5_000, message: 'the open view is drawn again from the refilled mirror' }).toContain('terminal-redraw-r1')
        expect(mirror.hasExited('r1'), 'the session never reads as exited').toBe(false)
        tm.writeInput('r1', 'echo TWO-$((6+6))\r')
        await until(out, 'TWO-12')
        expect(mirror.hasExited('r1')).toBe(false)
        expect((await host.list())?.filter((t) => t.id === 'r1').map((t) => t.pid), 'the same shell, not a second one').toEqual([shell])
        tm.killTerminal('r1')
    })

    /** Work `lead` opened on the host, idle, and what `close-owned-work` answers for it. */
    async function ownedWork(where: 'remote' | 'here' = 'remote') {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const gate = new Gate()
        const pipes: Duplex[] = []
        const { tm, mirror } = macApp(userData, { on: true }, gate, pipes)
        const remotes = new RemoteSessions({ dir: tempDir('remote') })
        tm.onRemoteConnection = (id, connected) => remotes.noteDaemonConnection(id, connected)
        const remote = where === 'remote' ? { host: 'macmini-company', via: 'daemon' } : undefined
        if (where === 'here') {
            tm.setRemoteDaemons({ route: () => null, client: () => { throw new Error('a session here has no remote host') } })
            ;(tm as any).setPtyDaemon(host, { spawnNew: true })
        }
        const data: Record<string, unknown> = {
            workspaces: [{
                id: 'w', name: 'w', path: os.tmpdir(),
                sessions: [{ id: 'lead', remote }, { id: 'work', role: 'work', remote, aiControl: { client: 'lead', since: 1 } }]
            }]
        }
        const service = new ControlApiService({
            store: { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } },
            terminals: tm, mirror, hookStatus: () => null, broadcast() {}, relations: { recordOpened() {}, forget() {} }, checklists: { items: () => [] },
            remoteInputRefusal: (id: string) => (where === 'remote' ? remotes.inputRefusal(id, true) : null)
        } as unknown as ControlApiDeps)
        for (const id of ['lead', 'work']) await (tm as any).attachView(id, os.tmpdir(), 90, 24)
        service['recordOpened']('lead', 'work')
        const state = (): string | undefined => {
            try { return service.getSession('work').state } catch { return undefined }
        }
        const close = (): unknown => {
            try { return service.closeOwnedWork('work', 'lead') } catch (error) { return error }
        }
        const running = async (): Promise<number[]> => ((await host.list()) ?? []).filter((t) => t.id === 'work' && !t.exited).map((t) => t.pid)
        const connection = (): boolean => (tm as any).terminals.get('lead').client.connected
        await expect.poll(state, { timeout: 15_000 }).toBe('idle')
        const shell = await running()
        expect(shell).toHaveLength(1)
        return { userData, service, host, gate, pipes, tm, mirror, state, close, running, connection, shell }
    }
    const refused = { status: 409, code: 'unsafe_close' }

    test('work on a host that dropped is not closed from its last screen, and no close waits for the host to come back', async () => {
        const { gate, pipes, tm, state, close, running, connection, shell } = await ownedWork()
        gate.down = true
        pipes[0].destroy()
        await expect.poll(connection).toBe(false)
        expect.soft(state(), 'its last screen is at rest, but the host may work on').toBe('starting')
        expect.soft(close(), 'the host cannot be reached').toMatchObject(refused)

        gate.arm()
        gate.down = false
        await expect.poll(connection, { timeout: 20_000 }).toBe(true)
        expect.soft(close(), 'connected, but its screen has not come yet').toMatchObject(refused)
        gate.release()
        await sleep(2_000)
        expect(await running(), 'the same shell runs on').toEqual(shell)

        await expect.poll(close, { timeout: 15_000 }).toEqual({ ok: true })
        await expect.poll(running, { timeout: 10_000 }).toEqual([])
        tm.killTerminal('lead')
    })

    for (const drops of [2, 3]) {
        test(`${drops} drops while one screen is still being laid down: the last connection brings its own, and nothing closes before it`, async () => {
            const { host, gate, pipes, tm, mirror, close, running, connection, shell } = await ownedWork()
            const adopt = mirror.adopt.bind(mirror)
            let laidDown = (): void => undefined
            let adopting = false
            mirror.adopt = async (...args) => {
                await adopt(...args)
                if (args[0] !== 'work' || adopting) return
                adopting = true
                await new Promise<void>((resolve) => { laidDown = resolve })
            }
            pipes[0].destroy()
            await expect.poll(() => adopting, { timeout: 15_000 }).toBe(true)
            for (let drop = 2; drop <= drops; drop++) {
                if (drop === drops) gate.arm()
                pipes[drop - 1].destroy()
                await expect.poll(() => pipes.length > drop && connection(), { timeout: 15_000 }).toBe(true)
                expect.soft(close(), `connection ${drop + 1} is up, the first screen is not done`).toMatchObject(refused)
            }
            const seen = await host.attach('work')
            const onHost = collect(seen!.pty)
            seen!.pty.confirmAttached()
            seen!.pty.write('echo WHILE-AWAY-$((30+12))\n')
            await until(onHost, 'WHILE-AWAY-42')
            host.detach(seen!.pty)

            laidDown()
            await sleep(2_000)
            expect.soft(close(), 'an earlier connection\'s screen is no reason to close').toMatchObject(refused)
            expect(await running(), 'nothing was ended').toEqual(shell)

            gate.release()
            const screen = (): string => mirror.screen('work').join('\n')
            await until(screen, 'WHILE-AWAY-42')
            tm.writeInput('work', 'echo LIVE-$((40+2))\r', 'control')
            await until(screen, 'LIVE-42')
            await sleep(500)
            expect(await running(), 'no refused close was kept for later').toEqual(shell)
            await expect.poll(close, { timeout: 15_000 }).toEqual({ ok: true })
            await expect.poll(running, { timeout: 10_000 }).toEqual([])
            tm.killTerminal('lead')
        })
    }

    for (const drops of [1, 2]) {
        test(`another shell took the id while the connection was down (drop ${drops}): who opened the work before does not close it`, async () => {
            const { host, gate, pipes, tm, mirror, state, close, running, connection } = await ownedWork()
            const mine = (): DaemonPty => (tm as any).terminals.get('work')
            const first = mine().gen
            const client = (mine() as any).client as PtyDaemonClient
            const kills: string[] = []
            const send = client.send.bind(client)
            client.send = (message) => {
                if (message.t === 'kill') kills.push(message.id)
                return send(message)
            }
            const adopt = mirror.adopt.bind(mirror)
            let laidDown = (): void => undefined
            let adopting = drops === 1
            mirror.adopt = async (...args) => {
                await adopt(...args)
                if (args[0] !== 'work' || adopting) return
                adopting = true
                await new Promise<void>((resolve) => { laidDown = resolve })
            }
            if (drops === 2) {
                pipes[0].destroy()
                await expect.poll(() => adopting, { timeout: 15_000 }).toBe(true)
            }
            gate.down = true
            pipes.at(-1)!.destroy()
            await expect.poll(connection).toBe(false)
            expect.soft(close(), 'the host cannot be reached').toMatchObject(refused)
            host.killDetached('work', first!)
            await expect.poll(running, { timeout: 10_000 }).toEqual([])
            const other = await host.spawn({ id: 'work', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' } })
            gate.down = false
            await expect.poll(connection, { timeout: 20_000 }).toBe(true)
            laidDown()
            await expect.poll(() => mine()?.gen, { timeout: 15_000 }).toBe(other.gen)
            await expect.poll(() => state() === 'idle' && tm.showsLiveScreen('work'), { timeout: 15_000 }).toBe(true)

            expect.soft(close()).toMatchObject(refused)
            await sleep(700)
            expect(kills).toEqual([])
            expect(await running(), 'the other shell runs on').toEqual([other.pid])
            tm.killTerminal('work')
            tm.killTerminal('lead')
        })
    }

    /** The next connections to the daemon's socket are accepted and never answered, until it is called. */
    function silence(socketPath: string): () => void {
        const real = net.connect
        const held: Duplex[] = []
        const stand = net as { connect: unknown }
        stand.connect = (...args: unknown[]) => {
            if (args[0] !== socketPath) return (real as (...args: unknown[]) => net.Socket)(...args)
            const socket = new Duplex({ read() {}, write(_chunk, _encoding, done) { done() } })
            held.push(socket)
            return socket
        }
        return () => {
            stand.connect = real
            for (const socket of held) socket.destroy()
        }
    }

    for (const other of [false, true]) {
        test(`the daemon here gave no answer five times and Enter connects again: ${other ? 'another shell is not closed by who opened the work before' : 'who opened the work still closes the same shell'}`, async () => {
            const { userData, service, host, tm, mirror, state, close, shell } = await ownedWork('here')
            const observer = await hostApp(userData)
            const running = async (): Promise<number[]> => ((await observer.list()) ?? []).filter((t) => t.id === 'work' && !t.exited).map((t) => t.pid)
            const mine = (): DaemonPty => (tm as any).terminals.get('work')
            const first = mine().gen!
            const daemon = host.daemon!.generation
            const openedBy = (): unknown => service.getSession('work').openedBy
            const generation = service['controlGeneration']('work')
            const answer = silence(ptyDaemonPaths(userData).socket)
            let expected = shell
            const restore = shorterTimers((ms) => ms / 10)
            try {
                ;(host as any).socket.destroy()
                await expect.poll(() => tm.awaitsNewShell('work') && tm.awaitsNewShell('lead'), { timeout: 30_000 }).toBe(true).finally(restore)
                expect.soft(close(), 'the daemon does not answer').toMatchObject(refused)
                if (other) {
                    observer.killDetached('work', first)
                    await expect.poll(running, { timeout: 10_000 }).toEqual([])
                    expected = [(await observer.spawn({ id: 'work', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 90, rows: 24, env: { PATH: '/usr/bin:/bin' } })).pid]
                }
            } finally {
                answer()
            }
            for (const id of ['lead', 'work']) tm.writeInput(id, '\r', 'direct')
            await expect.poll(() => tm.showsLiveScreen('work') && tm.showsLiveScreen('lead') && !mirror.hasExited('lead') && state() === 'idle', { timeout: 20_000 }).toBe(true)

            expect(host.daemon!.generation, 'the same daemon all along').toBe(daemon)
            expect(await running()).toEqual(expected)
            expect(mine().gen === first).toBe(!other)
            expect.soft(openedBy()).toBe(other ? null : 'lead')
            expect.soft(service['controlGeneration']('work')).toBe(other ? generation + 1 : generation)
            if (other) {
                expect(close()).toMatchObject(refused)
                await sleep(700)
                expect(await running(), 'the other shell runs on').toEqual(expected)
                tm.killTerminal('work')
            } else expect(close()).toEqual({ ok: true })
            tm.killTerminal('lead')
        })
    }

    /** A pty whose reattach is held after its first screen came, and every attach its client asks. */
    async function heldReattach(id: string) {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const gate = new Gate()
        const pipes: Duplex[] = []
        const remote = remoteMac(userData, tempDir('home'), gate, pipes)
        const pty = await spawnRemote(remote, id)
        const seen = exits(pty)
        const attaches: string[] = []
        const send = remote.send.bind(remote)
        remote.send = (message) => {
            if (message.t === 'attach') attaches.push(message.id)
            return send(message)
        }
        let finish = (): void => undefined
        const held = new Promise<void>((resolve) => { finish = resolve })
        let screens = 0
        pty.onReattached = async () => {
            screens++
            await held
            pty.confirmAttached()
        }
        const cut = async (): Promise<void> => {
            const before = pipes.length
            pipes[before - 1].destroy()
            await expect.poll(() => pipes.length > before && remote.connected, { timeout: 15_000 }).toBe(true)
            await sleep(100)
        }
        const running = async (): Promise<string[]> => ((await host.list()) ?? []).filter((t) => t.id === id && !t.exited).map((t) => t.gen)
        await cut()
        await expect.poll(() => screens, { timeout: 10_000 }).toBe(1)
        return { host, gate, remote, pty, seen, attaches, finish, cut, running }
    }

    test('drops while a screen is laid down ask for one more attach, not one per drop and not for ever', async () => {
        const { remote, pty, seen, attaches, finish, cut } = await heldReattach('once-more')
        const out = collect(pty)
        await cut()
        await cut()
        expect(attaches).toHaveLength(1)
        finish()
        await expect.poll(() => pty.attached, { timeout: 10_000 }).toBe(true)
        await sleep(500)
        expect(attaches).toHaveLength(2)
        pty.write('echo AGAIN-$((5+4))\n')
        await until(out, 'AGAIN-9')
        expect(seen).toEqual([])
        expect(remote.connected).toBe(true)
    })

    test('a gap told while its screen is being laid down asks for no second attach', async () => {
        const { remote, pty, attaches, finish } = await heldReattach('gap-meanwhile')
        await remote.reattach(pty)
        finish()
        await expect.poll(() => pty.attached, { timeout: 10_000 }).toBe(true)
        await sleep(300)
        expect(attaches).toHaveLength(1)
    })

    test('a size asked between two drops reaches the host\'s pty', async () => {
        const { host, pty, finish, cut } = await heldReattach('size-meanwhile')
        const drop = cut()
        pty.resize(101, 31)
        await drop
        finish()
        await expect.poll(async () => {
            const t = (await host.list())?.find((x) => x.id === 'size-meanwhile')
            return `${t?.cols}x${t?.rows}`
        }, { timeout: 10_000 }).toBe('101x31')
    })

    for (const [how, end] of [
        ['closed', (pty: DaemonPty) => pty.kill()],
        ['let go of', (pty: DaemonPty, remote: PtyDaemonClient) => remote.detach(pty)],
        ['left by the app quitting', (_pty: DaemonPty, remote: PtyDaemonClient) => remote.disconnect()]
    ] as const) {
        test(`a session ${how} between two drops is not attached again`, async () => {
            const { remote, pty, seen, attaches, finish, cut, running } = await heldReattach('ended-meanwhile')
            await cut()
            const before = await running()
            end(pty, remote)
            finish()
            await sleep(500)
            expect(attaches).toHaveLength(1)
            expect(seen).toEqual([])
            expect(pty.attached).toBe(false)
            expect(await running()).toEqual(how === 'closed' ? [] : before)
        })
    }

    test('another shell took the id between two drops: this one ended, and the other runs on', async () => {
        const { host, pty, seen, finish, cut, running } = await heldReattach('replaced-meanwhile')
        host.killDetached('replaced-meanwhile', pty.gen!)
        await expect.poll(running, { timeout: 10_000 }).toEqual([])
        const other = await host.spawn({ id: 'replaced-meanwhile', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' } })
        await cut()
        finish()
        await expect.poll(() => seen.length, { timeout: 10_000 }).toBe(1)
        expect(pty.attached).toBe(false)
        expect(await running()).toEqual([other.gen])
    })

    test('a drop while the attach has no answer yet does not end the session', async () => {
        const { gate, pty, seen, finish, cut } = await heldReattach('unanswered')
        finish()
        await expect.poll(() => pty.attached).toBe(true)
        gate.arm()
        await cut()
        expect(pty.attached).toBe(false)
        gate.arm()
        await cut()
        gate.release()
        await expect.poll(() => pty.attached, { timeout: 15_000 }).toBe(true)
        expect(seen).toEqual([])
    })

    test('the session\'s route is gone when it is checked: no shell is started on this Mac, on the check or on Enter', async () => {
        const userData = tempDir('ud')
        await hostApp(userData)
        const route = { on: true }
        const { tm, created } = macApp(userData, route)
        await (tm as any).attachView('r3', os.tmpdir(), 90, 24)
        await expect.poll(() => tm.hasTerminal('r3'), { timeout: 10_000 }).toBe(true)
        const before = created()
        const first = (tm as any).terminals.get('r3') as DaemonPty
        route.on = false
        first.emitExit({ exitCode: -1 })
        await sleep(3_000)
        tm.writeInput('r3', '\r')
        await sleep(2_000)
        expect(created(), 'nothing was started — not here, not there').toBe(before)
        expect((tm as any).terminals.get('r3')).toBe(first)
        tm.killTerminal('r3')
    })

    test('control: gone on the host — a line, and Enter starts it again there', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const { tm, mirror, out } = macApp(userData)
        await (tm as any).attachView('r2', os.tmpdir(), 90, 24)
        await expect.poll(() => tm.hasTerminal('r2'), { timeout: 10_000 }).toBe(true)
        const listed = (await host.list())?.find((t) => t.id === 'r2')
        host.killDetached('r2', listed!.gen)
        await expect.poll(async () => (await host.list())?.some((t) => t.id === 'r2' && !t.exited), { timeout: 10_000 }).toBe(false)
        ;((tm as any).terminals.get('r2') as DaemonPty).emitExit({ exitCode: -1 })
        await until(out, 'Press Enter to reconnect')
        expect(mirror.hasExited('r2')).toBe(true)
        tm.writeInput('r2', '\r')
        await expect.poll(async () => (await host.list())?.some((t) => t.id === 'r2' && !t.exited), { timeout: 15_000 }).toBe(true)
        tm.killTerminal('r2')
    })
})
