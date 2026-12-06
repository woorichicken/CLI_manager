import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'
import Module from 'module'
import { PtyDaemonClient, ptyDaemonPaths, PtyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import * as protocol from '../../src/main/ptyDaemon/protocol'
import { Terminal } from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import { APP_ROOT } from './helpers'

/**
 * T401 — the sixth cross review of the terminal daemon (DeepSeek, 12-07, on 239775aa, read against Orca 04039cd — MIT,
 * Copyright (c) 2026 Lovecast Inc.). Electron-less, as T399.
 *
 *  1 — a tombstone's last screen is serialized with the alternate screen and the modes: a program that ended in the
 *      alternate screen leaves the restored history in it — the marker's clear wipes it, the new shell draws there
 *      with no scrollback (Orca durable-history-replay-emulator.ts:22-23 excludes both; so does our disk path, forDisk).
 *  2 — a resize asked while the connection was down is dropped, and the reattach keeps the daemon's old size: the view
 *      and the pty stay apart until the window moves again (Orca reports the applied size so the renderer repairs the
 *      drift — daemon-pty-session-control.ts:315-318).
 *  3 — a daemon that is connected but silent: the attach times out, the session is started again in the app and the
 *      daemon's own pty (an agent) is left behind; a startup list that timed out reads «nothing to take over» for good
 *      (Orca: fresh spawns only go elsewhere, an attach goes to the owner — degraded-daemon-fresh-spawn-routing.ts,
 *      daemon-pty-router.ts:198).
 *  4 — an empty token file is never replaced: every start is refused (Orca's daemon writes the token itself, atomically).
 *  5 — a tombstone's last screen is replayed at the view's size, not the size it was taken at (rendering invariant 6;
 *      Orca daemon-durable-history-snapshot.ts:57-63).
 *  6 — shutdown answers once the ptys were sent SIGHUP: a shell that ignores it outlives «Terminate All & Quit» (Orca
 *      kills the group and waits — terminal-host-disposal.ts:72-98, daemon-shutdown-deadline.ts:19-24).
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t401-${name}-`))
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
type IpcHandler = (event: unknown, ...args: any[]) => unknown
/** The last TerminalManager's handlers (each one registers its own). */
const ipcHandlers = new Map<string, IpcHandler>()
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
moduleWithLoad._load = function (request, parent, isMain) {
    if (request === 'node-pty') return {}
    if (request === 'electron') return { ipcMain: { handle: (name: string, fn: IpcHandler) => { ipcHandlers.set(name, fn) }, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
    return realLoad.call(this, request, parent, isMain)
}
// Loaded afresh: another spec in this worker may have loaded it with an electron stub that drops IPC handlers.
for (const key of Object.keys(require.cache)) if (/src[\\/]main[\\/](TerminalManager|TerminalMirror)\.ts$/.test(key)) delete require.cache[key]
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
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




function appWith(seedLastScreen = true): { tm: InstanceType<typeof TerminalManager>; mirror: InstanceType<typeof TerminalMirror>; prepared: Array<{ id: string; cols: number; rows: number; kept: any }> } {
    const tm = new TerminalManager()
    const mirror = new TerminalMirror(tm)
    const prepared: Array<{ id: string; cols: number; rows: number; kept: any }> = []
    const provider = {
        // As index.ts: the last screen kept by the daemon is the restored history, under the marker.
        prepare: async (id: string, cols: number, rows: number, kept?: { data: string; cols: number; rows: number }) => {
            prepared.push({ id, cols, rows, kept })
            if (seedLastScreen && kept?.data) await mirror.seed(id, { cols, rows }, kept.data, 'T401-RESTORED\r\n', { cols: kept.cols, rows: kept.rows })
        },
        snapshot: (id: string) => mirror.snapshot(id),
        clear: () => undefined,
        adopt: (id: string, snapshot: { data: string; cols: number; rows: number; title?: string | null }) =>
            mirror.adopt(id, { cols: snapshot.cols, rows: snapshot.rows }, snapshot.data, snapshot.title ?? null)
    }
    tm.setHistoryProvider(provider as Parameters<typeof tm.setHistoryProvider>[0])
    return { tm, mirror, prepared }
}

function mirrorTerm(mirror: InstanceType<typeof TerminalMirror>, id: string): Terminal {
    return (mirror as unknown as { mirrors: Map<string, { term: Terminal }> }).mirrors.get(id)!.term
}

function bufferText(term: Terminal): string {
    const b = term.buffer.active
    const lines: string[] = []
    for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '')
    return lines.join('\n')
}

async function tombstone(id: string, script: string, size = { cols: 80, rows: 24 }): Promise<PtyDaemonPaths> {
    const { client: keeper, paths } = await startDaemon()
    await keeper.spawn(shell('keep', 'sleep 120'))
    keeper.disconnect()
    const spawner = await raw(paths)
    spawner.send({ t: 'spawn', rid: 1, ...shell(id, script), cols: size.cols, rows: size.rows })
    await expect.poll(() => spawner.lines.some((m) => m.t === 'reply' && m.rid === 1), { timeout: 5_000 }).toBe(true)
    spawner.socket.destroy()
    const probe = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
    await waitFor(() => probe.list(), (l) => Boolean(l?.find((t) => t.id === id)?.exited), 5_000)
    probe.disconnect()
    return paths
}

test.describe('T401 pty daemon sixth review (unit)', () => {
    test.afterEach(cleanup)

    test('1: a tombstone that ended in the alternate screen restores its normal screen, and the new shell is not in alt', async () => {
        const paths = await tombstone('alt', "printf 'NORMAL-%s\\n' $((3+4)); printf '\\033[?1049h\\033[?25lALT-%s\\n' $((6*7)); sleep 0.5; exit 0")
        const { tm, mirror, prepared } = appWith()
        tm.setPtyDaemon(new PtyDaemonClient(paths, { execPath: electronBinary, entry }), { spawnNew: true })
        const result = await (tm as any).attachView('alt', os.tmpdir(), 80, 24)
        expect(result.existed).toBe(false)
        const kept = String(prepared.find((p) => p.id === 'alt')?.kept?.data ?? '')
        expect(kept, 'the last screen kept').toContain('NORMAL-7')
        expect(kept.includes('\x1b[?1049h'), 'without the alternate screen').toBe(false)
        const term = mirrorTerm(mirror, 'alt')
        expect(term.buffer.active.type, "main's mirror is on the normal screen").toBe('normal')
        expect(bufferText(term)).toContain('NORMAL-7')
        expect(bufferText(term).indexOf('T401-RESTORED'), 'under the marker').toBeGreaterThan(bufferText(term).indexOf('NORMAL-7'))
    })

    test('2: a resize asked while the connection was down reaches the pty once it is back', async () => {
        const { paths } = await startDaemon()
        const { tm } = appWith()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        await (tm as any).attachView('x', os.tmpdir(), 80, 24)
        expect(tm.getSize('x')).toEqual({ cols: 80, rows: 24 })
        ;(app as any).socket.destroy()
        // The visible view resizes while there is no connection.
        await ipcHandlers.get('terminal-resize')!({}, 'x', 100, 30)
        const probe = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        await expect.poll(async () => (await probe.list())?.find((t) => t.id === 'x')?.cols, { timeout: 10_000, message: 'the pty' }).toBe(100)
        expect((await probe.list())?.find((t) => t.id === 'x')?.rows).toBe(30)
        expect(tm.getSize('x'), 'what main reports').toEqual({ cols: 100, rows: 30 })
        probe.disconnect()
    })

    test('3a: an attach to a daemon that is connected but silent waits for it — no second shell', async () => {
        test.setTimeout(120_000)
        const { client: other, paths } = await startDaemon()
        const first = await other.spawn(shell('x', 'sleep 120'))
        const daemonPid = other.daemon!.pid
        other.disconnect()
        const { tm } = appWith()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        await (tm as any).adoptable
        process.kill(daemonPid, 'SIGSTOP')
        const attaching = (tm as any).attachView('x', os.tmpdir(), 80, 24)
        // Past both the attach and a spawn's request timeout.
        await sleep(22_000)
        process.kill(daemonPid, 'SIGCONT')
        const result = await attaching
        expect(result.existed, 'taken over').toBe(true)
        expect(tm.ptyOwner('x'), 'in the daemon').toBe('daemon')
        const listed = (await app.list())?.filter((t) => t.id === 'x') ?? []
        expect(listed.map((t) => t.pid), 'the one pty there was').toEqual([first.pid])
    })

    test('3b: a startup list the daemon did not answer is asked again, not read as «nothing to take over»', async () => {
        test.setTimeout(120_000)
        const { client: other, paths } = await startDaemon()
        const first = await other.spawn(shell('x', 'sleep 120'))
        const daemonPid = other.daemon!.pid
        other.disconnect()
        process.kill(daemonPid, 'SIGSTOP')
        const { tm } = appWith()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        const attaching = (tm as any).attachView('x', os.tmpdir(), 80, 24)
        await sleep(14_000)
        process.kill(daemonPid, 'SIGCONT')
        const result = await attaching
        expect(result.existed, 'taken over').toBe(true)
        expect(tm.ptyOwner('x')).toBe('daemon')
        const listed = (await app.list())?.filter((t) => t.id === 'x') ?? []
        expect(listed.map((t) => t.pid)).toEqual([first.pid])
    })

    test('4: an empty token file is replaced, and the daemon starts', async () => {
        const userData = tempDir('emptytoken')
        const paths = ptyDaemonPaths(userData)
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        fs.writeFileSync(paths.token, '', { mode: 0o600 })
        const saved = process.env.CLIMANGER_TEST_USERDATA
        process.env.CLIMANGER_TEST_USERDATA = userData
        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        try {
            await client.ensure()
        } finally {
            if (saved === undefined) delete process.env.CLIMANGER_TEST_USERDATA
            else process.env.CLIMANGER_TEST_USERDATA = saved
        }
        pids.push(client.daemon!.pid)
        expect(fs.readFileSync(paths.token, 'utf8').trim().length).toBeGreaterThan(0)
        expect(fs.statSync(paths.token).mode & 0o777).toBe(0o600)
        client.disconnect()
    })

    test('5: a last screen taken at 120 columns is replayed at 120, then resized to the view', async () => {
        const taken = new Terminal({ cols: 120, rows: 10, allowProposedApi: true })
        const serializer = new SerializeAddon()
        taken.loadAddon(serializer as any)
        await new Promise<void>((resolve) => taken.write('LEFT\x1b[111GRIGHT\r\nNEXT LINE\r\n', () => resolve()))
        const data = serializer.serialize({ scrollback: 1000, excludeAltBuffer: true, excludeModes: true })
        const tm = new TerminalManager()
        const mirror = new TerminalMirror(tm)
        await mirror.seed('s', { cols: 80, rows: 24 }, data, 'T401-RESTORED\r\n', { cols: 120, rows: 10 })
        const term = mirrorTerm(mirror, 's')
        expect(term.cols).toBe(80)
        const logical = mirror.logicalTail('s', 50).join('\n')
        expect(logical, 'the line as it was: RIGHT at column 111').toContain('LEFT' + ' '.repeat(106) + 'RIGHT')
    })

    test('6: shutdown ends a shell that ignores SIGHUP and SIGTERM before it answers', async () => {
        test.setTimeout(60_000)
        const { client } = await startDaemon()
        const daemonPid = client.daemon!.pid
        const p = await client.spawn(shell('stubborn', "trap '' HUP TERM; while :; do sleep 1; done"))
        pids.push(p.pid)
        await sleep(300)
        await client.shutdown()
        expect(alive(p.pid), 'the shell is gone once shutdown answered').toBe(false)
        await expect.poll(() => alive(daemonPid), { timeout: 5_000 }).toBe(false)
    })
})
