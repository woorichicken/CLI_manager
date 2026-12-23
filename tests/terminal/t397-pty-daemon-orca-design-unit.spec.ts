import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'
import Module from 'module'
import { spawn } from 'child_process'
import { PtyDaemonClient, ptyDaemonPaths, PtyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import * as protocol from '../../src/main/ptyDaemon/protocol'
import { APP_ROOT } from './helpers'

/**
 * T397 — the terminal daemon against Orca's design (stablyai/orca 04039cd, MIT — Copyright (c) 2026 Lovecast Inc.;
 * ~/briefs/pty-daemon-orca-dev-1206.md). Three review rounds kept finding one family of defect; Orca closes it by
 * design and these pin the behaviours it guarantees, restated against our daemon:
 *
 *  a — a spawn is an incarnation: every exit names the one it belongs to, and a client drops an exit that is not its
 *      pty's (Orca `incarnationId`, sessions/session.ts:27, providers/adapter/daemon-pty-adapter.ts:199-241).
 *  d — a spawn whose connection dropped is taken over, not doubled: the app asks for that id again and adopts what
 *      the daemon started (Orca's createOrAttach retry reuses the live session, server.rs:841).
 *  e — two apps starting the first daemon at once both get in, on one daemon (Orca writes the token once,
 *      atomically — endpoint.rs:24-56; that the token is written once is T398 5).
 *  v — a protocol bump leaves the older daemon and its ptys alone (decision 0023 stage 1; Orca's version in the socket
 *      path and hello). Opt-in: T397_OLD_DAEMON=<an older build's out/main/ptyDaemon.js>.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const entry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')
const SH_ENV = { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

function shell(id: string, script: string): Omit<Extract<protocol.ClientMessage, { t: 'spawn' }>, 't' | 'rid'> {
    return { id, file: '/bin/sh', args: ['-c', script], cwd: os.tmpdir(), cols: 80, rows: 24, env: SH_ENV }
}

const dirs: string[] = []
const pids: number[] = []

function tempDir(name: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t397-${name}-`))
    dirs.push(dir)
    return dir
}

async function startDaemon(): Promise<{ client: PtyDaemonClient; paths: PtyDaemonPaths }> {
    const paths = ptyDaemonPaths(tempDir('ud'))
    const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
    await client.ensure()
    pids.push(client.daemon!.pid)
    return { client, paths }
}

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

test.describe('T397 pty daemon — Orca design', () => {
    test.afterEach(() => {
        for (const pid of pids.splice(0)) {
            try {
                process.kill(pid, 'SIGCONT')
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('a: an exit in flight for a pty that ended on its own does not end the one spawned next under its id', async () => {
        const { client } = await startDaemon()
        const old = await client.spawn(shell('s1', 'sleep 0.5; exit 3'))
        const socket = (client as unknown as { socket: net.Socket }).socket
        // The old pty ends while the client is not reading: its exit waits in the socket.
        socket.pause()
        await sleep(1_500)
        // The app ends the session and starts it again — before it has read that exit.
        old.kill()
        const asked = client.spawn(shell('s1', 'echo NEW-READY; stty -echo; while read l; do echo "NEW-GOT-$l"; done'))
        await sleep(50)
        socket.resume()
        const fresh = await asked
        let out = ''
        let exits = 0
        fresh.onData((d) => { out += d })
        fresh.onExit(() => { exits++ })
        await sleep(500)
        fresh.write('hi\r')
        await expect.poll(() => out, { timeout: 3_000, message: 'the new pty answers' }).toContain('NEW-GOT-hi')
        expect(exits, 'the old incarnation\'s exit did not end the new one').toBe(0)
    })

    test('d: a spawn whose connection dropped right after it was sent is taken over — one shell, in the daemon', async () => {
        const paths = ptyDaemonPaths(tempDir('tm'))
        const owner = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        await owner.ensure()
        pids.push(owner.daemon!.pid)
        const tm = new TerminalManager()
        tm.setHistoryProvider({ prepare: async () => undefined, snapshot: async () => null, clear: () => undefined, adopt: async () => undefined })
        const appClient = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        await appClient.ensure()
        tm.setPtyDaemon(appClient, { spawnNew: true })
        await (tm as any).adoptable
        // The spawn line goes out, then the connection drops before any answer.
        const socket = (appClient as unknown as { socket: net.Socket }).socket
        const write = socket.write.bind(socket)
        // Node's socket.destroy() drops writes not flushed yet: cut it once the spawn line has left, as the title says.
        ;(socket as unknown as { write: typeof write }).write = ((data: string) => {
            if (!String(data).includes('"spawn"')) return write(data)
            return write(data, () => setImmediate(() => socket.destroy()))
        }) as typeof write
        let error: unknown = null
        await (tm as any).attachView('y', os.tmpdir(), 80, 24).catch((e: unknown) => { error = e })
        expect(error, 'the session starts (node-pty is stubbed: an in-app fallback would throw)').toBeNull()
        const running = (await owner.list())?.filter((t) => !t.exited).map((t) => t.id)
        expect(running, 'one shell, in the daemon').toEqual(['y'])
        expect((tm as any).terminals.get('y')?.owner, 'the app took the daemon\'s shell over').toBe('daemon')
    })

    test('e: two apps starting the first daemon at once both get in, on the same daemon', async () => {
        for (let round = 0; round < 5; round++) {
            const paths = ptyDaemonPaths(tempDir(`race${round}`))
            const a = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
            const b = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
            const results = await Promise.allSettled([a.ensure(), b.ensure()])
            for (const c of [a, b]) if (c.daemon) pids.push(c.daemon.pid)
            expect(results.map((r) => r.status), `round ${round}: both connect`).toEqual(['fulfilled', 'fulfilled'])
            expect(await a.list(), `round ${round}: a is served`).not.toBeNull()
            expect(await b.list(), `round ${round}: b is served`).not.toBeNull()
            // One daemon serves both (the loser of the socket race exited), and both got in with the token on disk now.
            expect(a.daemon!.pid, `round ${round}: the same daemon`).toBe(b.daemon!.pid)
            expect(a.daemon!.generation).toBe(b.daemon!.generation)
            a.disconnect()
            b.disconnect()
        }
    })

    test('v: a newer app leaves an older-protocol daemon and its ptys alone', async () => {
        const oldEntry = process.env.T397_OLD_DAEMON
        test.skip(!oldEntry, 'opt-in: T397_OLD_DAEMON=<an older build\'s out/main/ptyDaemon.js>')
        const userData = tempDir('compat')
        const paths = ptyDaemonPaths(userData)
        const oldClient = new PtyDaemonClient(paths, { execPath: electronBinary, entry: oldEntry! })
        // The older client speaks its own protocol: drive the old daemon through a raw hello of that protocol instead.
        const oldSocket = paths.socket.replace(/v\d+\.sock$/, 'v1.sock')
        fs.mkdirSync(path.dirname(paths.socket), { recursive: true, mode: 0o700 })
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        fs.writeFileSync(paths.token, 'a'.repeat(64) + '\n', { mode: 0o600 })
        const old = spawn(electronBinary, [oldEntry!], { stdio: 'ignore', detached: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLIMANAGER_PTY_DAEMON_DIR: paths.dir, CLIMANAGER_PTY_DAEMON_SOCKET: oldSocket } })
        old.unref()
        pids.push(old.pid!)
        await expect.poll(() => fs.existsSync(oldSocket), { timeout: 10_000 }).toBe(true)
        const raw = net.connect(oldSocket)
        const lines: any[] = []
        let buf = ''
        raw.setEncoding('utf8')
        raw.on('data', (c: string) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1) } })
        await new Promise((resolve) => raw.once('connect', resolve))
        raw.write(JSON.stringify({ t: 'hello', token: 'a'.repeat(64), protocol: 1 }) + '\n')
        raw.write(JSON.stringify({ t: 'spawn', rid: 1, ...shell('old-shell', 'sleep 120') }) + '\n')
        await expect.poll(() => lines.find((l) => l.t === 'reply' && l.rid === 1)?.ok, { timeout: 5_000 }).toBe(true)
        const oldShell = lines.find((l) => l.t === 'reply' && l.rid === 1).pid as number
        pids.push(oldShell)
        void oldClient

        // The current app on the same userData: its own daemon, its own socket; the old one is not touched.
        const current = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        await current.ensure()
        pids.push(current.daemon!.pid)
        expect(current.daemon!.pid, 'a daemon of its own').not.toBe(old.pid)
        expect((await current.list())?.map((t) => t.id), 'the old daemon\'s ptys are not its').toEqual([])
        await (await current.spawn(shell('new-shell', 'sleep 120'))).pid
        current.shutdown()
        await sleep(800)
        expect(alive(old.pid!), 'the old daemon still runs').toBe(true)
        expect(alive(oldShell), 'its pty still runs').toBe(true)
        raw.destroy()
    })
})
