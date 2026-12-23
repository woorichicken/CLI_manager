import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'
import Module from 'module'
import { execFileSync } from 'child_process'
import { PtyDaemonClient, PtyDaemonEndpointError, ptyDaemonPaths, PtyDaemonPaths, DaemonPty } from '../../src/main/ptyDaemon/PtyDaemonClient'
import * as protocol from '../../src/main/ptyDaemon/protocol'
import { APP_ROOT } from './helpers'

/**
 * T417 — the second cross review of the terminal daemon (Antigravity, 12-06), each finding checked on the code
 * before it is fixed. Electron-less: the built daemon (out/main/ptyDaemon.js) with the real client, raw protocol
 * clients where a misbehaving app is the point, and TerminalManager with node-pty and Electron stubbed out.
 *
 *  1 — a pty killed while an attach to it held output leaves that output counted against the client: its other
 *      ptys pause and the healthy client is cut off (R6 follow-up).
 *  2 — kill then spawn of the same id: the old pty's late output and exit land on the new one (S1 follow-up).
 *  3 — the first start (no token yet) launched a daemon into a socket folder that is not private (G9 follow-up).
 *  4 — a spawn that timed out kills whatever runs under that id when the daemon wakes — another app's session (R8).
 *      (4A — the connection dropped instead — moved to T397 d.)
 *  5 — draining output to a client reset its stall clock while an attach stayed unconfirmed (R6 follow-up).
 *  6 — a session deleted while its taken-over history was being laid down (or before any view asked for it) kept
 *      its daemon shell (R9 follow-up).
 *  7 — a line whose newline arrives in the chunk that takes it over the limit was parsed anyway (S2 follow-up).
 *  8 — input typed while a spawn found the id already running was never delivered (R8 follow-up).
 *  9 — a pty that ended while an attach held its output sent its exit before that output.
 * 10 — the private socket name cut the pid to five digits: two daemons with pids 123450 and 123451 shared it.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const entry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

/** macOS sends a stopped daemon SIGCONT again right after it spawned a pty (orphaned group): stop until it stays. */
async function stopDaemon(pid: number): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt++) {
        process.kill(pid, 'SIGSTOP')
        await sleep(150)
        if (execFileSync('ps', ['-o', 'stat=', '-p', String(pid)]).toString().includes('T')) {
            await sleep(150)
            if (execFileSync('ps', ['-o', 'stat=', '-p', String(pid)]).toString().includes('T')) return
        }
    }
    throw new Error(`daemon ${pid} would not stay stopped`)
}

interface Raw {
    socket: net.Socket
    lines: any[]
    closed: () => boolean
    send: (message: unknown) => void
}

/** A raw protocol client: hello with the token, then lines in and out. */
async function rawClient(paths: PtyDaemonPaths): Promise<Raw> {
    const token = fs.readFileSync(paths.token, 'utf8').trim()
    const socket = net.connect(paths.socket)
    const lines: any[] = []
    let buffer = ''
    let isClosed = false
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
        buffer += chunk
        let i: number
        while ((i = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, i)
            buffer = buffer.slice(i + 1)
            if (line) lines.push(JSON.parse(line))
        }
    })
    socket.on('close', () => { isClosed = true })
    socket.on('error', () => undefined)
    await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve())
        socket.once('error', reject)
    })
    socket.write(JSON.stringify({ t: 'hello', token, protocol: protocol.PTY_DAEMON_PROTOCOL }) + '\n')
    await expect.poll(() => lines.length, { timeout: 5_000 }).toBeGreaterThan(0)
    expect(lines[0]).toMatchObject({ t: 'hello', ok: true })
    return { socket, lines, closed: () => isClosed, send: (message) => socket.write(JSON.stringify(message) + '\n') }
}

const SH_ENV = { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }

test.describe('T417 pty daemon second review (unit)', () => {
    const dirs: string[] = []
    const pids: number[] = []
    const sockets: net.Socket[] = []

    test.afterEach(async () => {
        for (const socket of sockets.splice(0)) socket.destroy()
        for (const pid of pids.splice(0)) {
            try {
                process.kill(pid, 'SIGCONT')
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    function tempDir(name: string): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t417-${name}-`))
        dirs.push(dir)
        return dir
    }

    /** A daemon of its own (env for the daemon process: stall clock, …) and a client on it. */
    async function startDaemon(env: Record<string, string> = {}): Promise<{ client: PtyDaemonClient; paths: PtyDaemonPaths }> {
        // Test mode for the daemon: it reads its clock settings (STALL_MS, IDLE_MS) only then.
        env = { CLIMANGER_TEST_USERDATA: 'pty-daemon-test', ...env }
        const paths = ptyDaemonPaths(tempDir('ud'))
        const saved = { ...process.env }
        Object.assign(process.env, env)
        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        try {
            await client.ensure()
        } finally {
            for (const key of Object.keys(env)) {
                if (saved[key] === undefined) delete process.env[key]
                else process.env[key] = saved[key]
            }
        }
        pids.push(client.daemon!.pid)
        return { client, paths }
    }

    async function raw(paths: PtyDaemonPaths): Promise<Raw> {
        const r = await rawClient(paths)
        sockets.push(r.socket)
        return r
    }

    function shell(id: string, script: string): Omit<Extract<protocol.ClientMessage, { t: 'spawn' }>, 't' | 'rid'> {
        return { id, file: '/bin/sh', args: ['-c', script], cwd: os.tmpdir(), cols: 80, rows: 24, env: SH_ENV }
    }

    test('1: a pty killed while an attach held its output does not leave that output counted against the client', async () => {
        test.setTimeout(30_000)
        const { client: owner, paths } = await startDaemon({ CLIMANAGER_PTY_DAEMON_STALL_MS: '1500' })
        // A writes 6 MB half a second after it starts — while one client's attach to it is not confirmed.
        await owner.spawn(shell('a', 'sleep 0.5; head -c 6000000 /dev/zero | tr "\\0" x; sleep 60'))
        const c = await raw(paths)
        // B is the client's own healthy session: it spawned it, so it is live from the first byte.
        c.send({ t: 'spawn', rid: 1, ...shell('b', 'stty -echo; while read l; do echo "B-GOT-$l"; done') })
        await expect.poll(() => c.lines.some((m) => m.t === 'reply' && m.rid === 1 && m.ok), { timeout: 5_000 }).toBe(true)
        c.send({ t: 'attach', rid: 2, id: 'a' })
        await expect.poll(() => c.lines.some((m) => m.t === 'reply' && m.rid === 2), { timeout: 5_000 }).toBe(true)
        // Past the 4 MB mark the daemon holds back for that client (A pauses); then another app ends A.
        await sleep(1_000)
        owner.send({ t: 'kill', id: 'a' })
        await sleep(300)
        c.send({ t: 'input', id: 'b', data: 'ping\r' })
        await expect.poll(() => c.lines.filter((m) => m.t === 'output' && m.id === 'b').map((m) => m.data).join(''), { timeout: 3_000, message: 'B still answers' }).toContain('B-GOT-ping')
        // Well past the stall clock: the healthy client is still connected.
        await sleep(2_500)
        expect(c.closed(), 'the client is not let go for output of a pty that no longer exists').toBe(false)
        c.send({ t: 'input', id: 'b', data: 'again\r' })
        await expect.poll(() => c.lines.filter((m) => m.t === 'output' && m.id === 'b').map((m) => m.data).join(''), { timeout: 3_000 }).toContain('B-GOT-again')
    })

    test('2: kill then spawn of the same id — the old pty\'s late output and exit do not reach the new one', async () => {
        const { client } = await startDaemon()
        const dir = tempDir('old')
        const script = path.join(dir, 'old.js')
        fs.writeFileSync(script, [
            "const bye = () => { process.stdout.write('OLD-BYE\\r\\n'); setTimeout(() => process.exit(0), 150) }",
            "process.on('SIGHUP', bye); process.on('SIGTERM', bye)",
            "process.stdout.write('OLD-READY\\r\\n')",
            'setInterval(() => {}, 1 << 30)'
        ].join('\n'))
        let oldOut = ''
        const old = await client.spawn({ id: 's1', file: process.execPath, args: [script], cwd: dir, cols: 80, rows: 24, env: { ...SH_ENV, ELECTRON_RUN_AS_NODE: '1' } })
        old.onData((d) => { oldOut += d })
        await expect.poll(() => oldOut, { timeout: 5_000 }).toContain('OLD-READY')
        old.kill()
        const fresh: DaemonPty = await client.spawn(shell('s1', 'echo NEW-READY; stty -echo; while read l; do echo "NEW-GOT-$l"; done'))
        let out = ''
        let exits = 0
        fresh.onData((d) => { out += d })
        fresh.onExit(() => { exits++ })
        await sleep(800)
        fresh.write('hi\r')
        await expect.poll(() => out, { timeout: 3_000 }).toContain('NEW-GOT-hi')
        expect(exits, 'the new pty did not end').toBe(0)
        expect(out, 'the old pty\'s last words are not in the new one').not.toContain('OLD-BYE')
    })

    for (const kind of ['0777', 'symlink'] as const) {
        test(`3: the first start with no token does not launch a daemon into a ${kind} socket folder`, async () => {
            const userData = tempDir('first')
            const base = tempDir('tmp')
            const target = tempDir('target')
            const folder = path.join(base, 'climanager-pty-evil')
            if (kind === '0777') {
                fs.mkdirSync(folder)
                fs.chmodSync(folder, 0o777)
            } else {
                fs.chmodSync(target, 0o700)
                fs.symlinkSync(target, folder)
            }
            // As ptyDaemonPaths relocates a long userData's socket into the temp folder.
            const dir = path.join(userData, 'pty-daemon')
            const paths: PtyDaemonPaths = { dir, socket: path.join(folder, protocol.socketFileName()), token: path.join(dir, 'token'), log: path.join(dir, 'daemon.log') }
            const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
            let error: unknown = null
            try {
                await client.ensure()
            } catch (e) {
                error = e
            }
            await sleep(1_500)
            const pidFile = path.join(dir, 'daemon.pid')
            if (fs.existsSync(pidFile)) pids.push(Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]))
            expect(error, 'refused').toBeInstanceOf(PtyDaemonEndpointError)
            expect(fs.existsSync(pidFile), 'no daemon was started').toBe(false)
            expect(fs.existsSync(path.join(kind === 'symlink' ? target : folder, protocol.socketFileName())), 'no socket in that folder').toBe(false)
        })
    }

    test('4: a spawn that timed out does not end the session another app runs under that id', async () => {
        test.setTimeout(60_000)
        const { client: appA, paths } = await startDaemon()
        const shellA = await appA.spawn(shell('x', 'sleep 120'))
        const appB = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        await appB.ensure()
        await stopDaemon(appA.daemon!.pid)
        // Asked while the daemon sleeps: no answer within the request timeout (10 s).
        const tried = appB.spawn(shell('x', 'sleep 120')).then(() => 'started', (e) => String(e))
        await sleep(11_000)
        process.kill(appA.daemon!.pid, 'SIGCONT')
        expect(await tried).toContain('timeout')
        await sleep(1_500)
        expect(alive(shellA.pid), 'app A\'s shell is alive').toBe(true)
        expect((await appA.list())?.map((t) => t.id)).toEqual(['x'])
        appB.disconnect()
    })

    // 4A («a spawn whose connection dropped leaves no shell in the daemon») is answered Orca's way instead: the daemon
    // may keep the shell it started, and the app asks for that id again and takes it over — one shell, in the daemon.
    // T397 d pins that at the TerminalManager.

    test('5: output draining to a client on one pty does not keep resetting the stall clock of an attach it never confirms', async () => {
        // Restated for Orca's design (2026-12-07): the stall clock is per (client, pty) and only taking from that pty's
        // queue is progress — so the unconfirmed attach goes keep-tail and its pty reads again, though the same
        // client keeps draining another pty. Nothing is closed (the old daemon let the whole client go).
        test.setTimeout(30_000)
        const { client: owner, paths } = await startDaemon({ CLIMANAGER_PTY_DAEMON_STALL_MS: '1500' })
        const count = path.join(tempDir('ticks'), 'held.count')
        const held = await owner.spawn(shell('held', `i=0; while :; do i=$((i+1)); echo $i > '${count}'; head -c 20000 /dev/zero | tr '\\0' a; echo; sleep 0.05; done`))
        pids.push(held.pid)
        const c = await raw(paths)
        // Bursts large enough that every one fills the socket and drains.
        c.send({ t: 'spawn', rid: 1, ...shell('loud', 'while :; do head -c 300000 /dev/zero | tr "\\0" y; sleep 0.2; done') })
        c.send({ t: 'attach', rid: 2, id: 'held' })
        await expect.poll(() => c.lines.some((m) => m.t === 'reply' && m.rid === 2), { timeout: 5_000 }).toBe(true)
        owner.disconnect()
        const ticks = (): number => Number(fs.readFileSync(count, 'utf8').trim()) || 0
        // A reader that takes short breaks, so the daemon's writes back up and drain again and again.
        const breaks = setInterval(() => {
            c.socket.pause()
            setTimeout(() => c.socket.resume(), 250)
        }, 400)
        try {
            // Paused on the unconfirmed attach's queue …
            await expect.poll(async () => { const t = ticks(); await sleep(600); return ticks() - t }, { timeout: 5_000, message: 'held pauses on the unconfirmed queue' }).toBeLessThanOrEqual(1)
            // … then released into keep-tail after the stall clock (1.5 s), though «loud» keeps draining.
            const released = ticks()
            await expect.poll(() => ticks() - released, { timeout: 6_000, message: 'the stalled attach is released' }).toBeGreaterThanOrEqual(15)
        } finally {
            clearInterval(breaks)
        }
        expect(c.closed(), 'the client is not let go').toBe(false)
    })

    test('7: a line that the chunk carrying its newline takes over the limit is not handled', async () => {
        test.setTimeout(60_000)
        const { paths } = await startDaemon()
        const c = await raw(paths)
        // A valid message one hundred bytes over the limit: the bytes before the newline's chunk stay under it.
        const head = '{"t":"list","rid":7,"pad":"'
        const tail = '"}'
        const pad = 'x'.repeat(protocol.PTY_DAEMON_MAX_LINE_BYTES + 100 - head.length - tail.length)
        c.socket.write(head + pad + tail + '\n')
        await expect.poll(() => c.closed(), { timeout: 30_000, message: 'the connection is closed' }).toBe(true)
        expect(c.lines.some((m) => m.t === 'reply' && m.rid === 7), 'the over-long line was not answered').toBe(false)
    })

    test('7b: a refused hello ends the connection — the next line in the same read is not handled', async () => {
        const { paths } = await startDaemon()
        const token = fs.readFileSync(paths.token, 'utf8').trim()
        const socket = net.connect(paths.socket)
        sockets.push(socket)
        socket.on('error', () => undefined)
        await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
        const hello = (t: string) => JSON.stringify({ t: 'hello', token: t, protocol: protocol.PTY_DAEMON_PROTOCOL })
        socket.write(`${hello('f'.repeat(64))}\n${hello(token)}\n`)
        await sleep(800)
        const log = fs.readFileSync(paths.log, 'utf8')
        // Handled, the second hello would be answered on a connection already ended: the write fails into the log.
        expect(log, 'the line after the refused hello was not handled').not.toMatch(/send failed/)
    })

    test('9: a pty that ends while an attach holds its output sends that output before its exit', async () => {
        const { client: owner, paths } = await startDaemon()
        await owner.spawn(shell('ending', 'sleep 1; printf FINAL-MSG; exit 0'))
        const c = await raw(paths)
        c.send({ t: 'attach', rid: 1, id: 'ending' })
        await expect.poll(() => c.lines.some((m) => m.t === 'reply' && m.rid === 1), { timeout: 5_000 }).toBe(true)
        // It ends while the attach is unconfirmed.
        await expect.poll(async () => (await owner.list())?.find((t) => t.id === 'ending')?.exited ?? null, { timeout: 5_000 }).not.toBeNull()
        await sleep(300)
        c.send({ t: 'attached', id: 'ending' })
        await sleep(500)
        const order = c.lines.filter((m) => m.id === 'ending' && (m.t === 'exit' || (m.t === 'output' && m.data.includes('FINAL-MSG')))).map((m) => m.t)
        expect(order, 'the last output, then the exit').toEqual(['output', 'exit'])
    })

    test('10: the private socket name keeps every digit of a six- or seven-digit pid apart', () => {
        const name = (protocol as unknown as { privateSocketName?: (pid: number, shared: string) => string }).privateSocketName
        expect(typeof name, 'privateSocketName is in protocol.ts').toBe('function')
        const shared = protocol.socketFileName()
        const names = [99_998, 123_450, 123_451, 1_234_567, 9_999_999].map((pid) => name!(pid, shared))
        expect(new Set(names).size, names.join(' ')).toBe(names.length)
        for (const n of names) expect(n.length, `${n} is no longer than ${shared} (the socket path cap)`).toBeLessThanOrEqual(shared.length)
    })
})

// ── TerminalManager (6 · 8): Electron and node-pty stubbed, the real daemon client ──
type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
moduleWithLoad._load = function (request, parent, isMain) {
    if (request === 'node-pty') return {}
    if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
    return realLoad.call(this, request, parent, isMain)
}
// its own copy: another spec in this worker may have loaded one bound to another electron stub, or may load one after
const MANAGER = require.resolve('../../src/main/TerminalManager')
delete require.cache[MANAGER]
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
delete require.cache[MANAGER]
moduleWithLoad._load = realLoad

test.describe('T417 pty daemon second review (TerminalManager)', () => {
    const dirs: string[] = []
    const pids: number[] = []

    test.afterEach(async () => {
        for (const pid of pids.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    async function daemonWith(spawns: Array<{ id: string; script: string }>): Promise<{ paths: PtyDaemonPaths; owner: PtyDaemonClient }> {
        const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t417-tm-'))
        dirs.push(userData)
        const paths = ptyDaemonPaths(userData)
        const owner = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        await owner.ensure()
        pids.push(owner.daemon!.pid)
        for (const s of spawns) await owner.spawn({ id: s.id, file: '/bin/sh', args: ['-c', s.script], cwd: os.tmpdir(), cols: 80, rows: 24, env: SH_ENV })
        return { paths, owner }
    }

    function history(over: Partial<import('../../src/main/TerminalManager').TerminalHistoryProvider> = {}): import('../../src/main/TerminalManager').TerminalHistoryProvider {
        return {
            prepare: async () => undefined,
            snapshot: async () => null,
            clear: () => undefined,
            adopt: async () => undefined,
            ...over
        }
    }

    test('6: a session deleted while its taken-over history is laid down leaves no shell in the daemon', async () => {
        const { paths, owner } = await daemonWith([{ id: 'del', script: 'sleep 120' }])
        owner.disconnect()
        const tm = new TerminalManager()
        let releaseAdopt!: () => void
        let adopting = false
        tm.setHistoryProvider(history({ adopt: () => { adopting = true; return new Promise<void>((resolve) => { releaseAdopt = resolve }) } }))
        tm.setPtyDaemon(new PtyDaemonClient(paths, { execPath: electronBinary, entry }), { spawnNew: true })
        const attaching = (tm as any).attachView('del', os.tmpdir(), 80, 24)
        await expect.poll(() => adopting, { timeout: 5_000 }).toBe(true)
        tm.killTerminal('del')
        releaseAdopt()
        await attaching
        await sleep(800)
        const probe = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        expect((await probe.list())?.map((t) => t.id), 'the deleted session\'s shell is gone').toEqual([])
        probe.disconnect()
    })

    test('6b: a session deleted before any view asked for it leaves no shell in the daemon', async () => {
        const { paths, owner } = await daemonWith([{ id: 'early', script: 'sleep 120' }, { id: 'kept', script: 'sleep 120' }])
        owner.disconnect()
        const tm = new TerminalManager()
        tm.setHistoryProvider(history())
        tm.setPtyDaemon(new PtyDaemonClient(paths, { execPath: electronBinary, entry }), { spawnNew: true })
        await (tm as any).adoptable
        tm.killTerminal('early')
        await sleep(800)
        const probe = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        expect((await probe.list())?.map((t) => t.id), 'only the deleted one ends').toEqual(['kept'])
        probe.disconnect()
    })

    test('8: input typed while a spawn finds the id already running reaches the pty it takes over', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t417-in-'))
        dirs.push(dir)
        const got = path.join(dir, 'got.txt')
        const tm = new TerminalManager()
        // Asked before the other app starts it: not in the takeover list, so this app spawns — and finds it running.
        const { paths } = await daemonWith([])
        let releaseSnapshot!: () => void
        let firstSnapshot = true
        tm.setHistoryProvider(history({
            snapshot: () => {
                if (!firstSnapshot) return Promise.resolve(null)
                firstSnapshot = false
                return new Promise((resolve) => { releaseSnapshot = () => resolve(null) })
            }
        }))
        tm.setPtyDaemon(new PtyDaemonClient(paths, { execPath: electronBinary, entry }), { spawnNew: true })
        await (tm as any).adoptable
        const other = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        await other.spawn({ id: 'run', file: '/bin/sh', args: ['-c', `stty -echo; read l; echo "$l" > '${got}'; sleep 60`], cwd: dir, cols: 80, rows: 24, env: SH_ENV })
        const attaching = (tm as any).attachView('run', dir, 80, 24)
        await expect.poll(() => typeof releaseSnapshot, { timeout: 5_000 }).toBe('function')
        tm.writeInput('run', 'hi\r')
        releaseSnapshot()
        await attaching
        await expect.poll(() => fs.existsSync(got) ? fs.readFileSync(got, 'utf8').trim() : null, { timeout: 5_000, message: 'the typed line reached the running pty' }).toBe('hi')
        expect((tm as any).daemonStartInput.has('run'), 'nothing left queued').toBe(false)
        other.disconnect()
    })
})
