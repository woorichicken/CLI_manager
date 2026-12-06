import { test, expect } from '@playwright/test'
import { PTY_DAEMON_PROTOCOL } from '../../src/main/ptyDaemon/protocol'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'
import { EventEmitter } from 'events'
import { spawn, execFileSync } from 'child_process'
import { randomBytes } from 'crypto'
import { PtyDaemonClient, ptyDaemonPaths, PtyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { APP_ROOT } from './helpers'

/**
 * T379 — the terminal daemon (decision 0023) against the cross review of 384feb17 (2026-12-06), without Electron:
 * the built out/main/ptyDaemon.js run as Electron-in-Node, driven by the app's real client and by raw sockets.
 *
 *  R1  an endpoint that accepts but never says hello (or closes first) must not hang the app's start: list() gives up,
 *      ensure() fails within its launch deadline.
 *  R4  the window title (OSC 0/2) a program set while the app was away reaches the next app: OpenCode names its
 *      session there, and OpencodeSessionSync reads it from main's mirror.
 *  S1  a pty one client ends is reported ended to every other client attached to it.
 *  S2  the frame limit is in bytes, a message that is not an object closes only that connection, and a line is never
 *      handled twice.
 *  R5  two daemons started at once: one endpoint, one owner — the loser exits and never unlinks the winner's socket.
 *  R6  a client that stops reading cannot grow the daemon without bound; its quiet siblings keep flowing.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const entry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

function timed<T>(promise: Promise<T>): Promise<{ value?: T; error?: unknown; ms: number }> {
    const started = Date.now()
    return promise.then(
        (value) => ({ value, ms: Date.now() - started }),
        (error) => ({ error, ms: Date.now() - started })
    )
}

/** A raw protocol client: hello with the token, then lines in and out. */
async function rawClient(paths: PtyDaemonPaths): Promise<{ socket: net.Socket; lines: any[]; closed: () => boolean; send: (text: string) => void }> {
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
    socket.write(JSON.stringify({ t: 'hello', token, protocol: PTY_DAEMON_PROTOCOL }) + '\n')
    await expect.poll(() => lines.length, { timeout: 5_000 }).toBeGreaterThan(0)
    expect(lines[0]).toMatchObject({ t: 'hello', ok: true })
    return { socket, lines, closed: () => isClosed, send: (text) => socket.write(text) }
}

test.describe('T379 pty daemon review fixes (unit)', () => {
    const dirs: string[] = []
    const pids: number[] = []
    const servers: net.Server[] = []

    test.afterEach(async () => {
        for (const server of servers.splice(0)) server.close()
        for (const pid of pids.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    async function startClient(env: Record<string, string> = {}): Promise<{ client: PtyDaemonClient; paths: PtyDaemonPaths }> {
        // Test mode for the daemon: it reads its clock settings (STALL_MS, IDLE_MS) only then.
        env = { CLIMANGER_TEST_USERDATA: 'pty-daemon-test', ...env }
        const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t379-'))
        dirs.push(userData)
        const saved = { ...process.env }
        Object.assign(process.env, env)
        const paths = ptyDaemonPaths(userData)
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

    /** An endpoint that accepts connections and then does `behaviour` instead of answering hello. */
    function fakeEndpoint(behaviour: 'silent' | 'fin'): PtyDaemonPaths {
        const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t379-fake-'))
        dirs.push(userData)
        const paths = ptyDaemonPaths(userData)
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        fs.mkdirSync(path.dirname(paths.socket), { recursive: true, mode: 0o700 })
        fs.writeFileSync(paths.token, 'f'.repeat(64) + '\n', { mode: 0o600 })
        const server = net.createServer((socket) => {
            socket.on('error', () => undefined)
            if (behaviour === 'fin') socket.end()
        })
        server.listen(paths.socket)
        servers.push(server)
        return paths
    }

    for (const behaviour of ['silent', 'fin'] as const) {
        test(`R1: an endpoint that ${behaviour === 'silent' ? 'never answers hello' : 'closes before hello'} does not hang list() or ensure()`, async () => {
            const paths = fakeEndpoint(behaviour)
            await new Promise((resolve) => setTimeout(resolve, 100))
            const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
            const listed = await timed(client.list())
            expect(listed.value, 'no daemon to list').toBeNull()
            expect(listed.ms, 'list() gives up quickly').toBeLessThan(4_000)
            const ensured = await timed(client.ensure())
            expect(ensured.error, 'ensure() fails instead of hanging').toBeTruthy()
            expect(ensured.ms, 'within the launch deadline').toBeLessThan(15_000)
        })
    }

    test('R4: the title a program set reaches the next client with the history, and main\'s mirror keeps it', async () => {
        const { client, paths } = await startClient()
        const title = 'OC | Refactor the parser'
        const p = await client.spawn({
            id: 'oc', file: '/bin/sh', args: ['-c', `printf '\\033]0;${title}\\007hello\\r\\n'; sleep 30`],
            cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' }
        })
        pids.push(p.pid)
        let seen = ''
        p.onData((d) => { seen += d })
        await expect.poll(() => seen.includes('hello'), { timeout: 10_000 }).toBe(true)
        const next = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        const taken = await next.attach('oc')
        expect((taken!.attach as { title?: string | null }).title, 'the attach answer carries the title').toBe(title)

        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 80, rows: 24 }), hasTerminal: () => true } as never)
        await mirror.adopt('oc', { cols: taken!.attach.cols, rows: taken!.attach.rows }, taken!.attach.snapshot, (taken!.attach as { title?: string | null }).title ?? null)
        expect(mirror.title('oc'), 'main\'s mirror has the title without the program sending it again').toBe(title)
        next.disconnect()
        client.shutdown()
    })

    test('S1: a pty one client ends is reported ended, once, to the other client attached to it', async () => {
        const { client, paths } = await startClient()
        const p = await client.spawn({ id: 'shared', file: '/bin/sh', args: ['-c', 'sleep 60'], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' } })
        pids.push(p.pid)
        const other = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        const taken = await other.attach('shared')
        taken!.pty.confirmAttached()
        const exits: unknown[] = []
        taken!.pty.onExit((e) => exits.push(e))
        p.kill()
        await expect.poll(() => exits.length, { timeout: 5_000 }).toBe(1)
        await new Promise((resolve) => setTimeout(resolve, 500))
        expect(exits, 'once').toHaveLength(1)
        expect(alive(p.pid)).toBe(false)
        other.disconnect()
        client.shutdown()
    })

    test('S2: a line is handled once even when a later line in the same read is not a message, and that connection is closed', async () => {
        const { client, paths } = await startClient()
        const raw = await rawClient(paths)
        raw.send(JSON.stringify({ t: 'list', rid: 41 }) + '\nnull\n')
        await expect.poll(() => raw.closed(), { timeout: 5_000 }).toBe(true)
        expect(raw.lines.filter((l) => l.rid === 41), 'answered once').toHaveLength(1)
        // The daemon is still there for everyone else.
        expect(await client.list()).toEqual([])
        const again = await rawClient(paths)
        again.send(JSON.stringify({ t: 'list', rid: 7 }) + '\n')
        await expect.poll(() => again.lines.filter((l) => l.rid === 7).length, { timeout: 5_000 }).toBe(1)
        again.send('{"t":"list","rid":8}\n')
        await new Promise((resolve) => setTimeout(resolve, 300))
        expect(again.lines.filter((l) => l.rid === 7), 'not handled again with the next read').toHaveLength(1)
        again.socket.destroy()
        client.shutdown()
    })

    test('S2: the frame limit counts bytes — 66 MB of Hangul without a newline closes that connection', async () => {
        const { client, paths } = await startClient()
        const raw = await rawClient(paths)
        // 22 M characters (under the 64 M limit as a string length), 66 MB as UTF-8 (over it).
        const block = '가'.repeat(1 << 20)
        for (let i = 0; i < 22; i++) raw.send(block)
        await expect.poll(() => raw.closed(), { timeout: 20_000 }).toBe(true)
        expect(await client.list(), 'the daemon keeps serving').toEqual([])
        client.shutdown()
    })
    test('R5: two daemons started at once leave one endpoint and one owner; the loser exits', async () => {
        for (let round = 0; round < 6; round++) {
            const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t379-race-'))
            dirs.push(userData)
            const paths = ptyDaemonPaths(userData)
            fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
            fs.writeFileSync(paths.token, randomBytes(32).toString('hex') + '\n', { mode: 0o600 })
            const env = {
                ...process.env,
                ELECTRON_RUN_AS_NODE: '1',
                CLIMANAGER_PTY_DAEMON_DIR: paths.dir,
                CLIMANAGER_PTY_DAEMON_SOCKET: paths.socket,
                // A loser left running would otherwise go quietly after 10 s, hiding the race.
                CLIMANAGER_PTY_DAEMON_IDLE_MS: '120000'
            }
            const both = [0, 1].map(() => spawn(electronBinary, [entry], { env, stdio: 'ignore', detached: true }))
            for (const child of both) pids.push(child.pid!)
            await new Promise((resolve) => setTimeout(resolve, 2500))
            const living = both.filter((child) => alive(child.pid!)).map((child) => child.pid!)
            const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
            const listed = await client.list()
            const serving = client.daemon?.pid
            client.disconnect()
            expect({ round, living: living.length, listed: listed !== null }, 'one daemon left, and it answers').toEqual({ round, living: 1, listed: true })
            expect(serving, 'the endpoint is the living daemon').toBe(living[0])
            expect(Number(fs.readFileSync(path.join(paths.dir, 'daemon.pid'), 'utf8').split('\n')[0]), 'daemon.pid names it').toBe(living[0])
            for (const pid of living) process.kill(pid, 'SIGKILL')
        }
    })

    test('R6: a client that stops reading does not grow the daemon without bound; a quiet sibling keeps flowing and the stalled ones get a tail, not a hang-up', async () => {
        const { client, paths } = await startClient({ CLIMANAGER_PTY_DAEMON_STALL_MS: '3000' })
        const daemonPid = client.daemon!.pid
        const flood = await client.spawn({ id: 'flood', file: '/bin/sh', args: ['-c', 'exec yes 0123456789abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ'], cwd: os.tmpdir(), cols: 120, rows: 40, env: { PATH: '/usr/bin:/bin' } })
        const quiet = await client.spawn({ id: 'quiet', file: '/bin/sh', args: ['-c', 'i=0; while true; do i=$((i+1)); echo "TICK $i"; sleep 0.1; done'], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' } })
        pids.push(flood.pid, quiet.pid)
        let floodBytes = 0
        let ticks = 0
        flood.onData((d) => { floodBytes += d.length })
        quiet.onData((d) => { ticks += (d.match(/TICK/g) ?? []).length })

        // One stalls after confirming its attach; one never confirms (its output is held for it).
        const stalled = await rawClient(paths)
        stalled.send(JSON.stringify({ t: 'attach', rid: 1, id: 'flood' }) + '\n')
        await expect.poll(() => stalled.lines.some((l) => l.rid === 1), { timeout: 10_000 }).toBe(true)
        stalled.send(JSON.stringify({ t: 'attached', id: 'flood' }) + '\n')
        stalled.socket.pause()
        const holding = await rawClient(paths)
        holding.send(JSON.stringify({ t: 'attach', rid: 2, id: 'flood' }) + '\n')

        const rss = (): number => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(daemonPid)]).toString().trim()) * 1024
        const samples: number[] = []
        const ticksAt: number[] = []
        for (let i = 0; i < 16; i++) {
            await new Promise((resolve) => setTimeout(resolve, 500))
            samples.push(rss())
            ticksAt.push(ticks)
        }
        const floodAfterShed = floodBytes
        await new Promise((resolve) => setTimeout(resolve, 1000))
        test.info().annotations.push({ type: 'rss', description: JSON.stringify({ mb: samples.map((b) => Math.round(b / 1048576)), ticks: ticksAt, floodMB: Math.round(floodBytes / 1048576) }) })
        expect(Math.max(...samples), 'daemon memory stays bounded (under 400 MB)').toBeLessThan(400 * 1048576)
        expect(ticksAt.at(-1)! - ticksAt[3], 'the quiet session keeps flowing').toBeGreaterThan(30)
        // Orca's keep-tail (2026-12-07): the stalled clients stay connected, their queues were trimmed, and reading
        // again starts with a gap before the tail — the old daemon hung them up and ended every session they had.
        expect(floodBytes, 'the reading client still gets the flood after the stalled ones were released').toBeGreaterThan(floodAfterShed)
        stalled.socket.resume()
        await expect.poll(() => stalled.lines.some((l) => l.t === 'gap' && l.id === 'flood'), { timeout: 10_000, message: 'the stalled client is told what it missed' }).toBe(true)
        expect(stalled.closed(), 'the client that stopped reading is not hung up').toBe(false)
        holding.send(JSON.stringify({ t: 'attached', id: 'flood' }) + '\n')
        await expect.poll(() => holding.lines.some((l) => l.t === 'gap' && l.id === 'flood'), { timeout: 10_000, message: 'the late confirmation gets a gap, then the tail' }).toBe(true)
        expect(holding.closed(), 'the client that confirmed late is not hung up').toBe(false)
        expect(alive(daemonPid)).toBe(true)
        client.shutdown()
    })
})
