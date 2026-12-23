import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'
import Module from 'module'
import { PtyDaemonClient, ptyDaemonPaths, PtyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import * as protocol from '../../src/main/ptyDaemon/protocol'
import { APP_ROOT } from './helpers'

/**
 * T419 — the third cross review of the terminal daemon (Antigravity, 12-06, on 1a10769a), each finding checked on
 * the code before it is fixed. Electron-less: the built daemon with the real client, raw protocol clients where a
 * misbehaving peer is the point, and TerminalManager (node-pty and Electron stubbed) with the real TerminalMirror.
 *
 *  1 — a session deleted while its taken-over history is parsed into the real main mirror: the mirror is disposed
 *      mid-parse, adopt never settles, the daemon shell stays and the stall clock later cuts the app's connection.
 *  2 — a pty that ended while an attach held its output, then killed or respawned by another client: the attaching
 *      client never hears that it ended.
 *  3 — kill, then spawn of the same id while the killed pty's exit is still unread: the exit ends the new pty.
 *  4 — a refused hello does not end the connection's reading: a good hello and a command after it in the same
 *      write run (review2 #7b, now shown with a kill).
 *  5 — the daemon's clock settings (CLIMANAGER_PTY_DAEMON_STALL_MS · _IDLE_MS) are read in test mode only.
 *
 * 1 and 4 did not reproduce and stay as guards: @xterm/headless 6.0.0 still runs a pending write's callback after
 * dispose (adopt settled 21–36 ms after a detach 0–50 ms into the parse), and the answer to the second hello, written
 * after the refusal ended the socket, destroys it at once — the kill after it is not handled.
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t419-${name}-`))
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

test.describe('T419 pty daemon third review (unit)', () => {
    test.afterEach(cleanup)

    test('1: a session deleted while its history is parsed into main\'s mirror ends, and the app keeps its connection', async () => {
        test.setTimeout(60_000)
        const { client: owner, paths } = await startDaemon({ CLIMANAGER_PTY_DAEMON_STALL_MS: '1500' })
        // A long coloured history, so parsing it takes more than one turn of the event loop.
        await owner.spawn(shell('big', 'i=0; while [ $i -lt 2500 ]; do printf "\\033[3%dmline %d abcdefghijklmnopqrstuvwxyz0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ\\033[0m\\r\\n" $((i % 7)) $i; i=$((i+1)); done; sleep 120'))
        await owner.spawn(shell('keep', 'stty -echo; while read l; do echo "KEEP-$l"; done'))
        await sleep(2_000)
        owner.disconnect()

        const tm = new TerminalManager()
        const mirror = new TerminalMirror(tm)
        let keepOut = ''
        tm.events.on('output', (id: string, data: string) => { if (id === 'keep') keepOut += data })
        tm.setHistoryProvider({
            prepare: async () => undefined,
            snapshot: async () => null,
            clear: () => undefined,
            adopt: (id, snapshot) => {
                const parsed = mirror.adopt(id, { cols: snapshot.cols, rows: snapshot.rows }, snapshot.data, snapshot.title ?? null)
                // Deleted from the sidebar while it parses: remove-session → killTerminal, then forgetSession → detach.
                if (id === 'big') {
                    tm.killTerminal('big')
                    mirror.detach('big')
                }
                return parsed
            }
        })
        tm.setPtyDaemon(new PtyDaemonClient(paths, { execPath: electronBinary, entry }), { spawnNew: true })
        await (tm as any).attachView('keep', os.tmpdir(), 80, 24)

        const settled = await Promise.race([
            (tm as any).attachView('big', os.tmpdir(), 80, 24).then(() => 'settled'),
            sleep(5_000).then(() => 'stuck')
        ])
        expect(settled, 'taking over the deleted session finishes').toBe('settled')
        await sleep(800)
        const probe = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        expect((await probe.list())?.map((t) => t.id).sort(), 'the deleted session\'s shell is gone').toEqual(['keep'])
        probe.disconnect()
        // Past the stall clock (1.5 s, checked each second): the app's other session still answers.
        await sleep(3_000)
        tm.writeInput('keep', 'ping\r')
        await expect.poll(() => keepOut, { timeout: 3_000, message: 'the other session still answers' }).toContain('KEEP-ping')
    })

    for (const how of ['kill', 'respawn'] as const) {
        test(`2: a pty that ended during an attach, then ${how === 'kill' ? 'killed' : 'started again'} by another client — the attaching client hears it ended`, async () => {
            const { client: owner, paths } = await startDaemon()
            const first = await owner.spawn(shell('s1', 'sleep 1; printf FINAL-MSG; exit 7'))
            let ownerExit = false
            first.onExit(() => { ownerExit = true })
            const c = await raw(paths)
            c.send({ t: 'attach', rid: 1, id: 's1' })
            await expect.poll(() => c.lines.find((m) => m.t === 'reply' && m.rid === 1), { timeout: 5_000 }).toBeTruthy()
            expect(c.lines.find((m) => m.t === 'reply' && m.rid === 1).attach.exited, 'it was running when attached').toBeNull()
            // It ends while the attach is unconfirmed; the other client sees that and acts on the id.
            await expect.poll(() => ownerExit, { timeout: 5_000 }).toBe(true)
            if (how === 'kill') owner.send({ t: 'kill', id: 's1' })
            else await owner.spawn(shell('s1', 'sleep 60'))
            await sleep(300)
            c.send({ t: 'attached', id: 's1' })
            await sleep(600)
            const exit = c.lines.find((m) => m.t === 'exit' && m.id === 's1')
            expect(exit, 'the attaching client gets the exit').toBeTruthy()
            expect(exit.exitCode).toBe(7)
        })
    }

    test('3: kill, then spawn of the same id while the killed pty\'s exit is unread — the new pty lives', async () => {
        const { client } = await startDaemon()
        const old = await client.spawn(shell('s1', 'trap "sleep 0.02; exit 0" TERM HUP; while :; do sleep 0.05; done'))
        const socket = (client as unknown as { socket: net.Socket }).socket
        // The exit the daemon sends for the killed pty waits, unread, in the socket.
        socket.pause()
        old.kill()
        await sleep(500)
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
        expect(exits, 'the old pty\'s exit did not end the new one').toBe(0)
        expect(alive(fresh.pid)).toBe(true)
    })

    for (const split of ['one write', 'refusal read first'] as const) {
        test(`4: a refused hello — a good hello and a kill after it (${split}) are not handled`, async () => {
            const { client: owner, paths } = await startDaemon()
            await owner.spawn(shell('victim', 'sleep 120'))
            const token = fs.readFileSync(paths.token, 'utf8').trim()
            // Half-open on our side, as the review's peer: our end stays writable after the daemon's FIN.
            const socket = net.connect({ path: paths.socket, allowHalfOpen: true })
            sockets.push(socket)
            socket.on('error', () => undefined)
            let got = ''
            socket.setEncoding('utf8')
            socket.on('data', (d: string) => { got += d })
            await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
            const hello = (t: string) => JSON.stringify({ t: 'hello', token: t, protocol: protocol.PTY_DAEMON_PROTOCOL })
            const rest = `${hello(token)}\n${JSON.stringify({ t: 'kill', id: 'victim' })}\n`
            if (split === 'one write') {
                socket.write(`${hello('f'.repeat(64))}\n${rest}`)
            } else {
                socket.write(`${hello('f'.repeat(64))}\n`)
                await expect.poll(() => got, { timeout: 3_000 }).toContain('"ok":false')
                socket.write(rest)
            }
            await sleep(500)
            expect(got, 'no answer to the second hello').not.toContain('"ok":true')
            expect((await owner.list())?.filter((t) => !t.exited).map((t) => t.id), 'the victim is still running').toEqual(['victim'])
        })
    }

    test('5a: the stall clock setting is ignored outside test mode', async () => {
        test.setTimeout(30_000)
        for (const mode of ['test', 'real'] as const) {
            const { client: owner, paths } = await startDaemon({
                CLIMANAGER_PTY_DAEMON_STALL_MS: '1500',
                ...(mode === 'real' ? { CLIMANGER_TEST_USERDATA: undefined } : {})
            })
            const count = path.join(tempDir('ticks'), 'held.count')
            await owner.spawn(shell('held', `i=0; while :; do i=$((i+1)); echo $i > '${count}'; head -c 20000 /dev/zero | tr '\\0' a; echo; sleep 0.05; done`))
            const c = await raw(paths)
            // Never confirmed: its queue pauses the pty, and the stall clock releases it into keep-tail.
            c.send({ t: 'attach', rid: 1, id: 'held' })
            owner.disconnect()
            const ticks = (): number => Number(fs.readFileSync(count, 'utf8').trim()) || 0
            await sleep(1_500)
            const paused = ticks()
            await sleep(4_000)
            const ran = ticks() - paused
            expect(ran >= 15, `${mode}: ${mode === 'test' ? 'the 1.5 s clock applies (released)' : 'the 60 s default applies (still paused)'} — ${ran} ticks`).toBe(mode === 'test')
            expect(c.closed(), `${mode}: the client is not let go`).toBe(false)
            cleanup()
        }
    })

    test('5b: the idle-exit setting is ignored outside test mode', async () => {
        test.setTimeout(30_000)
        for (const mode of ['test', 'real'] as const) {
            const { client, paths } = await startDaemon({
                CLIMANAGER_PTY_DAEMON_IDLE_MS: '1000',
                ...(mode === 'real' ? { CLIMANGER_TEST_USERDATA: undefined } : {})
            })
            const pid = client.daemon!.pid
            client.disconnect()
            await sleep(4_000)
            expect(alive(pid), `${mode}: ${mode === 'test' ? 'gone after 1 s idle' : 'still there (10 s default)'}`).toBe(mode === 'real')
            void paths
            cleanup()
        }
    })
})
