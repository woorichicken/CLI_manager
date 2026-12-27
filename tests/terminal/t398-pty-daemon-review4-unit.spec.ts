import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'
import Module from 'module'
import { PtyDaemonClient, ptyDaemonPaths, PtyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import * as protocol from '../../src/main/ptyDaemon/protocol'
import { Terminal } from '@xterm/headless'
import { spawn, execFileSync } from 'child_process'
import { APP_ROOT } from './helpers'

/**
 * T398 — the fourth cross review of the terminal daemon (DeepSeek · Nemotron, 12-07, on 728e1fa6, read against Orca
 * 04039cd — MIT, Copyright (c) 2026 Lovecast Inc.), each finding checked on the code first. Electron-less, as T419:
 * the built daemon with the real client, raw protocol clients, TerminalManager with the real TerminalMirror.
 *
 *  1 — an exited pty's mirror stays in the daemon for good (Orca keeps a short tombstone instead —
 *      terminal-host-session-exit.ts, terminal-host-tombstones.ts).
 *  2 — after a keep-tail `gap`, main's mirror keeps the cut stream (Orca: «Gaps reset downstream», keep-tail-drop.ts).
 *  4 — a dropped connection to a daemon that still runs reads as host loss (Orca tells death from a dropped
 *      connection — daemon-endpoint-errors.ts — and reattaches, daemon-pty-daemon-recovery.ts).
 *  3 — the snapshot an attach answers is the stock SerializeAddon's: a wrap-pending cursor, a scroll region (DECSTBM)
 *      are not in it, so a taken-over program's next relative output lands elsewhere (CATALOG §A — Orca patched the
 *      serializer: emulation/terminal-snapshot-ansi-buffers.ts, terminal-frame-restore-sequences.ts).
 *  5 — the token is written by whichever client finds none, without excluding the others: two first starts could
 *      write two tokens over each other while a daemon already serves (Orca writes it once — endpoint.rs:24-56).
 *      Two app processes (the client bundled), 10 rounds, every value the file took polled. (Until the fifth review
 *      this was four clients in one process — whose read and write cannot interleave, so it could not catch it.)
 *  6a — a daemon replacing a dead leftover socket unlinks it, then links its own: the name is absent between the
 *      two calls, and a client that looks then reads «no daemon» (Orca src/main/daemon/AGENTS.md: rename, never
 *      unlink-then-link — measured gaps on almost every observation).
 *  6c — a connection that never says hello stays open for good (Orca has no deadline either — ours, by judgement).
 *  7 — `killDetached` (a session deleted before any view took it over) kills whatever runs under the id, also a pty
 *      another app started there since the list was read (Orca fences every kill by incarnation).
 *  8 — keep-tail cuts the kept tail anywhere: a surrogate pair split in two reaches the app as a lone half (Orca
 *      daemon-stream-data-split.ts aligns the cut).
 *  3s — an attach answers the mirror's size, which a resize queued behind it has not reached (invariant 2).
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t398-${name}-`))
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

/** How often this daemon went keep-tail for a pty (its log): from then on the client's next output starts with a `gap`. */
const stalls = (paths: PtyDaemonPaths, id: string): number => fs.readFileSync(path.join(paths.dir, 'daemon.log'), 'utf8').split(`client stalled on ${id} `).length - 1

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

test.describe('T398 pty daemon fourth review (unit)', () => {
    test.afterEach(cleanup)

    test('1a: an exited pty every client has heard end of leaves the daemon', async () => {
        const { client } = await startDaemon()
        await client.spawn(shell('keep', 'sleep 120'))
        let ended = 0
        for (let i = 0; i < 12; i++) (await client.spawn(shell(`done-${i}`, `printf 'BYE-${i}'; exit 0`))).onExit(() => { ended++ })
        await expect.poll(() => ended, { timeout: 5_000 }).toBe(12)
        const listed = await waitFor(() => client.list(), (l) => (l ?? []).length === 1, 3_000)
        expect(listed?.map((t) => t.id), 'only the live pty is kept (its mirror is gone with the rest)').toEqual(['keep'])
    })

    test('1b: one that ended with nobody attached stays as a tombstone until an app takes its exit — and only a few do', async () => {
        const { client: keeper, paths } = await startDaemon()
        await keeper.spawn(shell('keep', 'sleep 120'))
        keeper.disconnect()
        const spawner = await raw(paths)
        for (let i = 0; i < 12; i++) spawner.send({ t: 'spawn', rid: i + 1, ...shell(`gone-${i}`, `sleep ${0.5 + i * 0.05}; printf 'LAST-${i}'; exit 3`) })
        await expect.poll(() => spawner.lines.filter((l) => l.t === 'reply').length, { timeout: 5_000 }).toBe(12)
        spawner.socket.destroy()
        await sleep(2_000)
        const probe = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        const exited = (await probe.list())?.filter((t) => t.exited) ?? []
        expect(exited.length, 'a bounded number of tombstones').toBeLessThanOrEqual(8)
        const newest = exited.map((t) => t.id).sort((x, y) => Number(x.split('-')[1]) - Number(y.split('-')[1])).at(-1)!
        expect(newest, 'the most recent are the ones kept').toBe('gone-11')
        const taken = await probe.attach(newest)
        expect(taken?.attach.snapshot, 'its last screen').toContain('LAST-11')
        const exit = await new Promise<any>((resolve) => { taken!.pty.onExit(resolve); taken!.pty.confirmAttached() })
        expect(exit.exitCode).toBe(3)
        const after = await waitFor(() => probe.list(), (l) => !(l ?? []).some((t) => t.id === newest), 3_000)
        expect(after?.map((t) => t.id), 'taken: the tombstone is gone').not.toContain(newest)
        probe.disconnect()
    })

    test("2: after a keep-tail gap, main's mirror is the daemon's again — no lines missing", async () => {
        test.setTimeout(90_000)
        const { client: owner, paths } = await startDaemon({ CLIMANAGER_PTY_DAEMON_STALL_MS: '1000' })
        const go = path.join(tempDir('go'), 'go')
        await owner.spawn(shell('tick', `while [ ! -f '${go}' ]; do sleep 0.1; done; i=0; while [ $i -lt 12000 ]; do i=$((i+1)); printf 'L%06d %068d\\n' $i 0; done; echo DONE-MARK; sleep 120`))
        owner.disconnect()
        const { tm, mirror } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        // 76-character lines: one row each in the 80-column pty, so the mirror's rows are the program's lines.
        await (tm as any).attachView('tick', os.tmpdir(), 80, 24)
        const socket = (app as unknown as { socket: net.Socket }).socket
        socket.pause()
        fs.writeFileSync(go, '')
        await expect.poll(() => stalls(paths, 'tick'), { timeout: 10_000 }).toBe(1)
        socket.resume()
        await expect.poll(() => mirror.tail('tick', 3).join('\n'), { timeout: 30_000 }).toContain('DONE-MARK')
        await sleep(500)
        const numbers = mirror.tail('tick', 1900).map((l) => /^L(\d{6}) /.exec(l)?.[1]).filter(Boolean).map(Number)
        const jumps = numbers.slice(1).filter((n, i) => n !== numbers[i] + 1).length
        expect(numbers.length, 'the mirror holds the last lines').toBeGreaterThan(1500)
        expect(jumps, "no hole in main's mirror after the gap").toBe(0)
        expect(numbers.at(-1)).toBe(12000)
    })

    test('4: a dropped connection to a daemon that still runs is not host loss — the session goes on', async () => {
        test.setTimeout(60_000)
        const { client: owner, paths } = await startDaemon()
        await owner.spawn(shell('keep', 'stty -echo; while read l; do echo "KEEP-$l"; done'))
        owner.disconnect()
        const { tm, mirror, exits } = appWithMirror()
        let out = ''
        tm.events.on('output', (id: string, data: string) => { if (id === 'keep') out += data })
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        await (tm as any).attachView('keep', os.tmpdir(), 80, 24)
        ;(app as unknown as { socket: net.Socket }).socket.destroy()
        await expect.poll(() => app.isAttached((tm as any).terminals.get('keep')), { timeout: 3_000 }).toBe(true)
        expect(exits, 'no exit').toEqual([])
        expect(mirror.tail('keep', 5).join('\n'), 'no «host stopped» line').not.toContain('Terminal host stopped')
        tm.writeInput('keep', 'ping\r')
        await expect.poll(() => out, { timeout: 5_000, message: 'the session answers again' }).toContain('KEEP-ping')
    })

    test('4g: a daemon that is gone is host loss (guard)', async () => {
        const { client: owner, paths } = await startDaemon()
        await owner.spawn(shell('keep', 'sleep 120'))
        owner.disconnect()
        const { tm, mirror, exits } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: false })
        await (tm as any).attachView('keep', os.tmpdir(), 80, 24)
        process.kill(app.daemon!.pid, 'SIGKILL')
        await expect.poll(() => exits.map((e) => e.exit.by), { timeout: 15_000 }).toEqual(['host'])
        expect(mirror.tail('keep', 5).join('\n')).toContain('Terminal host stopped')
    })

    /** A pty at `cols`×`rows` that draws `screen` and waits; attach from another client and replay the snapshot. */
    async function adoptedScreen(screen: string, cols: number, rows: number): Promise<Terminal> {
        const { client: owner, paths } = await startDaemon()
        const tui = await owner.spawn({ id: 'tui', file: '/bin/sh', args: ['-c', `printf '${screen}'; sleep 120`], cwd: os.tmpdir(), cols, rows, env: SH_ENV })
        let drawn = ''
        tui.onData((data) => { drawn += data })
        await expect.poll(() => drawn.endsWith(screen.slice(-4)), { intervals: [10] }).toBe(true)
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        const taken = await app.attach('tui')
        const term = new Terminal({ cols: taken!.attach.cols, rows: taken!.attach.rows, scrollback: 100, allowProposedApi: true })
        await new Promise<void>((resolve) => term.write(taken!.attach.snapshot, () => resolve()))
        app.disconnect()
        return term
    }
    const visible = (term: Terminal): string[] => {
        const b = term.buffer.active
        return Array.from({ length: term.rows }, (_, row) => b.getLine(b.baseY + row)?.translateToString(true) ?? '')
    }

    test('3a: a program taken over inside a scroll region keeps writing below its header (CATALOG §A «continues burst output below the header»)', async () => {
        const term = await adoptedScreen('HEADER1\\r\\nHEADER2\\r\\nHEADER3\\033[4;8r\\033[8;1H0123456789', 10, 8)
        // The program goes on as it would have: a new line, then text.
        await new Promise<void>((resolve) => term.write('\r\nburst1\r\nburst2', () => resolve()))
        expect(visible(term).map((l) => l.trimEnd())).toEqual(['HEADER1', 'HEADER2', 'HEADER3', '', '', '0123456789', 'burst1', 'burst2'])
    })

    test('3b: the cursor of a taken-over program is where it was (CATALOG §A «restores the exact cursor»)', async () => {
        const term = await adoptedScreen('0123456789\\033[3;5H', 10, 5)
        expect([term.buffer.active.cursorX, term.buffer.active.cursorY]).toEqual([4, 2])
    })

    test('5: two app processes starting the first daemon at once write the token once and share one daemon', async () => {
        test.setTimeout(180_000)
        // Separate processes: in one process the client's read-then-write of the token cannot interleave (fifth review).
        const work = tempDir('procs')
        const bundle = path.join(work, 'client.cjs')
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const esbuild = require(require.resolve('esbuild', { paths: [require.resolve('vite')] }))
        esbuild.buildSync({
            entryPoints: [path.join(APP_ROOT, 'src/main/ptyDaemon/PtyDaemonClient.ts')],
            bundle: true,
            platform: 'node',
            format: 'cjs',
            outfile: bundle,
            logLevel: 'silent'
        })
        const runner = path.join(work, 'app.cjs')
        fs.writeFileSync(
            runner,
            `const { PtyDaemonClient, ptyDaemonPaths } = require(${JSON.stringify(bundle)})
const [userData, execPath, entry, id] = process.argv.slice(2)
const client = new PtyDaemonClient(ptyDaemonPaths(userData), { execPath, entry })
client.ensure().then(async () => {
    const p = await client.spawn({ id, file: '/bin/sh', args: ['-c', 'sleep 60'], cwd: '/tmp', cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' } })
    process.stdout.write(JSON.stringify({ daemon: client.daemon.pid, generation: client.daemon.generation, shell: p.pid }))
    client.disconnect()
    setTimeout(() => process.exit(0), 100)
}, (e) => { process.stdout.write(JSON.stringify({ error: String(e) })); process.exit(1) })
`
        )
        const runApp = (userData: string, id: string): Promise<any> =>
            new Promise((resolve) => {
                const child = spawn(process.execPath, [runner, userData, electronBinary, entry, id], {
                    stdio: ['ignore', 'pipe', 'inherit'],
                    env: { ...process.env, CLIMANGER_TEST_USERDATA: userData }
                })
                let out = ''
                child.stdout!.on('data', (chunk: Buffer) => { out += chunk.toString() })
                child.on('exit', () => {
                    try {
                        resolve(JSON.parse(out))
                    } catch {
                        resolve({ error: `no answer: ${out}` })
                    }
                })
            })
        const rounds: Array<{ values: string[]; a: any; b: any }> = []
        for (let round = 0; round < 10; round++) {
            const userData = tempDir(`race${round}`)
            const paths = ptyDaemonPaths(userData)
            const values = new Set<string>()
            let polling = true
            const poll = (): void => {
                try {
                    const v = fs.readFileSync(paths.token, 'utf8')
                    values.add(v.trim() === '' ? '(empty)' : v.trim().slice(0, 8))
                } catch { /* not yet */ }
                if (polling) setImmediate(poll)
            }
            poll()
            const [a, b] = await Promise.all([runApp(userData, 'one'), runApp(userData, 'two')])
            polling = false
            for (const r of [a, b]) {
                if (r.daemon) pids.push(r.daemon)
                if (r.shell) pids.push(r.shell)
            }
            rounds.push({ values: [...values], a, b })
        }
        test.info().annotations.push({ type: 'rounds', description: JSON.stringify(rounds.map((r) => r.values)) })
        console.log('T398 5 rounds:', JSON.stringify(rounds.map((r) => ({ v: r.values, a: r.a.daemon ?? r.a.error, b: r.b.daemon ?? r.b.error }))))
        expect(rounds.filter((r) => r.a.error || r.b.error).map((r) => [r.a.error, r.b.error]), 'both apps get a shell').toEqual([])
        expect(rounds.filter((r) => r.a.daemon !== r.b.daemon), 'on one daemon').toEqual([])
        expect(rounds.filter((r) => r.values.length !== 1).map((r) => r.values), 'one token, never an empty or a second one').toEqual([])
    })

    test('6a: replacing a dead leftover socket never leaves the name missing', async () => {
        test.setTimeout(120_000)
        let missing = 0
        let rounds = 0
        for (let round = 0; round < 15; round++) {
            const paths = ptyDaemonPaths(tempDir(`stale${round}`))
            fs.mkdirSync(path.dirname(paths.socket), { recursive: true, mode: 0o700 })
            fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
            fs.writeFileSync(paths.token, 'a'.repeat(64) + '\n', { mode: 0o600 })
            // A daemon that crashed: its socket file stays, nothing listens on it.
            const holder = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(paths.socket)}, () => process.stdout.write('up'))`], { stdio: ['ignore', 'pipe', 'ignore'] })
            await new Promise<void>((resolve) => holder.stdout!.once('data', () => resolve()))
            const ended = new Promise((resolve) => holder.once('exit', resolve))
            holder.kill('SIGKILL')
            await ended
            expect(fs.existsSync(paths.socket), 'the leftover is there').toBe(true)
            let polling = true
            let sawPublish = false
            const poll = (): void => {
                try {
                    fs.lstatSync(paths.socket)
                } catch {
                    missing++
                }
                if (polling) setImmediate(poll)
            }
            poll()
            const d = spawn(electronBinary, [entry], { stdio: 'ignore', detached: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLIMANGER_TEST_USERDATA: paths.dir, CLIMANAGER_PTY_DAEMON_DIR: paths.dir, CLIMANAGER_PTY_DAEMON_SOCKET: paths.socket } })
            d.unref()
            pids.push(d.pid!)
            await expect.poll(() => { sawPublish = fs.existsSync(path.join(paths.dir, 'daemon.pid')); return sawPublish }, { timeout: 10_000, intervals: [20] }).toBe(true)
            polling = false
            rounds++
        }
        test.info().annotations.push({ type: 'missing observations', description: `${missing} in ${rounds} rounds` })
        expect(missing, 'the socket name is never missing while a daemon takes it over').toBe(0)
    })

    test('6c: a connection that never says hello is closed', async () => {
        const { paths } = await startDaemon({ CLIMANAGER_PTY_DAEMON_HELLO_MS: '1000' })
        const silent = net.connect(paths.socket)
        sockets.push(silent)
        let closed = false
        silent.on('close', () => { closed = true })
        silent.on('error', () => undefined)
        await expect.poll(() => closed, { timeout: 3_000, message: 'closed after the hello deadline' }).toBe(true)
    })

    test('7: deleting a session no view took over does not kill a pty another app started under its id since', async () => {
        const { client: owner, paths } = await startDaemon()
        await owner.spawn(shell('x', 'sleep 120'))
        const { tm } = appWithMirror()
        const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        tm.setPtyDaemon(app, { spawnNew: true })
        await (tm as any).adoptable
        // Meanwhile another app ends that pty and starts the session again under the same id.
        await new Promise<void>((resolve) => { owner.send({ t: 'kill', id: 'x' }); setTimeout(resolve, 300) })
        const again = await owner.spawn(shell('x', 'sleep 120'))
        // This app deletes the session it never showed.
        tm.killTerminal('x')
        await sleep(1_000)
        const listed = (await owner.list())?.find((t) => t.id === 'x')
        expect(listed ? listed.exited : 'gone', "the other app's pty runs on").toBeNull()
        expect(listed?.pid).toBe(again.pid)
    })

    test('8: keep-tail never hands the app half of a surrogate pair', async () => {
        test.setTimeout(180_000)
        const { client: owner, paths } = await startDaemon({ CLIMANAGER_PTY_DAEMON_STALL_MS: '300' })
        // Emoji only (two UTF-16 units each), after one odd ASCII byte per line: cuts land on both parities.
        await owner.spawn(shell('emoji', `e=$(printf '\\360\\237\\230\\200'); l=x; i=0; while [ $i -lt 400 ]; do l=$l$e; i=$((i+1)); done; while :; do printf '%s\\n' $l; done`))
        owner.disconnect()
        const c = await raw(paths)
        c.send({ t: 'attach', rid: 1, id: 'emoji' })
        await expect.poll(() => c.lines.some((m) => m.t === 'reply' && m.rid === 1), { timeout: 5_000 }).toBe(true)
        c.send({ t: 'attached', id: 'emoji' })
        const lone: string[] = []
        for (let cycle = 0; cycle < 8; cycle++) {
            const from = c.lines.length
            const before = stalls(paths, 'emoji')
            c.socket.pause()
            // However long the sh loop takes to queue 200 KiB on a loaded machine; then the tail is cut on for a while.
            await expect.poll(() => stalls(paths, 'emoji'), { timeout: 20_000 }).toBeGreaterThan(before)
            await sleep(300)
            c.socket.resume()
            await expect.poll(() => c.lines.slice(from).some((m) => m.t === 'gap'), { timeout: 10_000 }).toBe(true)
            const gapAt = c.lines.findIndex((m, i) => i >= from && m.t === 'gap')
            await expect.poll(() => c.lines.slice(gapAt + 1).some((m) => m.t === 'output')).toBe(true)
            const next = c.lines.slice(gapAt + 1).find((m) => m.t === 'output')
            const first = next?.data.charCodeAt(0) ?? 0
            if (first >= 0xdc00 && first <= 0xdfff) lone.push(`cycle ${cycle}`)
        }
        expect(lone, 'no output after a gap starts with a lone low surrogate').toEqual([])
    })

    test('3s: an attach queued behind output answers the size the pty has, or one it reaches before output flows', async () => {
        const { client: owner, paths } = await startDaemon()
        await owner.spawn(shell('big', 'i=0; while [ $i -lt 20000 ]; do printf "\\033[3%dmline %d abcdefghijklmnopqrstuvwxyz0123456789\\033[0m\\r\\n" $((i % 7)) $i; i=$((i+1)); done; sleep 120'))
        const c = await raw(paths)
        // An attach, then a resize in the same write: the daemon handles both lines in one turn, so the resize reaches
        // the pty while the attach's snapshot still waits in a write callback, and the mirror reaches the new size only
        // in a callback queued behind it. (From the app the resize comes from another app — R7.)
        c.socket.write(JSON.stringify({ t: 'attach', rid: 1, id: 'big' }) + '\n' + JSON.stringify({ t: 'resize', id: 'big', cols: 120, rows: 40 }) + '\n')
        await expect.poll(() => c.lines.find((m) => m.t === 'reply' && m.rid === 1), { timeout: 5_000 }).toBeTruthy()
        const reply = c.lines.find((m) => m.t === 'reply' && m.rid === 1).attach
        const pty = (await owner.list())!.find((t) => t.id === 'big')!
        test.info().annotations.push({ type: 'sizes', description: JSON.stringify({ reply: [reply.cols, reply.rows], pty: [pty.cols, pty.rows] }) })
        expect([reply.cols, reply.rows], 'the snapshot is at the pty size').toEqual([pty.cols, pty.rows])
        // Invariant 6: the snapshot and the output after it hold each line once.
        c.send({ t: 'attached', id: 'big' })
        await expect.poll(() => /line 19999 /.test(reply.snapshot + c.lines.filter((m) => m.t === 'output').map((m) => m.data).join('')), { timeout: 30_000 }).toBe(true)
        await sleep(300)
        const stream = reply.snapshot + c.lines.filter((m) => m.t === 'output' && m.id === 'big').map((m) => m.data).join('')
        const seen = new Map<string, number>()
        for (const [, n] of stream.matchAll(/line (\d+) abc/g)) seen.set(n, (seen.get(n) ?? 0) + 1)
        expect([...seen.values()].filter((count) => count > 1).length, 'no line twice').toBe(0)
        expect(seen.has('19999'), 'the last line is there').toBe(true)
    })
})
