// Shared setup for the Orca daemon test port (T412). Not a test group: the group files import it.
//
// The daemon under test is the built out/main/ptyDaemon.js, run as Electron-in-Node (ELECTRON_RUN_AS_NODE=1) the way
// PtyDaemonClient starts it — the same setup as T409 «pty daemon protocol» and T414. Every test gets its own temp
// userData (`climanger-t412-*`); every daemon and shell pid a test learns is SIGKILLed after it, and planted servers
// are closed. Fake daemons answer with made-up pids that are never put in `pids` (a SIGKILL to them could hit a
// real process).
import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'
import { spawn, ChildProcess } from 'child_process'
import { randomBytes } from 'crypto'
import { PtyDaemonClient, ptyDaemonPaths, PtyDaemonPaths } from '../../../src/main/ptyDaemon/PtyDaemonClient'
import { PTY_DAEMON_PROTOCOL } from '../../../src/main/ptyDaemon/protocol'
import { APP_ROOT } from '../helpers'

// eslint-disable-next-line @typescript-eslint/no-var-requires
export const electronBinary = require('electron') as unknown as string
export const daemonEntry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')
export const TMP_PREFIX = 'climanger-t412-'
/** The environment every test shell gets: nothing from the test runner leaks into the pty. */
export const SHELL_ENV: Record<string, string> = { PATH: '/usr/bin:/bin' }

export function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
}

/** A stand-in for code that does not exist yet (fixme rows). Replace it with the real import when the row is enabled. */
export function notBuilt(what: string): (...args: any[]) => any {
    return () => {
        throw new Error(`${what} is not built yet`)
    }
}

export interface RawClient {
    socket: net.Socket
    /** Every JSON line the daemon sent, parsed. */
    lines: any[]
    /** Everything the daemon sent, as text. */
    text: () => string
    closed: () => boolean
    send: (text: string | Buffer) => void
    /** Lines answering `rid`. */
    replies: (rid: number) => any[]
}

export interface OwnDaemon {
    child: ChildProcess
    paths: PtyDaemonPaths
    client: PtyDaemonClient
    exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
    log: () => string
}

export interface Harness {
    dirs: string[]
    pids: number[]
    servers: net.Server[]
    sockets: net.Socket[]
    /** A fresh temp userData folder, removed after the test. */
    userData: (label?: string) => string
    /** A client on a daemon it started itself (PtyDaemonClient.ensure). `env` is visible to the daemon only. */
    startClient: (env?: Record<string, string>) => Promise<{ client: PtyDaemonClient; paths: PtyDaemonPaths }>
    /** A daemon this test process started (so its exit code can be read), with a connected client. */
    startOwnDaemon: (env?: Record<string, string>, userData?: string, socket?: string) => Promise<OwnDaemon>
    client: (paths: PtyDaemonPaths) => PtyDaemonClient
    /** The daemon changes to new code (0023, stage 2). In place: the same process, so nothing exits; a fresh client. */
    handOver: (from: OwnDaemon, appVersion: string) => Promise<OwnDaemon>
    /** A raw connection. With `hello` (default) it greets with the token first and waits for the answer. */
    rawClient: (paths: PtyDaemonPaths, options?: { hello?: boolean }) => Promise<RawClient>
}

function readLog(paths: PtyDaemonPaths): string {
    try {
        return fs.readFileSync(paths.log, 'utf8')
    } catch {
        return ''
    }
}

export function daemonLog(paths: PtyDaemonPaths): string {
    return readLog(paths)
}

/** Call inside a `test.describe`: registers the cleanup for that describe. */
export function useHarness(): Harness {
    const dirs: string[] = []
    const pids: number[] = []
    const servers: net.Server[] = []
    const sockets: net.Socket[] = []

    test.afterEach(async () => {
        for (const socket of sockets.splice(0)) socket.destroy()
        for (const server of servers.splice(0)) server.close()
        for (const pid of pids.splice(0)) {
            if (!(pid > 1)) continue
            try {
                process.kill(pid, 'SIGCONT')
            } catch { /* gone */ }
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    const userData = (label = ''): string => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${TMP_PREFIX}${label}`))
        dirs.push(dir)
        return dir
    }

    const client = (paths: PtyDaemonPaths): PtyDaemonClient => new PtyDaemonClient(paths, { execPath: electronBinary, entry: daemonEntry })

    const startClient = async (env: Record<string, string> = {}): Promise<{ client: PtyDaemonClient; paths: PtyDaemonPaths }> => {
        // Test mode for the daemon: it reads its clock settings (STALL_MS, IDLE_MS) only then.
        env = { CLIMANGER_TEST_USERDATA: 'pty-daemon-test', ...env }
        const paths = ptyDaemonPaths(userData())
        const saved = { ...process.env }
        Object.assign(process.env, env)
        const c = client(paths)
        try {
            await c.ensure()
        } finally {
            for (const key of Object.keys(env)) {
                if (saved[key] === undefined) delete process.env[key]
                else process.env[key] = saved[key]
            }
        }
        pids.push(c.daemon!.pid)
        return { client: c, paths }
    }

    const handOver = async (from: OwnDaemon, appVersion: string): Promise<OwnDaemon> => {
        const raw = await rawClient(from.paths)
        raw.send(JSON.stringify({ t: 'handoff-check', rid: 1, execPath: electronBinary, entry: daemonEntry, appVersion }) + '\n')
        await expect.poll(() => raw.replies(1), { timeout: 30_000 }).toEqual([expect.objectContaining({ ok: true })])
        raw.send(JSON.stringify({ t: 'handoff', rid: 2 }) + '\n')
        await expect.poll(() => from.log(), { timeout: 10_000 }).toContain(`took over as ${appVersion}`)
        const next = client(from.paths)
        await next.ensure()
        return { ...from, client: next }
    }

    const startOwnDaemon = async (env: Record<string, string> = {}, root?: string, socket?: string): Promise<OwnDaemon> => {
        // Test mode for the daemon: it reads its clock settings (STALL_MS, IDLE_MS) only then.
        env = { CLIMANGER_TEST_USERDATA: 'pty-daemon-test', ...env }
        const paths = { ...ptyDaemonPaths(root ?? userData()), ...(socket ? { socket } : {}) }
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        fs.mkdirSync(path.dirname(paths.socket), { recursive: true, mode: 0o700 })
        if (!fs.existsSync(paths.token)) fs.writeFileSync(paths.token, randomBytes(32).toString('hex') + '\n', { mode: 0o600 })
        const out = fs.openSync(paths.log, 'a', 0o600)
        const child = spawn(electronBinary, [daemonEntry], {
            stdio: ['ignore', out, out],
            cwd: paths.dir,
            env: {
                ...process.env,
                ELECTRON_RUN_AS_NODE: '1',
                CLIMANAGER_PTY_DAEMON_DIR: paths.dir,
                CLIMANAGER_PTY_DAEMON_SOCKET: paths.socket,
                ...env
            }
        })
        fs.closeSync(out)
        pids.push(child.pid!)
        const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
            child.once('exit', (code, signal) => resolve({ code, signal }))
        )
        const c = client(paths)
        await expect.poll(async () => (await c.list()) !== null, { timeout: 15_000 }).toBe(true)
        return { child, paths, client: c, exited, log: () => readLog(paths) }
    }

    const rawClient = async (paths: PtyDaemonPaths, options: { hello?: boolean } = {}): Promise<RawClient> => {
        const socket = net.connect(paths.socket)
        sockets.push(socket)
        const lines: any[] = []
        let all = ''
        let buffer = ''
        let isClosed = false
        socket.setEncoding('utf8')
        socket.on('data', (chunk: string) => {
            all += chunk
            buffer += chunk
            let i: number
            while ((i = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, i)
                buffer = buffer.slice(i + 1)
                if (!line) continue
                try {
                    lines.push(JSON.parse(line))
                } catch {
                    lines.push({ unparsed: line })
                }
            }
        })
        socket.on('close', () => {
            isClosed = true
        })
        socket.on('error', () => undefined)
        await new Promise<void>((resolve, reject) => {
            socket.once('connect', () => resolve())
            socket.once('error', reject)
        })
        const raw: RawClient = {
            socket,
            lines,
            text: () => all,
            closed: () => isClosed,
            send: (text) => {
                if (!socket.destroyed && socket.writable) socket.write(text)
            },
            replies: (rid) => lines.filter((l) => l?.t === 'reply' && l.rid === rid)
        }
        if (options.hello !== false) {
            const token = fs.readFileSync(paths.token, 'utf8').trim()
            raw.send(JSON.stringify({ t: 'hello', token, protocol: PTY_DAEMON_PROTOCOL }) + '\n')
            await expect.poll(() => lines.length, { timeout: 5_000 }).toBeGreaterThan(0)
            expect(lines[0]).toMatchObject({ t: 'hello', ok: true })
        }
        return raw
    }

    return { dirs, pids, servers, sockets, userData, startClient, startOwnDaemon, handOver, client, rawClient }
}

/** A spawn line for raw clients. */
export function spawnLine(rid: number, id: string, args: string[], extra: Record<string, unknown> = {}): string {
    return JSON.stringify({ t: 'spawn', rid, id, file: '/bin/sh', args, cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV, ...extra }) + '\n'
}
