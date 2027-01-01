import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import { spawn } from 'child_process'
import path from 'path'
import net from 'net'
import Module from 'module'
import { PtyDaemonClient, ptyDaemonPaths, PtyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import * as protocol from '../../src/main/ptyDaemon/protocol'
import { Terminal } from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import { APP_ROOT } from './helpers'
import { serializeTerminal } from '../../src/shared/terminalSnapshot'
import { restoredHistoryMarker } from '../../src/main/restoredHistoryMarker'

const SOCKET_NAME_LIMIT = 103

/**
 * T404 — the eighth follow-up of the terminal daemon (12-07): the decisions a person left open, made (Orca 04039cd —
 * MIT, Copyright (c) 2026 Lovecast Inc.). Electron-less, as T401.
 *
 *  1 — one snapshot serializer for the app's mirror and the daemon's: a wrap-pending cursor, the scroll region and the
 *      saved cursor survive (Orca terminal-serialize-absolute-cursor.ts, terminal-snapshot-serialize-roundtrip.test.ts).
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const entry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Timers set until the answer is called last as long as `of` says: for a wait of this process with nothing else at work. */
function shorterTimers(of: (ms: number) => number): () => void {
    const real = globalThis.setTimeout
    globalThis.setTimeout = ((run: () => void, ms = 0, ...args: []) => real(run, of(ms), ...args)) as typeof setTimeout
    return () => { globalThis.setTimeout = real }
}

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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t404-${name}-`))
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
/** node-pty for shells started in the app: none, except where a test gives it a spawn (QA-09). */
const inAppPty: { spawn?: (file: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv }) => unknown } = {}
type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
type IpcHandler = (event: unknown, ...args: any[]) => unknown
/** The last TerminalManager's handlers (each one registers its own). */
const ipcHandlers = new Map<string, IpcHandler>()
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
moduleWithLoad._load = function (request, parent, isMain) {
    if (request === 'node-pty') return inAppPty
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
            if (seedLastScreen && kept?.data) await mirror.seed(id, { cols, rows }, kept.data, 'T404-RESTORED\r\n', { cols: kept.cols, rows: kept.rows })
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

test.afterEach(cleanup)

const HEADER = 'HEADER1\r\nHEADER2\r\nHEADER3'

function write(term: Terminal, data: string): Promise<void> {
    return new Promise((resolve) => term.write(data, () => resolve()))
}

function visibleRows(term: Terminal): string[] {
    const b = term.buffer.active
    return Array.from({ length: term.rows }, (_, row) => (b.getLine(b.baseY + row)?.translateToString(true) ?? '').trimEnd())
}

/** Orca terminal-snapshot-serialize-roundtrip.test.ts — source, what the program writes next, the rows and cursor after. */
const ROUND_TRIPS: Array<{ name: string; source: string; suffix: string; rows: string[]; cursor: [number, number] }> = [
    { name: 'burst below the header inside a scroll region', source: `${HEADER}\x1b[4;8r\x1b[8;1H0123456789`, suffix: '\r\nburst1\r\nburst2', rows: ['HEADER1', 'HEADER2', 'HEADER3', '', '', '0123456789', 'burst1', 'burst2'], cursor: [6, 7] },
    { name: 'with origin mode', source: `${HEADER}\x1b[4;8r\x1b[?6h\x1b[5;1H0123456789`, suffix: 'X\r\nburst1', rows: ['HEADER1', 'HEADER2', 'HEADER3', '', '', '0123456789', 'X', 'burst1'], cursor: [6, 7] },
    { name: 'with a saved cursor', source: `${HEADER}\x1b[6;3H\x1b7\x1b[8;1H0123456789`, suffix: '\x1b8burst1', rows: ['HEADER1', 'HEADER2', 'HEADER3', '', '', '  burst1', '', '0123456789'], cursor: [8, 5] },
    { name: 'on a row above the last written row', source: '\x1b[3;1Hzzz\x1b[1;1Habcdefghij', suffix: 'X', rows: ['abcdefghij', 'X', 'zzz', '', '', '', '', ''], cursor: [1, 1] },
    { name: 'after a styled wide edge cell', source: `${HEADER}\x1b[4;8r\x1b[8;1H01234567\x1b[1;31m界\x1b[0;32m`, suffix: 'X', rows: ['HEADER1', 'HEADER2', 'HEADER3', '', '', '', '01234567界', 'X'], cursor: [1, 7] },
    { name: 'after the edge was erased, keeping the saved cursor', source: `${HEADER}\x1b[6;3H\x1b7\x1b[4;8r\x1b[8;1H0123456789\x1b[44m\x1b[2K`, suffix: 'X\x1b8Y', rows: ['HEADER1', 'HEADER2', 'HEADER3', '', '', '  Y', '', 'X'], cursor: [3, 5] },
    { name: 'a cursor placed after a full row (no wrap pending)', source: '0123456789\x1b[3;5H', suffix: '', rows: ['0123456789', '', '', '', '', '', '', ''], cursor: [4, 2] }
]

async function replayed(snapshot: string): Promise<Terminal> {
    const term = new Terminal({ cols: 10, rows: 8, scrollback: 100, allowProposedApi: true })
    await write(term, snapshot)
    return term
}

test.describe('1: one snapshot serializer for the app mirror and the daemon (Orca terminal-serialize-absolute-cursor.ts)', () => {
    for (const c of ROUND_TRIPS) {
        test(`the shared serializer: ${c.name}`, async () => {
            const source = new Terminal({ cols: 10, rows: 8, scrollback: 100, allowProposedApi: true })
            const addon = new SerializeAddon()
            source.loadAddon(addon as any)
            await write(source, c.source)
            const term = await replayed(serializeTerminal(addon as any, source as any, { scrollback: 100 }))
            await write(term, c.suffix)
            expect(visibleRows(term)).toEqual(c.rows)
            expect([term.buffer.active.cursorX, term.buffer.active.cursorY]).toEqual(c.cursor)
        })

        test(`the app mirror's snapshot: ${c.name}`, async () => {
            const { mirror } = appWithMirror()
            await mirror.adopt('m', { cols: 10, rows: 8 }, c.source)
            const snap = await mirror.snapshot('m')
            const term = await replayed(snap!.data)
            await write(term, c.suffix)
            expect(visibleRows(term)).toEqual(c.rows)
            expect([term.buffer.active.cursorX, term.buffer.active.cursorY]).toEqual(c.cursor)
            mirror.detach('m')
        })

        test(`the daemon's attach snapshot: ${c.name}`, async () => {
            const { client: owner, paths } = await startDaemon()
            const printf = c.source.replace(/\\/g, '\\\\').replace(/\x1b/g, '\\033').replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/'/g, "'\\''").replace(/%/g, '%%')
            const p = await owner.spawn({ id: 'tui', file: '/bin/sh', args: ['-c', `printf '${printf}'; sleep 120`], cwd: os.tmpdir(), cols: 10, rows: 8, env: SH_ENV })
            pids.push(p.pid)
            let drawn = ''
            p.onData((data) => { drawn += data })
            await expect.poll(() => drawn.endsWith(c.source.slice(-4)), { intervals: [10] }).toBe(true)
            const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
            const taken = await app.attach('tui')
            const term = await replayed(taken!.attach.snapshot)
            app.disconnect()
            owner.disconnect()
            await write(term, c.suffix)
            expect(visibleRows(term)).toEqual(c.rows)
            expect([term.buffer.active.cursorX, term.buffer.active.cursorY]).toEqual(c.cursor)
        })
    }

    test('a disk copy (excludeModes) carries no cursor restore — it becomes history above a new program', async () => {
        const source = new Terminal({ cols: 10, rows: 8, scrollback: 100, allowProposedApi: true })
        const addon = new SerializeAddon()
        source.loadAddon(addon as any)
        await write(source, `${HEADER}\x1b[4;8r\x1b[6;3H\x1b7\x1b[2;2H`)
        expect(serializeTerminal(addon as any, source as any, { excludeModes: true, excludeAltBuffer: true })).toBe(addon.serialize({ excludeModes: true, excludeAltBuffer: true }))
    })
})

test.describe('1b: the daemon checks its socket folder too (checkSocketFolder shared — Orca daemon-socket-endpoint-path.test.ts)', () => {
    for (const shape of ['open to others (0777)', 'a symbolic link'] as const) {
        test(`a daemon started on a socket folder that is ${shape} does not listen there`, async () => {
            const dir = tempDir('dir')
            fs.chmodSync(dir, 0o700)
            const base = tempDir('sock')
            let folder = path.join(base, 'f')
            if (shape === 'a symbolic link') {
                const real = path.join(base, 'real')
                fs.mkdirSync(real, { mode: 0o700 })
                fs.symlinkSync(real, folder)
            } else {
                fs.mkdirSync(folder)
                fs.chmodSync(folder, 0o777)
            }
            const socket = path.join(folder, 'v3.sock')
            const out = fs.openSync(path.join(dir, 'daemon.log'), 'a', 0o600)
            const child = (await import('child_process')).spawn(electronBinary, [entry], {
                stdio: ['ignore', out, out],
                env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLIMANGER_TEST_USERDATA: dir, CLIMANAGER_PTY_DAEMON_DIR: dir, CLIMANAGER_PTY_DAEMON_SOCKET: socket }
            })
            fs.closeSync(out)
            pids.push(child.pid!)
            const code = await Promise.race([new Promise<number | null>((resolve) => child.once('exit', (c) => resolve(c))), sleep(8_000).then(() => 'running' as const)])
            expect(code, 'the daemon exits instead of listening').not.toBe('running')
            expect(code).not.toBe(0)
            expect(fs.readdirSync(shape === 'a symbolic link' ? path.join(base, 'real') : folder)).toEqual([])
            expect(fs.existsSync(path.join(dir, 'daemon.pid'))).toBe(false)
            expect(fs.readFileSync(path.join(dir, 'daemon.log'), 'utf8')).toContain('not a private directory')
        })
    }
})

test.describe('3: daemon.pid is Orca\'s two lines; what tells our daemon apart is in daemon.identity', () => {
    test('daemon.pid holds the pid and the generation only; daemon.identity names the pid, the protocol and the start time', async () => {
        const { client, paths } = await startDaemon()
        const d = client.daemon!
        expect(fs.readFileSync(path.join(paths.dir, 'daemon.pid'), 'utf8')).toBe(`${d.pid}\n${d.generation}\n`)
        const identityFile = path.join(paths.dir, 'daemon.identity')
        expect(fs.statSync(identityFile).mode & 0o777).toBe(0o600)
        const identity = JSON.parse(fs.readFileSync(identityFile, 'utf8'))
        expect(identity.pid).toBe(d.pid)
        expect(identity.protocol).toBe(protocol.PTY_DAEMON_PROTOCOL)
        expect(Math.abs(identity.startedAtMs - Date.now())).toBeLessThan(60_000)
        expect(client.daemonAlive()).toBe(true)
        client.disconnect()
    })

    test('an identity that names another pid, or another protocol, is not our daemon', async () => {
        const { client, paths } = await startDaemon()
        const identityFile = path.join(paths.dir, 'daemon.identity')
        const identity = JSON.parse(fs.readFileSync(identityFile, 'utf8'))
        fs.writeFileSync(identityFile, JSON.stringify({ ...identity, pid: identity.pid + 1 }))
        expect(client.daemonAlive()).toBe(false)
        fs.writeFileSync(identityFile, JSON.stringify({ ...identity, protocol: protocol.PTY_DAEMON_PROTOCOL + 1 }))
        expect(client.daemonAlive()).toBe(false)
        fs.rmSync(identityFile)
        expect(client.daemonAlive()).toBe(false)
        fs.writeFileSync(identityFile, JSON.stringify(identity))
        expect(client.daemonAlive()).toBe(true)
        client.disconnect()
    })
})

test.describe('4: the daemon makes its token (Orca daemon-endpoint-lifecycle.ts:77, daemon-client-token.ts)', () => {
    async function waitExit(pid: number): Promise<void> {
        await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false)
    }

    test('each daemon writes a token of its own, 0600, and takes it away when it ends', async () => {
        const { client, paths } = await startDaemon()
        const first = fs.readFileSync(paths.token, 'utf8').trim()
        expect(first).toMatch(/^[0-9a-f]{64}$/)
        expect(fs.statSync(paths.token).mode & 0o777).toBe(0o600)
        const pid = client.daemon!.pid
        await client.shutdown()
        client.disconnect()
        await waitExit(pid)
        expect(fs.existsSync(paths.token), 'the ended daemon took its token away').toBe(false)
        const again = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = path.dirname(paths.dir)
        try {
            await again.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        pids.push(again.daemon!.pid)
        const second = fs.readFileSync(paths.token, 'utf8').trim()
        expect(second).toMatch(/^[0-9a-f]{64}$/)
        expect(second, 'a new daemon, a new token').not.toBe(first)
        again.disconnect()
    })

    test('the app writes no token on the first start: the daemon it launches does', async () => {
        const userData = tempDir('ro')
        const paths = ptyDaemonPaths(userData)
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        const realWrite = fs.writeFileSync
        const written: string[] = []
        ;(fs as any).writeFileSync = (file: any, ...rest: any[]) => {
            if (String(file).startsWith(paths.token)) written.push(String(file))
            return (realWrite as any).call(fs, file, ...rest)
        }
        process.env.CLIMANGER_TEST_USERDATA = userData
        try {
            await client.ensure()
        } finally {
            ;(fs as any).writeFileSync = realWrite
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        pids.push(client.daemon!.pid)
        expect(written, 'the app wrote no token').toEqual([])
        expect(fs.readFileSync(paths.token, 'utf8').trim()).toMatch(/^[0-9a-f]{64}$/)
        client.disconnect()
    })

    test('a token file deleted while the daemon runs comes back, and a new app gets in', async () => {
        const { client, paths } = await startDaemon()
        const token = fs.readFileSync(paths.token, 'utf8').trim()
        fs.rmSync(paths.token)
        const other = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = path.dirname(paths.dir)
        try {
            await other.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        expect(other.daemon!.pid, 'the same daemon').toBe(client.daemon!.pid)
        expect(fs.readFileSync(paths.token, 'utf8').trim()).toBe(token)
        other.disconnect()
        client.disconnect()
    })
})

test.describe('9: a tombstone says when its program ended (exitedAt — optional, no protocol bump)', () => {
    test('list and attach carry exitedAt; the app hands it to the history it lays down, and the marker says «ended»', async () => {
        const { client: keeper, paths } = await startDaemon()
        await keeper.spawn(shell('keep', 'sleep 120'))
        keeper.disconnect()
        const spawner = await raw(paths)
        spawner.send({ t: 'spawn', rid: 1, ...shell('t9', 'echo T9-LAST; sleep 1; exit 3') })
        await expect.poll(() => spawner.lines.some((m) => m.t === 'reply' && m.rid === 1), { timeout: 5_000 }).toBe(true)
        spawner.socket.destroy()
        const endedNear = Date.now() + 1_000
        await sleep(3_000)
        const probe = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        const listed = (await probe.list())?.find((t) => t.id === 't9')
        probe.disconnect()
        expect(listed?.exited?.exitCode).toBe(3)
        const at = (listed?.exited as { exitedAt?: number } | null)?.exitedAt ?? 0
        expect(Math.abs(at - endedNear), 'exitedAt is when the program ended, not when it was asked').toBeLessThan(1_000)

        const { tm, prepared } = appWith()
        tm.setPtyDaemon(new PtyDaemonClient(paths, { execPath: electronBinary, entry }), { spawnNew: true })
        await (tm as any).attachView('t9', os.tmpdir(), 80, 24)
        const kept = prepared.find((p) => p.id === 't9')?.kept as { exitedAt?: number } | undefined
        expect(kept?.exitedAt).toBe(at)
        tm.killAll()

        const ended = new Date(at)
        const pad = (n: number): string => String(n).padStart(2, '0')
        expect(restoredHistoryMarker(at, 'ended')).toContain(`ended ${ended.getFullYear()}-${pad(ended.getMonth() + 1)}-${pad(ended.getDate())} ${pad(ended.getHours())}:${pad(ended.getMinutes())}`)
        expect(restoredHistoryMarker(at, 'saved')).toContain('saved ')
    })
})

test.describe('QA-02: a socket file deleted while the daemon runs (qa/pty-daemon-usecases-1207 X07)', () => {
    test('the daemon puts its socket back, and the next app takes over the same shell instead of starting a second daemon', async () => {
        const { client, paths } = await startDaemon()
        const daemon = client.daemon!.pid
        const p = await client.spawn(shell('q2', 'sleep 120'))
        pids.push(p.pid)
        client.disconnect()
        fs.rmSync(paths.socket)
        await expect.poll(() => fs.existsSync(paths.socket), { timeout: 2_500 }).toBe(true)
        const next = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = path.dirname(paths.dir)
        try {
            await next.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        if (next.daemon!.pid !== daemon) pids.push(next.daemon!.pid)
        expect(next.daemon!.pid, 'the same daemon answers').toBe(daemon)
        const taken = await next.attach('q2')
        expect(taken?.attach.pid, 'the same shell').toBe(p.pid)
        taken?.pty.confirmAttached()
        next.disconnect()
    })
})

test.describe('QA-04: a daemon folder this user owns but left 0755 (qa X11)', () => {
    test('is made private again (no one else could write in it) and the daemon starts there', async () => {
        const userData = tempDir('perm')
        const paths = ptyDaemonPaths(userData)
        fs.mkdirSync(path.dirname(paths.socket), { recursive: true })
        fs.chmodSync(path.dirname(paths.socket), 0o755)
        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = userData
        try {
            await client.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        pids.push(client.daemon!.pid)
        expect(fs.statSync(path.dirname(paths.socket)).mode & 0o777).toBe(0o700)
        client.disconnect()
    })

    test('one others could write in (0775, 0777) is still refused — something may have been planted there', async () => {
        for (const mode of [0o775, 0o777]) {
            const userData = tempDir('perm')
            const paths = ptyDaemonPaths(userData)
            fs.mkdirSync(path.dirname(paths.socket), { recursive: true })
            fs.chmodSync(path.dirname(paths.socket), mode)
            const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
            await expect(client.ensure()).rejects.toThrow(/not a private directory/)
            expect(fs.statSync(path.dirname(paths.socket)).mode & 0o777).toBe(mode)
        }
    })
})

test.describe('7: a dead daemon is started again, five times a minute at most (Orca daemon-respawn-throttle.ts)', () => {
    test('the throttle admits five launches in sixty seconds, then refuses until the oldest leaves the window', async () => {
        const { DaemonRespawnThrottle } = require('../../src/main/ptyDaemon/PtyDaemonClient') as typeof import('../../src/main/ptyDaemon/PtyDaemonClient')
        let now = 1_000_000
        const throttle = new DaemonRespawnThrottle({ now: () => now })
        for (let i = 0; i < 5; i++) {
            expect(throttle.admit()).toEqual({ allowed: true })
            now += 1_000
        }
        const refused = throttle.admit()
        expect(refused).toMatchObject({ allowed: false, reason: 'crash_loop', attemptsInWindow: 5 })
        expect((refused as { retryAfterMs: number }).retryAfterMs).toBe(55_000)
        now += 55_000
        expect(throttle.admit()).toEqual({ allowed: true })
    })

    test('a client whose launches crash-loop does not launch a sixth daemon', async () => {
        const userData = tempDir('loop')
        const client = new PtyDaemonClient(ptyDaemonPaths(userData), { execPath: electronBinary, entry })
        const throttle = (client as unknown as { respawns: { admit: () => unknown } }).respawns
        for (let i = 0; i < 5; i++) throttle.admit()
        await expect(client.ensure()).rejects.toThrow(/failed 5 times/)
        expect(fs.existsSync(path.join(userData, 'pty-daemon', 'daemon.pid')), 'no daemon was launched').toBe(false)
    })
})

test.describe('6: the daemon reports the size it applied; the app asks again when it differs (Orca getAppliedSize)', () => {
    test('a resize is answered with the applied size — and a size it cannot apply with the size it kept', async () => {
        const { paths } = await startDaemon()
        const r = await raw(paths)
        r.send({ t: 'spawn', rid: 1, ...shell('s6', 'sleep 60'), gen: 'g6' })
        await expect.poll(() => r.lines.find((m) => m.t === 'reply' && m.rid === 1), { timeout: 5_000 }).toBeTruthy()
        pids.push(r.lines.find((m) => m.t === 'reply' && m.rid === 1).pid)
        r.send({ t: 'resize', id: 's6', gen: 'g6', cols: 100, rows: 30 })
        await expect.poll(() => r.lines.filter((m) => m.t === 'size').map((m) => [m.id, m.gen, m.cols, m.rows]), { timeout: 5_000 }).toEqual([['s6', 'g6', 100, 30]])
        r.send({ t: 'resize', id: 's6', gen: 'g6', cols: 0, rows: 0 })
        await expect.poll(() => r.lines.filter((m) => m.t === 'size').length, { timeout: 5_000 }).toBe(2)
        expect(r.lines.filter((m) => m.t === 'size')[1]).toMatchObject({ cols: 100, rows: 30 })
    })

    test('a resize that never reached the daemon (written, then the connection died) is asked again after the reattach', async () => {
        const { client, paths } = await startDaemon()
        const p = await client.spawn(shell('s6b', 'sleep 60'))
        pids.push(p.pid)
        const send = client.send.bind(client)
        // Written into a connection that is about to die: the write «succeeds», the daemon never reads it.
        ;(client as any).send = (m: any) => (m.t === 'resize' ? true : send(m))
        p.resize(100, 30)
        ;(client as any).send = send
        p.onReattached = async () => { p.confirmAttached() }
        ;(client as any).socket.destroy()
        const probe = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        await expect.poll(async () => (await probe.list())?.find((t) => t.id === 's6b')?.cols, { timeout: 15_000 }).toBe(100)
        probe.disconnect()
        client.disconnect()
    })
})

test.describe('10: keys typed while the connection is down are refused and the terminal says so (Orca daemon-pty-session-input.ts:21-63, write-input.ts:57-73)', () => {
    test('the person is told once in that terminal; once it is back, keys go through', async () => {
        const { client: first, paths } = await startDaemon()
        const host = first.daemon!.pid
        first.disconnect()
        const { tm, mirror } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        await (tm as any).attachView('k', os.tmpdir(), 80, 24)
        const shellPid = (tm as any).terminals.get('k').pid
        pids.push(shellPid)
        await expect.poll(() => bufferText(mirrorTerm(mirror, 'k')), { timeout: 10_000 }).toMatch(/\S/)
        const shown: string[] = []
        tm.events.on('output', (id: string, data: string) => { if (id === 'k') shown.push(data) })
        ;(app as any).socket.destroy()
        expect(tm.writeInput('k', 'echo LOST-ONE\r'), 'refused').toBe(false)
        expect(tm.writeInput('k', 'echo LOST-TWO\r'), 'refused').toBe(false)
        expect(shown.join('').match(/Not sent — the terminal host is not answering/g)?.length, 'told once').toBe(1)
        await waitFor(() => app.isAttached((tm as any).terminals.get('k')), (c) => c === true, 15_000)
        expect(alive(app.daemon!.pid) && app.daemon!.pid === host, 'the same host').toBe(true)
        tm.writeInput('k', 'echo BACK-$((4+4))\r')
        await expect.poll(() => bufferText(mirrorTerm(mirror, 'k')), { timeout: 10_000 }).toMatch(/^BACK-8$/m)
        expect(bufferText(mirrorTerm(mirror, 'k'))).not.toMatch(/LOST-ONE|LOST-TWO/)
        tm.killAll()
    })
})

test.describe('QA-06: the socket folder removed while the daemon runs (qa G20d · G20e — macOS emptying $TMPDIR)', () => {
    async function removeFolderAndTakeOver(userData: string, folder: (paths: PtyDaemonPaths) => string): Promise<void> {
        const paths = ptyDaemonPaths(userData)
        const first = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = userData
        try {
            await first.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        const daemon = first.daemon!.pid
        pids.push(daemon)
        const p = await first.spawn(shell('q6', 'sleep 120'))
        pids.push(p.pid)
        first.disconnect()
        fs.rmSync(folder(paths), { recursive: true, force: true })
        await expect.poll(() => fs.existsSync(paths.socket), { timeout: 4_000 }).toBe(true)
        expect(alive(daemon), 'the daemon is still up').toBe(true)
        expect(alive(p.pid), 'its shell is still up').toBe(true)
        expect(fs.existsSync(paths.socket), 'the socket is back').toBe(true)
        expect(fs.statSync(path.dirname(paths.socket)).mode & 0o777, 'in a private folder').toBe(0o700)
        const next = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = userData
        try {
            await next.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        if (next.daemon!.pid !== daemon) pids.push(next.daemon!.pid)
        expect(next.daemon!.pid, 'the same daemon answers').toBe(daemon)
        const taken = await next.attach('q6')
        expect(taken?.attach.pid, 'the same shell').toBe(p.pid)
        taken?.pty.confirmAttached()
        next.disconnect()
    }

    test('a socket relocated to $TMPDIR (long user data path) whose folder is removed: put back, same shell', async () => {
        const userData = path.join(tempDir('long'), 'x'.repeat(60), 'y'.repeat(40))
        fs.mkdirSync(userData, { recursive: true })
        const paths = ptyDaemonPaths(userData)
        const folder = path.dirname(paths.socket)
        expect(paths.socket.startsWith(userData), 'moved out of the user data folder').toBe(false)
        expect(Buffer.byteLength(paths.socket), 'within the socket name limit').toBeLessThanOrEqual(SOCKET_NAME_LIMIT)
        const tmpFits = Buffer.byteLength(path.join(os.tmpdir(), 'climanager-pty-000000000000', protocol.socketFileName())) <= SOCKET_NAME_LIMIT
        if (tmpFits) expect(path.dirname(folder), 'a temp directory that fits keeps the socket there').toBe(os.tmpdir())
        dirs.push(folder)
        await removeFolderAndTakeOver(userData, (p) => path.dirname(p.socket))
        const stat = fs.lstatSync(folder)
        expect(stat.isDirectory() && !stat.isSymbolicLink(), 'a real folder').toBe(true)
        expect(stat.uid).toBe(process.getuid!())
        expect(stat.mode & 0o777).toBe(0o700)
    })

    test('the whole daemon folder removed (socket, token, daemon.pid): put back, same shell', async () => {
        await removeFolderAndTakeOver(tempDir('whole'), (p) => p.dir)
    })
})

test.describe('QA-01: a daemon of an earlier protocol left by an update (Orca daemon-legacy-adapters.ts:16-54)', () => {
    /** A daemon of protocol `protocol` on its own socket name, as an earlier release left it: hello, list, shutdown. */
    function legacyDaemon(paths: PtyDaemonPaths, protocolNumber: number, token: string, live: number): { got: string[]; close: () => void } {
        const got: string[] = []
        fs.mkdirSync(path.dirname(paths.socket), { recursive: true, mode: 0o700 })
        const server = net.createServer((socket) => {
            let buffer = ''
            socket.on('data', (chunk) => {
                buffer += chunk.toString('utf8')
                let at: number
                while ((at = buffer.indexOf('\n')) >= 0) {
                    const m = JSON.parse(buffer.slice(0, at))
                    buffer = buffer.slice(at + 1)
                    got.push(m.t)
                    if (m.t === 'hello') {
                        const ok = m.protocol === protocolNumber && m.token === token
                        socket.write(JSON.stringify({ t: 'hello', ok, pid: 4242, protocol: protocolNumber, generation: 'old', ...(ok ? {} : { error: 'token' }) }) + '\n')
                    } else if (m.t === 'list') {
                        const terminals = Array.from({ length: live }, (_, i) => ({ id: `old-${i}`, pid: 5000 + i, cols: 80, rows: 24, exited: null }))
                        socket.write(JSON.stringify({ t: 'reply', rid: m.rid, ok: true, terminals: [...terminals, { id: 'done', pid: 1, cols: 80, rows: 24, exited: { exitCode: 0 } }] }) + '\n')
                    } else if (m.t === 'shutdown') {
                        socket.end()
                        server.close()
                    }
                }
            })
        })
        server.listen(path.join(path.dirname(paths.socket), protocol.socketFileName(protocolNumber)))
        return { got, close: () => server.close() }
    }

    test('one with no live terminal is asked to shut down before the new daemon starts', async () => {
        const userData = tempDir('legacy0')
        const paths = ptyDaemonPaths(userData)
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        fs.writeFileSync(paths.token, 'OLD-TOKEN\n', { mode: 0o600 })
        const old = legacyDaemon(paths, 2, 'OLD-TOKEN', 0)
        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = userData
        try {
            await client.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        pids.push(client.daemon!.pid)
        expect(old.got, 'asked with its own protocol, then told to end').toEqual(['hello', 'list', 'shutdown'])
        expect(await client.legacyTerminalCount()).toBe(0)
        client.disconnect()
        old.close()
    })

    test('one still running terminals is left running, counted, and can be ended later with the token it was given', async () => {
        const userData = tempDir('legacy2')
        const paths = ptyDaemonPaths(userData)
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        fs.writeFileSync(paths.token, 'OLD-TOKEN\n', { mode: 0o600 })
        const old = legacyDaemon(paths, 2, 'OLD-TOKEN', 2)
        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = userData
        try {
            await client.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        pids.push(client.daemon!.pid)
        expect(old.got).toEqual(['hello', 'list'])
        // The new daemon wrote its own token; the old one is kept beside it, private.
        expect(fs.readFileSync(paths.token, 'utf8').trim()).not.toBe('OLD-TOKEN')
        expect(await client.legacyTerminalCount()).toBe(2)
        await client.endLegacy()
        expect(old.got).toEqual(['hello', 'list', 'hello', 'list', 'hello', 'shutdown'])
        expect(await client.legacyTerminalCount()).toBe(0)
        client.disconnect()
        old.close()
    })
})

test.describe('QA-01 (qa round 9): the earlier daemon reads the shared token file on every hello, which the new daemon rewrites', () => {
    test('it is still counted and ended from Settings after the new daemon wrote its own token', async () => {
        const userData = tempDir('legacy-reread')
        const paths = ptyDaemonPaths(userData)
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        fs.writeFileSync(paths.token, 'OLD-TOKEN\n', { mode: 0o600 })
        const old = qa01LegacyDaemon(paths, 2)
        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = userData
        try {
            await client.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        pids.push(client.daemon!.pid)
        expect(fs.readFileSync(paths.token, 'utf8').trim(), 'the new daemon wrote its own').not.toBe('OLD-TOKEN')
        expect(await client.legacyTerminalCount(), 'counted (qa: 0 — the Settings button never showed)').toBe(2)
        await client.endLegacy()
        expect(old.got.at(-1), 'told to end').toBe('shutdown')
        expect(await client.legacyTerminalCount()).toBe(0)
        client.disconnect()
        old.close()
    })

    const oldP2 = process.env.T404_OLD_P2_BUILD ?? path.join(os.homedir(), 'Downloads/_verify/climanager/pty-daemon-qa/builds/old-p2')
    test('the real protocol-2 build: its shell and background job are counted and ended', async () => {
        test.skip(!fs.existsSync(path.join(oldP2, 'out/main/ptyDaemon.js')), `no old-p2 build at ${oldP2} (T404_OLD_P2_BUILD)`)
        test.setTimeout(60_000)
        const userData = tempDir('legacy-p2')
        const paths = ptyDaemonPaths(userData)
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        // Protocol 2 apps wrote the token themselves.
        fs.writeFileSync(paths.token, 'P2-TOKEN-0123456789\n', { mode: 0o600 })
        const p2Socket = path.join(path.dirname(paths.socket), protocol.socketFileName(2))
        fs.mkdirSync(path.dirname(p2Socket), { recursive: true, mode: 0o700 })
        dirs.push(path.dirname(p2Socket))
        const daemon = spawn(electronBinary, [path.join(oldP2, 'out/main/ptyDaemon.js')], {
            stdio: 'ignore',
            detached: true,
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLIMANAGER_PTY_DAEMON_DIR: paths.dir, CLIMANAGER_PTY_DAEMON_SOCKET: p2Socket }
        })
        pids.push(daemon.pid!)
        await expect.poll(() => fs.existsSync(p2Socket), { timeout: 10_000 }).toBe(true)
        const job = path.join(userData, 'job-pid')
        const shellPid = await new Promise<number>((resolve, reject) => {
            const s = net.connect(p2Socket)
            let buffer = ''
            s.on('error', reject)
            s.on('data', (chunk) => {
                buffer += chunk.toString('utf8')
                for (const line of buffer.split('\n').slice(0, -1)) {
                    const m = JSON.parse(line)
                    if (m.t === 'reply' && m.rid === 1) {
                        s.end()
                        m.ok ? resolve(m.pid) : reject(new Error(m.error))
                    }
                }
                buffer = buffer.slice(buffer.lastIndexOf('\n') + 1)
            })
            s.write(JSON.stringify({ t: 'hello', token: 'P2-TOKEN-0123456789', protocol: 2 }) + '\n')
            s.write(JSON.stringify({ t: 'spawn', rid: 1, id: 'p2-shell', file: '/bin/sh', args: ['-c', `sleep 300 & echo $! > '${job}'; wait`], cwd: os.tmpdir(), cols: 80, rows: 24, env: SH_ENV }) + '\n')
        })
        pids.push(shellPid)
        await expect.poll(() => fs.existsSync(job), { timeout: 5_000 }).toBe(true)
        const jobPid = Number(fs.readFileSync(job, 'utf8').trim())
        pids.push(jobPid)

        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = userData
        try {
            await client.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        pids.push(client.daemon!.pid)
        expect(alive(daemon.pid!) && alive(shellPid), 'left running at start: it holds a live terminal').toBe(true)
        expect(await client.legacyTerminalCount(), 'counted for Settings').toBe(1)
        await client.endLegacy()
        await expect.poll(() => [alive(daemon.pid!), alive(shellPid), alive(jobPid)], { timeout: 10_000 }).toEqual([false, false, false])
        expect(await client.legacyTerminalCount()).toBe(0)
        expect(alive(client.daemon!.pid), 'our daemon untouched').toBe(true)
        client.disconnect()
    })
})


/** A protocol-`n` daemon as the real one behaves: it reads `<dir>/token` on every hello (old-p2 ptyDaemonEntry.ts:649,691). */
function qa01LegacyDaemon(paths: PtyDaemonPaths, protocolNumber: number): { got: string[]; close: () => void } {
    const got: string[] = []
    fs.mkdirSync(path.dirname(paths.socket), { recursive: true, mode: 0o700 })
    const server = net.createServer((socket) => {
        let buffer = ''
        socket.on('data', (chunk) => {
            buffer += chunk.toString('utf8')
            let at: number
            while ((at = buffer.indexOf('\n')) >= 0) {
                const m = JSON.parse(buffer.slice(0, at))
                buffer = buffer.slice(at + 1)
                got.push(m.t)
                if (m.t === 'hello') {
                    const current = fs.existsSync(paths.token) ? fs.readFileSync(paths.token, 'utf8').trim() : null
                    const ok = m.protocol === protocolNumber && current !== null && m.token === current
                    socket.write(JSON.stringify({ t: 'hello', ok, pid: 4242, protocol: protocolNumber, generation: 'old', ...(ok ? {} : { error: 'token' }) }) + '\n')
                } else if (m.t === 'list') {
                    socket.write(JSON.stringify({ t: 'reply', rid: m.rid, ok: true, terminals: [0, 1].map((i) => ({ id: `old-${i}`, pid: 5000 + i, cols: 80, rows: 24, exited: null })) }) + '\n')
                } else if (m.t === 'shutdown') {
                    socket.end()
                    server.close()
                }
            }
        })
    })
    server.listen(path.join(path.dirname(paths.socket), protocol.socketFileName(protocolNumber)))
    return { got, close: () => server.close() }
}

test.describe('QA-08: with the switch off, an app holds no connection to a daemon that runs nothing for it (qa G06)', () => {
    test('an empty daemon found at start is let go, and it ends by itself', async () => {
        const { client, paths } = await startDaemon({ CLIMANAGER_PTY_DAEMON_IDLE_MS: '1000', CLIMANAGER_PTY_DAEMON_STALL_MS: '200' })
        const host = client.daemon!.pid
        client.disconnect()
        const { tm } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: false })
        await (tm as any).adoptable
        await expect.poll(() => (app as any).connected, { timeout: 5_000 }).toBe(false)
        await expect.poll(() => alive(host), { timeout: 10_000 }).toBe(false)
    })

    test('turned off: once the last of its terminals ends, the app lets the daemon go', async () => {
        const { client, paths } = await startDaemon({ CLIMANAGER_PTY_DAEMON_IDLE_MS: '1000', CLIMANAGER_PTY_DAEMON_STALL_MS: '200' })
        const host = client.daemon!.pid
        client.disconnect()
        const { tm } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        await (tm as any).attachView('q8', os.tmpdir(), 80, 24)
        pids.push((tm as any).terminals.get('q8').pid)
        tm.setDaemonSpawnsNew(false)
        expect((app as any).connected, 'still holds its terminal').toBe(true)
        tm.killTerminal('q8')
        await expect.poll(() => (app as any).connected, { timeout: 5_000 }).toBe(false)
        await expect.poll(() => alive(host), { timeout: 10_000 }).toBe(false)
    })
})

test.describe('QA-02 race: the socket deleted and the app launched within a second (qa X07 rounds 5–8)', () => {
    async function takeOverRightAfterDeletion(delayMs: number): Promise<{ sameDaemon: boolean; sameShell: boolean; oldShellAlive: boolean }> {
        const { client, paths } = await startDaemon()
        const daemon = client.daemon!.pid
        const p = await client.spawn(shell('race', 'sleep 120'))
        pids.push(p.pid)
        client.disconnect()
        fs.rmSync(paths.socket)
        await sleep(delayMs)
        const next = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = path.dirname(paths.dir)
        let listed: Awaited<ReturnType<PtyDaemonClient['listForTakeover']>>
        try {
            // What TerminalManager asks first at startup, then the first spawn's ensure.
            listed = await next.listForTakeover()
            await next.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        if (next.daemon!.pid !== daemon) pids.push(next.daemon!.pid)
        const taken = Array.isArray(listed) && listed.some((t) => t.id === 'race') ? await next.attach('race') : null
        taken?.pty.confirmAttached()
        const result = { sameDaemon: next.daemon!.pid === daemon, sameShell: taken?.attach.pid === p.pid, oldShellAlive: alive(p.pid) }
        next.disconnect()
        return result
    }

    for (const delayMs of [100, 500]) {
        test(`launched ${delayMs} ms after the deletion, three times: the same daemon and the same shell every time`, async () => {
            test.setTimeout(90_000)
            const runs = []
            for (let i = 0; i < 3; i++) runs.push(await takeOverRightAfterDeletion(delayMs))
            expect(runs).toEqual(Array(3).fill({ sameDaemon: true, sameShell: true, oldShellAlive: true }))
        })
    }

    for (const afterList of [false, true]) {
        test(`reclaim clock: moving forward a minute after ${afterList ? 'a second client lists the shell' : 'the socket returns'} keeps the shell`, async () => {
            const { client, paths } = await startDaemon()
            const p = await client.spawn(shell('clock', 'exec sleep 120'))
            pids.push(p.pid)
            const daemon = client.daemon!.pid
            client.disconnect()
            const next = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
            const now = Date.now
            process.kill(daemon, 'SIGSTOP')
            fs.renameSync(paths.socket, paths.socket + '.old')
            const pending = next['reclaim']()
            process.kill(daemon, 'SIGCONT')
            try {
                const until = now() + 2_000
                while (!fs.existsSync(paths.socket) && now() < until) await sleep(1)
                expect(fs.existsSync(paths.socket)).toBe(true)
                if (afterList) {
                    const observer = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
                    try {
                        expect(await observer.list()).toContainEqual(expect.objectContaining({ pid: p.pid }))
                    } finally {
                        observer.disconnect()
                    }
                }
                Date.now = () => now() + 60_000
                expect(await pending).toBe(true)
                expect(await next.listForTakeover()).toContainEqual(expect.objectContaining({ pid: p.pid }))
                expect(next.daemon?.pid).toBe(daemon)
                expect(alive(p.pid)).toBe(true)
            } finally {
                Date.now = now
                next.disconnect()
            }
        })
    }

    test('reclaim clock: moving back a minute cannot keep an unresponsive daemon past the retry budget', async () => {
        const { client, paths } = await startDaemon()
        const daemon = client.daemon!.pid
        client.disconnect()
        const now = Date.now
        process.kill(daemon, 'SIGSTOP')
        fs.renameSync(paths.socket, paths.socket + '.old')
        const pending = client['reclaim']()
        Date.now = () => now() - 60_000
        try {
            await sleep(4_500)
            if (alive(daemon)) process.kill(daemon, 'SIGCONT')
            expect(await pending).toBe(false)
            expect(alive(daemon)).toBe(false)
        } finally {
            Date.now = now
        }
    })

    test('reclaim clock: a socket that returns during the last retry delay saves the daemon', async () => {
        const { client, paths } = await startDaemon()
        const daemon = client.daemon!.pid
        client.disconnect()
        // Hide the socket for all 30 probes without relying on the scheduler to hit the last 100 ms.
        let probes = 0
        const next = new PtyDaemonClient({
            ...paths,
            get socket() { return ++probes <= 30 ? paths.socket + '.missing' : paths.socket }
        }, { execPath: electronBinary, entry })
        const restore = shorterTimers((ms) => ms / 10)
        try { expect(await next['reclaim']()).toBe(true) } finally { restore() }
        expect(alive(daemon)).toBe(true)
    })

    test('reclaim clock: a stale socket with no listener still gives no takeover and leaves the host alone', async () => {
        const { client, paths } = await startDaemon()
        const daemon = client.daemon!.pid
        client.disconnect()
        const server = net.createServer()
        const name = path.join(path.dirname(paths.socket), 'stale')
        await new Promise<void>((resolve, reject) => server.once('error', reject).listen(name, resolve))
        fs.linkSync(name, paths.socket + '.old')
        await new Promise<void>((resolve) => server.close(() => resolve()))
        fs.renameSync(paths.socket + '.old', paths.socket)
        const next = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        expect(await next.listForTakeover()).toBeNull()
        expect(next.replacedHostAt).toBeNull()
        expect(alive(daemon)).toBe(true)
    })

    test('a daemon that does not listen again within 3 s is ended — its shell with it — before the new one starts; none is left outside the app', async () => {
        test.setTimeout(60_000)
        const { client, paths } = await startDaemon()
        const daemon = client.daemon!.pid
        // It ignores the hangup the daemon's end gives it: only ending its process group stops it.
        const p = await client.spawn(shell('stuck', "trap '' HUP; sleep 120 & wait"))
        pids.push(p.pid)
        client.disconnect()
        // Stopped: it cannot put its socket back (an older build that never watches it behaves the same).
        process.kill(daemon, 'SIGSTOP')
        fs.rmSync(paths.socket)
        const next = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = path.dirname(paths.dir)
        const restore = shorterTimers((ms) => ms / 10)
        try {
            await next.listForTakeover().finally(restore)
            await next.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        pids.push(next.daemon!.pid)
        expect(next.daemon!.pid, 'a new daemon').not.toBe(daemon)
        await expect.poll(() => alive(daemon), { timeout: 10_000 }).toBe(false)
        await expect.poll(() => alive(p.pid), { timeout: 10_000 }).toBe(false)
        expect(next.replacedHostAt, 'the client knows it replaced a host').not.toBeNull()
        next.disconnect()
    })

    test('the session that comes back on the new daemon says the host was restarted', async () => {
        test.setTimeout(60_000)
        const { client, paths } = await startDaemon()
        const daemon = client.daemon!.pid
        const p = await client.spawn(shell('said', 'sleep 120'))
        pids.push(p.pid)
        client.disconnect()
        process.kill(daemon, 'SIGSTOP')
        fs.rmSync(paths.socket)
        const { tm, mirror } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = path.dirname(paths.dir)
        try {
            tm.setPtyDaemon(app, { spawnNew: true })
            await (tm as any).attachView('said', os.tmpdir(), 80, 24)
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        pids.push((tm as any).terminals.get('said').pid, app.daemon!.pid)
        expect(app.daemon!.pid).not.toBe(daemon)
        await expect.poll(() => bufferText(mirrorTerm(mirror, 'said')), { timeout: 10_000 }).toContain('The terminal host was not answering and was restarted')
        expect(alive(p.pid), 'the old shell is not left outside the app').toBe(false)
        tm.killAll()
    })
})

test.describe('QA-09: «Start a new shell» on a silent host gives up the host\'s shell for that session (qa X17)', () => {
    async function heldByStoppedHost(id: string): Promise<{ paths: PtyDaemonPaths; daemon: number; held: number }> {
        const { client, paths } = await startDaemon()
        const daemon = client.daemon!.pid
        const p = await client.spawn(shell(id, 'sleep 300 & wait'))
        pids.push(p.pid)
        client.disconnect()
        process.kill(daemon, 'SIGSTOP')
        return { paths, daemon, held: p.pid }
    }

    // A shell started in the app: a plain child process shaped like node-pty's (no terminal is needed here).
    test.beforeEach(() => {
        inAppPty.spawn = (_file, _args, opts) => {
            const child = spawn('/bin/sh', ['-c', 'sleep 300'], { cwd: opts.cwd, stdio: 'ignore' })
            return {
                pid: child.pid,
                cols: 80,
                rows: 24,
                onData: () => ({ dispose: () => undefined }),
                onExit: (listener: (e: { exitCode: number; signal?: number }) => void) => {
                    child.once('exit', (code) => listener({ exitCode: code ?? 0 }))
                    return { dispose: () => undefined }
                },
                write: () => undefined,
                resize: () => undefined,
                kill: () => child.kill('SIGHUP')
            }
        }
    })
    test.afterEach(() => {
        delete inAppPty.spawn
    })

    async function startFreshWhileSilent(paths: PtyDaemonPaths, id: string): Promise<{ tm: InstanceType<typeof TerminalManager>; app: PtyDaemonClient; fresh: number }> {
        const { tm } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        const opening = (tm as any).attachView(id, os.tmpdir(), 80, 24)
        await sleep(2_500)
        tm.startFresh(id)
        await opening
        const fresh = (tm as any).terminals.get(id)
        pids.push(fresh.pid)
        expect(fresh.owner, 'the new shell runs in the app').not.toBe('daemon')
        return { tm, app, fresh: fresh.pid }
    }

    test('when the host answers in this run, its shell for that session ends; the new shell stays', async () => {
        test.setTimeout(60_000)
        const { paths, daemon, held } = await heldByStoppedHost('x17')
        const { tm, fresh } = await startFreshWhileSilent(paths, 'x17')
        process.kill(daemon, 'SIGCONT')
        await expect.poll(() => alive(held), { timeout: 15_000, message: 'qa X17: the host\'s shell ran on, out of reach' }).toBe(false)
        expect(alive(fresh)).toBe(true)
        expect(alive(daemon), 'the host itself stays').toBe(true)
        tm.killAll()
    })

    test('when the app is gone before the host answers, the next launch does not go back to the host\'s shell', async () => {
        test.setTimeout(60_000)
        const { paths, daemon, held } = await heldByStoppedHost('x17b')
        const first = await startFreshWhileSilent(paths, 'x17b')
        await first.tm.killAll({ keepDaemonPtys: true })
        process.kill(daemon, 'SIGCONT')
        const { tm } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        await (tm as any).attachView('x17b', os.tmpdir(), 80, 24)
        const now = (tm as any).terminals.get('x17b').pid
        pids.push(now)
        expect(now, 'qa X17: the next launch took the host\'s shell back').not.toBe(held)
        await expect.poll(() => alive(held), { timeout: 15_000 }).toBe(false)
        tm.killAll()
    })
})
