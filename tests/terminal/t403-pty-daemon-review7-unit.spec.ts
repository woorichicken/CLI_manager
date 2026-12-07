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
 * T403 — the seventh cross review of the terminal daemon (DeepSeek, 12-07, on 0b540267, read against Orca 04039cd — MIT,
 * Copyright (c) 2026 Lovecast Inc.). Electron-less, as T401.
 *
 *  1 — «a daemon is there» is read from daemon.pid alone: a live process under that pid that is not our daemon (a
 *      recycled pid, or a daemon of an older protocol, whose socket is not ours) makes the startup list «silent» and
 *      every session waits 30 s. Orca: identity is pid + start time + command line (endpoint/identity/daemon-pid-
 *      identity.ts:71-100), and a connect that fails with ENOENT or ECONNREFUSED proves the daemon gone
 *      (endpoint/identity/daemon-endpoint-errors.ts:13-21).
 *  2 — a reattach (after a gap or a dropped connection) that times out once ends the pty as «the program ended»
 *      (exit -1) — the shell runs on in the daemon, keys still reach it, its output is dropped. Orca does not read a
 *      timeout as death (daemon-endpoint-errors.ts:13-21) and attaches again (providers/lifecycle/daemon-pty-daemon-
 *      recovery.ts).
 *  3 — a kill sent while the connection is down is dropped, and the recovery attaches to that pty again: the deleted
 *      session's shell lives on in the daemon. Orca's kill is fenced and retried (terminal-host/terminal-host-fenced-
 *      termination.ts, server/daemon-terminal-kill.ts). With no other pty to recover, nothing even reconnects.
 * 3c — the same for Cmd+K: the clear is dropped and the reattach brings the cleared output back.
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t403-${name}-`))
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
        snapshot: (id: string) => mirror.snapshot(id),
        clear: () => undefined,
        adopt: (id: string, snapshot: { data: string; cols: number; rows: number; title?: string | null }) =>
            mirror.adopt(id, { cols: snapshot.cols, rows: snapshot.rows }, snapshot.data, snapshot.title ?? null)
    } as Parameters<InstanceType<typeof TerminalManager>['setHistoryProvider']>[0])
    return { tm, mirror, exits }
}

function mirrorText(mirror: InstanceType<typeof TerminalMirror>, id: string): string {
    const term = (mirror as unknown as { mirrors: Map<string, { term: Terminal }> }).mirrors.get(id)?.term
    if (!term) return ''
    const b = term.buffer.active
    const lines: string[] = []
    for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '')
    return lines.join('\n')
}

/** Runs `fn` in test mode for this user data (so a daemon it starts honours the test-only knobs). */
async function inTestMode<T>(userData: string, fn: () => Promise<T>): Promise<T> {
    const saved = process.env.CLIMANGER_TEST_USERDATA
    process.env.CLIMANGER_TEST_USERDATA = userData
    try {
        return await fn()
    } finally {
        if (saved === undefined) delete process.env.CLIMANGER_TEST_USERDATA
        else process.env.CLIMANGER_TEST_USERDATA = saved
    }
}

test.describe('T403 pty daemon seventh review (unit)', () => {
    test.afterEach(cleanup)

    test('1: a live process under daemon.pid that is not our daemon does not hold the start for 30 s', async () => {
        test.setTimeout(60_000)
        const userData = tempDir('foreignpid')
        const paths = ptyDaemonPaths(userData)
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        // What a daemon of an older protocol (or a recycled pid) leaves: a token, a pid that runs, no socket of ours.
        fs.writeFileSync(paths.token, 'x'.repeat(64), { mode: 0o600 })
        fs.writeFileSync(path.join(paths.dir, 'daemon.pid'), `${process.pid}\nold-generation\n`, { mode: 0o600 })
        // A recycled pid: the identity our daemon left names that pid and this protocol, but another start time.
        fs.writeFileSync(path.join(paths.dir, 'daemon.identity'), JSON.stringify({ pid: process.pid, protocol: protocol.PTY_DAEMON_PROTOCOL, startedAtMs: Date.now() - 86_400_000 }), { mode: 0o600 })
        const { tm } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        expect(app.daemonAlive(), 'the runner is not our daemon').toBe(false)
        const started = Date.now()
        const result = await inTestMode(userData, async () => {
            tm.setPtyDaemon(app, { spawnNew: true })
            return (tm as any).attachView('x', os.tmpdir(), 80, 24)
        })
        const took = Date.now() - started
        if (app.daemon) pids.push(app.daemon.pid)
        expect(result.existed).toBe(false)
        expect(tm.ptyOwner('x'), 'started').not.toBeNull()
        expect(took, `the session started after ${took} ms`).toBeLessThan(5_000)
    })

    test('2: a reattach the daemon does not answer in time waits for it — the program has not ended', async () => {
        test.setTimeout(90_000)
        const { paths } = await startDaemon()
        const { tm, mirror, exits } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        await (tm as any).attachView('x', os.tmpdir(), 80, 24)
        const p = (tm as any).terminals.get('x')
        expect(p.owner).toBe('daemon')
        const daemonPid = app.daemon!.pid
        // The reattach a keep-tail gap starts (dispatch 'gap'), with the daemon stopped past the request timeout.
        process.kill(daemonPid, 'SIGSTOP')
        const reattaching = app.reattach(p)
        await sleep(11_000)
        process.kill(daemonPid, 'SIGCONT')
        await reattaching
        expect(exits.filter((e) => e.id === 'x').map((e) => e.exit), 'no exit').toEqual([])
        expect(tm.writeInput('x', 'echo AFTER-$((1+1))\r')).toBe(true)
        await expect.poll(() => mirrorText(mirror, 'x'), { timeout: 10_000, message: "the shell's answer in main's mirror" }).toMatch(/^AFTER-2/m)
    })

    test('3: a session deleted while the connection is down ends its pty once the connection is back', async () => {
        test.setTimeout(60_000)
        const { paths } = await startDaemon()
        const { tm } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        await (tm as any).attachView('x', os.tmpdir(), 80, 24)
        const shellPid = (tm as any).terminals.get('x').pid as number
        ;(app as any).socket.destroy()
        tm.killTerminal('x')
        const probe = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        await expect.poll(async () => (await probe.list())?.some((t) => t.id === 'x' && !t.exited), { timeout: 10_000, message: 'the pty' }).toBe(false)
        await expect.poll(() => alive(shellPid), { timeout: 5_000, message: 'the shell' }).toBe(false)
        probe.disconnect()
    })

    test('3c: a Cmd+K while the connection is down clears the copy the reattach brings back', async () => {
        test.setTimeout(60_000)
        const { paths } = await startDaemon()
        const { tm, mirror } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        await (tm as any).attachView('x', os.tmpdir(), 80, 24)
        tm.writeInput('x', 'echo BEFORE-$((2+3))\r')
        await expect.poll(() => mirrorText(mirror, 'x'), { timeout: 10_000 }).toMatch(/^BEFORE-5/m)
        ;(app as any).socket.destroy()
        // As terminal-clear: main's history, then the daemon's copy.
        mirror.clear?.('x')
        ;(tm as any).terminals.get('x').clearHistory()
        await waitFor(() => app.connected, (c) => c, 10_000)
        tm.writeInput('x', 'echo AFTER-$((1+1))\r')
        await expect.poll(() => mirrorText(mirror, 'x'), { timeout: 10_000 }).toMatch(/^AFTER-2/m)
        expect(mirrorText(mirror, 'x'), 'the cleared output is not brought back').not.toMatch(/^BEFORE-5/m)
    })
})
