import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'
import Module from 'module'
import { PtyDaemonClient, ptyDaemonPaths, PtyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import * as protocol from '../../src/main/ptyDaemon/protocol'
import { execFileSync } from 'child_process'
import { APP_ROOT } from './helpers'

/**
 * T399 — the fifth cross review of the terminal daemon (DeepSeek, 12-07, on 74b04f87, read against Orca 04039cd —
 * MIT, Copyright (c) 2026 Lovecast Inc.). Electron-less, as T398.
 *
 *  1 — an exited pty kept as a tombstone is taken over as if it ran (`existed: true`), so the session's start or resume
 *      command is never typed: without the daemon the same session restores its history and resumes (0008, T29).
 *  2 — `attached {id}` confirms the first unconfirmed queue of that id on the client: after another app killed and
 *      started the id again, a client holding the old incarnation's queue confirms that one, and the new one stays held
 *      for good — output stops, input still works (Orca: an attach detaches the client's earlier one and the
 *      confirmation names it — terminal-host-session-create.ts:68-70, sessions/session.ts:192-208).
 *  3 — before hello a line may grow to 64 MiB (Orca reads the hello within 64 KiB — framing.rs:6, server.rs:334).
 *  4 — after a reattach main's mirror is at the daemon's size but `getSize` (phone, Control API) is not.
 *  6a — a daemon that is alive but does not answer costs every new terminal the whole launch wait (Orca routes fresh
 *      spawns to the app for 30 s after a failed probe — degraded-daemon-fresh-spawn-routing.ts:4).
 *  6b — «Terminate All & Quit» sends `shutdown` and quits: output still queued in the app is thrown away with it, and
 *      so is the shutdown (Orca answers shutdown after the sessions are disposed — daemon-shutdown-requests.ts:29-56).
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

interface Raw {
    socket: net.Socket
    lines: any[]
    closed: () => boolean
    send: (message: unknown) => void
}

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

function shell(id: string, script: string): Omit<Extract<protocol.ClientMessage, { t: 'spawn' }>, 't' | 'rid'> {
    return { id, file: '/bin/sh', args: ['-c', script], cwd: os.tmpdir(), cols: 80, rows: 24, env: SH_ENV }
}

const dirs: string[] = []
const pids: number[] = []
const sockets: net.Socket[] = []

function cleanup(): void {
    for (const socket of sockets.splice(0)) socket.destroy()
    for (const pid of pids.splice(0)) {
        try {
            process.kill(pid, 'SIGCONT')
            process.kill(pid, 'SIGKILL')
        } catch { /* gone */ }
    }
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
}

function tempDir(name: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t399-${name}-`))
    dirs.push(dir)
    return dir
}

/**
 * A daemon of its own and a client on it. `env` is the daemon's environment over this process's: undefined removes
 * a variable. Test mode (CLIMANGER_TEST_USERDATA) is on unless the caller removes it.
 */
async function startDaemon(env: Record<string, string | undefined> = {}): Promise<{ client: PtyDaemonClient; paths: PtyDaemonPaths }> {
    const userData = tempDir('ud')
    const paths = ptyDaemonPaths(userData)
    const wanted: Record<string, string | undefined> = { CLIMANGER_TEST_USERDATA: userData, ...env }
    const saved = { ...process.env }
    for (const [key, value] of Object.entries(wanted)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    }
    const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
    try {
        await client.ensure()
    } finally {
        for (const key of Object.keys(wanted)) {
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

// ── TerminalManager with the real TerminalMirror (1) ──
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
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TerminalMirror } = require('../../src/main/TerminalMirror') as typeof import('../../src/main/TerminalMirror')
moduleWithLoad._load = realLoad

async function waitFor<T>(read: () => T | Promise<T>, ok: (v: T) => boolean, ms: number): Promise<T> {
    const until = Date.now() + ms
    let v = await read()
    while (!ok(v) && Date.now() < until) {
        await sleep(100)
        v = await read()
    }
    return v
}

function appWithMirror(): { tm: InstanceType<typeof TerminalManager>; mirror: InstanceType<typeof TerminalMirror>; exits: Array<{ id: string; exit: any }> } {
    const tm = new TerminalManager()
    const mirror = new TerminalMirror(tm)
    const exits: Array<{ id: string; exit: any }> = []
    tm.events.on('exited', (id: string, exit: any) => exits.push({ id, exit }))
    tm.setHistoryProvider({
        prepare: async () => undefined,
        snapshot: async () => null,
        clear: () => undefined,
        adopt: (id, snapshot) => mirror.adopt(id, { cols: snapshot.cols, rows: snapshot.rows }, snapshot.data, snapshot.title ?? null)
    })
    return { tm, mirror, exits }
}


function appWith(prepared: Array<{ id: string; kept: any }>): { tm: InstanceType<typeof TerminalManager>; mirror: InstanceType<typeof TerminalMirror> } {
    const tm = new TerminalManager()
    const mirror = new TerminalMirror(tm)
    const provider = {
        prepare: async (id: string, _cols: number, _rows: number, kept?: unknown) => {
            prepared.push({ id, kept })
        },
        snapshot: (id: string) => mirror.snapshot(id),
        clear: () => undefined,
        adopt: (id: string, snapshot: { data: string; cols: number; rows: number; title?: string | null }) =>
            mirror.adopt(id, { cols: snapshot.cols, rows: snapshot.rows }, snapshot.data, snapshot.title ?? null)
    }
    tm.setHistoryProvider(provider as Parameters<typeof tm.setHistoryProvider>[0])
    return { tm, mirror }
}

const GEN_A = 'a'.repeat(16)
const GEN_B = 'b'.repeat(16)

test.describe('T399 pty daemon fifth review (unit)', () => {
    test.afterEach(cleanup)

    test('1: a tombstone is not taken over as running — its last screen is the history, and a new shell starts', async () => {
        const { client: keeper, paths } = await startDaemon()
        await keeper.spawn(shell('keep', 'sleep 120'))
        keeper.disconnect()
        const spawner = await raw(paths)
        spawner.send({ t: 'spawn', rid: 1, ...shell('ended', "printf 'LAST-SCREEN-OF-ENDED\\n'; sleep 0.5; exit 0") })
        await expect.poll(() => spawner.lines.some((m) => m.t === 'reply' && m.rid === 1), { timeout: 5_000 }).toBe(true)
        spawner.socket.destroy()
        const probe = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        const before = await waitFor(() => probe.list(), (l) => Boolean(l?.find((t) => t.id === 'ended')?.exited), 5_000)
        const old = before!.find((t) => t.id === 'ended')!
        expect(old.exited, 'a tombstone waits for the next app').not.toBeNull()
        probe.disconnect()

        const prepared: Array<{ id: string; kept: any }> = []
        const { tm } = appWith(prepared)
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        const result = await (tm as any).attachView('ended', os.tmpdir(), 80, 24)
        expect(result.existed, 'not a running session: its start or resume command is typed').toBe(false)
        const now = await waitFor(() => app.list(), (l) => l?.find((t) => t.id === 'ended')?.exited === null, 5_000)
        const fresh = now!.find((t) => t.id === 'ended')!
        expect(fresh.exited, 'a new shell runs under the id').toBeNull()
        expect(fresh.gen).not.toBe(old.gen)
        const laid = prepared.find((p) => p.id === 'ended')?.kept
        expect(String(laid?.data ?? ''), 'its last screen is laid down as the restored history').toContain('LAST-SCREEN-OF-ENDED')
    })

    test('2: a confirmation after another app restarted the id releases the new incarnation, not the old', async () => {
        const { paths } = await startDaemon()
        const a = await raw(paths)
        const loop = (tag: string): string => `while :; do printf '${tag}\\n'; sleep 0.1; done`
        a.send({ t: 'spawn', rid: 1, gen: GEN_A, ...shell('x', loop('OLD-INCARNATION')) })
        await expect.poll(() => a.lines.some((m) => m.t === 'reply' && m.rid === 1 && m.ok), { timeout: 5_000 }).toBe(true)
        const b = await raw(paths)
        b.send({ t: 'attach', rid: 1, id: 'x' })
        await expect.poll(() => b.lines.find((m) => m.t === 'reply' && m.rid === 1)?.attach?.gen, { timeout: 5_000 }).toBe(GEN_A)
        // B has not confirmed. Another app ends the id and starts it again.
        a.send({ t: 'kill', id: 'x', gen: GEN_A })
        await sleep(400)
        a.send({ t: 'spawn', rid: 2, gen: GEN_B, ...shell('x', loop('NEW-INCARNATION')) })
        await expect.poll(() => a.lines.some((m) => m.t === 'reply' && m.rid === 2 && m.ok), { timeout: 5_000 }).toBe(true)
        b.send({ t: 'attach', rid: 2, id: 'x' })
        await expect.poll(() => b.lines.find((m) => m.t === 'reply' && m.rid === 2)?.attach?.gen, { timeout: 5_000 }).toBe(GEN_B)
        b.send({ t: 'attached', id: 'x', gen: GEN_B })
        await expect
            .poll(() => b.lines.some((m) => m.t === 'output' && m.gen === GEN_B), { timeout: 4_000, message: 'the new incarnation reaches B' })
            .toBe(true)
    })

    test('3: before hello a line longer than 64 KiB closes the connection', async () => {
        const { paths } = await startDaemon()
        const socket = net.connect(paths.socket)
        sockets.push(socket)
        let closed = false
        socket.on('close', () => { closed = true })
        socket.on('error', () => undefined)
        await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
        const chunk = 'x'.repeat(64 * 1024)
        for (let i = 0; i < 16 && !closed; i++) {
            socket.write(chunk)
            await sleep(20)
        }
        await expect.poll(() => closed, { timeout: 2_000, message: 'closed long before the hello deadline' }).toBe(true)
    })

    test('4: after a reattach getSize is the size the daemon answered', async () => {
        const { client: other, paths } = await startDaemon()
        const prepared: Array<{ id: string; kept: any }> = []
        const { tm } = appWith(prepared)
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        await (tm as any).attachView('x', os.tmpdir(), 80, 24)
        expect(tm.getSize('x')).toEqual({ cols: 80, rows: 24 })
        // Another app resizes the pty (R7), then this app's connection drops and it reattaches.
        await other.ensure()
        other.send({ t: 'resize', id: 'x', cols: 120, rows: 40 })
        await sleep(300)
        ;(app as any).socket.destroy()
        await expect.poll(() => tm.getSize('x'), { timeout: 5_000 }).toEqual({ cols: 120, rows: 40 })
    })

    test('6a: a daemon that is alive but silent costs one launch wait, not one per terminal', async () => {
        test.setTimeout(90_000)
        const { client: first, paths } = await startDaemon()
        const stopped = first.daemon!.pid
        first.disconnect()
        process.kill(stopped, 'SIGSTOP')
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        // New terminals (spawns): since the sixth review the wait is remembered for fresh spawns only — an attach still
        // goes to the daemon that holds the session (T401 3a).
        const t0 = Date.now()
        await expect(app.spawn(shell('n1', 'sleep 60'))).rejects.toThrow()
        const firstWait = Date.now() - t0
        const t1 = Date.now()
        await expect(app.spawn(shell('n2', 'sleep 60'))).rejects.toThrow()
        const secondWait = Date.now() - t1
        process.kill(stopped, 'SIGCONT')
        console.log(`T399 6a: first ${firstWait} ms, second ${secondWait} ms`)
        expect(firstWait, 'the first try waits for the daemon').toBeGreaterThan(1_000)
        expect(secondWait, 'the next terminal does not wait again').toBeLessThan(500)
    })

    test('6b: shutdown reaches the daemon although the app goes right after it', async () => {
        test.setTimeout(60_000)
        const { client, paths } = await startDaemon()
        const daemonPid = client.daemon!.pid
        const p = await client.spawn(shell('busy', 'sleep 120'))
        const shellPid = p.pid
        pids.push(shellPid)
        // The daemon is busy elsewhere for a moment: what the app writes stays in its own buffer.
        process.kill(daemonPid, 'SIGSTOP')
        const line = 'y'.repeat(4096)
        for (let i = 0; i < 500; i++) p.write(line)
        setTimeout(() => process.kill(daemonPid, 'SIGCONT'), 1_500)
        // «Terminate All & Quit»: whatever shutdown returns is awaited, then the app is gone.
        await Promise.resolve((client as any).shutdown())
        ;(client as any).socket?.destroy()
        await expect.poll(() => alive(daemonPid), { timeout: 10_000, message: 'the daemon ended' }).toBe(false)
        expect(alive(shellPid), 'and its shell with it').toBe(false)
        void paths
    })
})
