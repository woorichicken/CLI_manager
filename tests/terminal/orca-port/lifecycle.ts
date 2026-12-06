// Orca tests ported for group `lifecycle` — what happens to ptys, clients and the daemon itself.
// Source: github.com/stablyai/orca @04039cd (MIT, Copyright (c) 2026 Lovecast Inc.) —
//   src/main/daemon/providers/lifecycle/daemon-provider-restart.test.ts                 (1)
//   src/main/daemon/providers/routing/daemon-newer-protocol-relay-clients.test.ts       (1)
//   src/main/daemon/providers/routing/daemon-router-drained-legacy.performance.test.ts  (3 of 6 apply)
//   src/main/daemon/providers/routing/daemon-router-retired-legacy-attach.test.ts       (1)
//   src/main/daemon/providers/routing/daemon-unlisted-session.test.ts                   (9)
//   src/main/daemon/pty-subprocess/spawn-environment.test.ts                            (1 of 2 applies)
//   src/main/daemon/server/daemon-request-router.test.ts                                (1 of 2 applies)
//   src/main/daemon/transport/stream/daemon-stream-backpressure.test.ts                 (2 of 17 apply)
// Orca's relays, agent owners, fenced kill and per-session producer state machine are n/a (catalogue). The rows
// below are restated against our messages; the catalogue row for each says how.
import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync, execFileSync } from 'child_process'
import { PTY_DAEMON_PROTOCOL } from '../../../src/main/ptyDaemon/protocol'
import type { DaemonPty } from '../../../src/main/ptyDaemon/PtyDaemonClient'
import { useHarness, SHELL_ENV, alive, sleep, notBuilt, spawnLine } from './harness'

const STAGE_2 = 'needs stage 2 of decision 0023 (an app that discovers, hands over from, or retires daemons of other protocols) — not built'

test.describe('orca providers/lifecycle/daemon-provider-restart.test.ts', () => {
    const h = useHarness()

    async function twoShellsAndALostDaemon() {
        const { client } = await h.startClient()
        const daemonPid = client.daemon!.pid
        const shells: DaemonPty[] = []
        const exits: Record<string, unknown[]> = { a: [], b: [] }
        for (const id of ['a', 'b']) {
            const p = await client.spawn({ id, file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
            h.pids.push(p.pid)
            p.onExit((e) => exits[id].push(e))
            shells.push(p)
        }
        let lost = 0
        client.onLost = () => { lost++ }
        // A request in flight when the host goes: stop the daemon so it cannot answer, ask, then kill it.
        process.kill(daemonPid, 'SIGSTOP')
        const inFlight = (client as unknown as { request: (m: object) => Promise<unknown> }).request({ t: 'list', rid: 0 })
        await sleep(100)
        process.kill(daemonPid, 'SIGKILL')
        return { client, exits, inFlight, lost: () => lost }
    }

    test('ends its sessions as host loss, not as a stop that was never confirmed', async () => {
        const { exits, inFlight, lost } = await twoShellsAndALostDaemon()
        expect(await inFlight, 'the request in flight is answered, not left to time out').toMatchObject({ ok: false, error: 'disconnected' })
        await expect.poll(() => exits.a.length + exits.b.length, { timeout: 5_000 }).toBe(2)
        await sleep(300)
        expect(exits.a, 'exactly one exit each').toEqual([{ exitCode: -1 }])
        expect(exits.b).toEqual([{ exitCode: -1 }])
        expect(lost(), 'onLost once').toBe(1)
    })

    test('ends its sessions as host loss — the exit says why', async () => {
        // The second half of the same Orca case: its exit carries «Agent process lost; its terminal host or session is
        // gone», so the UI does not call it a program exit. Ours is a bare `{ exitCode: -1 }` (catalogue G13).
        test.fail(true, 'orca-port bug: a lost daemon reaches the app as a plain program exit `{ exitCode: -1 }` — no cause (catalogue G13)')
        const { exits } = await twoShellsAndALostDaemon()
        await expect.poll(() => exits.a.length, { timeout: 5_000 }).toBe(1)
        expect(Object.keys(exits.a[0] as object).sort(), 'the exit names its cause, not only exitCode -1').not.toEqual(['exitCode'])
    })
})

test.describe('orca providers/routing/daemon-newer-protocol-relay-clients.test.ts', () => {
    const h = useHarness()

    // Restated: we carry no relays, so «only ever carries relay requests, never a spawn or a notify» becomes «a client
    // of another protocol never drives this daemon», even when it sends its requests in the same write as its hello.
    test('only ever carries relay requests, and never a spawn or a notify', async () => {
        const { client, paths } = await h.startClient()
        const daemonPid = client.daemon!.pid
        const survivor = await client.spawn({ id: 'survivor', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(survivor.pid)
        const token = fs.readFileSync(paths.token, 'utf8').trim()
        const raw = await h.rawClient(paths, { hello: false })
        raw.send(
            JSON.stringify({ t: 'hello', token, protocol: 2 }) + '\n' +
            spawnLine(1, 'intruder', []) +
            '{"t":"kill","id":"survivor"}\n' +
            '{"t":"shutdown"}\n' +
            '{"t":"list","rid":2}\n'
        )
        await expect.poll(() => raw.closed(), { timeout: 5_000 }).toBe(true)
        expect(raw.lines, 'exactly one answer: the refused hello').toEqual([{ t: 'hello', ok: false, protocol: 1, pid: daemonPid, generation: client.daemon!.generation, error: 'protocol' }])
        const listed = await client.list()
        expect(listed?.map((t) => t.id)).toEqual(['survivor'])
        expect(listed?.[0].exited).toBeNull()
        expect(alive(daemonPid)).toBe(true)
        client.shutdown()
    })
})

test.describe('orca providers/routing/daemon-router-drained-legacy.performance.test.ts', () => {
    const h = useHarness()
    const retireLegacyDaemons = notBuilt('discovery and retirement of daemons of other protocols (0023 stage 2)')
    const handOver = notBuilt('live pty handover between daemons (0023 stage 2)')

    test('retires empty legacy generations after discovery while keeping generations with live PTYs or relays untouched', async () => {
        test.fixme(true, STAGE_2)
        // Older-protocol endpoints are stood in for by our daemon on other socket names in the same folder.
        const root = h.userData()
        const current = await h.startOwnDaemon({}, root)
        const socketDir = path.dirname(current.paths.socket)
        const emptyLegacy = await h.startOwnDaemon({}, root, path.join(socketDir, 'v0.sock'))
        const busyLegacy = await h.startOwnDaemon({}, root, path.join(socketDir, 'v-1.sock'))
        const shell = await busyLegacy.client.spawn({ id: 'live', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(shell.pid)
        await retireLegacyDaemons(root)
        await expect.poll(() => alive(emptyLegacy.child.pid!), { timeout: 5_000 }).toBe(false)
        expect(alive(busyLegacy.child.pid!)).toBe(true)
        expect(alive(shell.pid)).toBe(true)
    })

    test('retires a legacy generation once its last PTY exits and no relays remain', async () => {
        // Restated: our daemon is meant to exit by itself once nothing is left — an exited pty included.
        test.fail(true, 'orca-port bug: an exited pty keeps the daemon alive until someone sends `kill` — idle exit needs `hosted.size === 0` (catalogue G11)')
        const { client } = await h.startClient({ CLIMANAGER_PTY_DAEMON_IDLE_MS: '1500' })
        const daemonPid = client.daemon!.pid
        const p = await client.spawn({ id: 'done', file: '/bin/sh', args: ['-c', 'exit 3'], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        const exits: Array<{ exitCode: number }> = []
        p.onExit((e) => exits.push(e))
        await expect.poll(() => exits, { timeout: 5_000 }).toEqual([{ exitCode: 3 }])
        client.disconnect()
        await expect.poll(() => alive(daemonPid), { timeout: 1_500 + 1_000 + 1_000 }).toBe(false)
    })

    test('drops a legacy generation whose in-flight retirement completes across restart handoff', async () => {
        test.fixme(true, STAGE_2)
        const from = await h.startOwnDaemon()
        const retiring = retireLegacyDaemons(from.paths.dir)
        const to = await handOver(from.paths, h.userData())
        await retiring
        expect(alive(from.child.pid!)).toBe(false)
        expect(await to.list()).toEqual([])
    })
})

test.describe('orca providers/routing/daemon-router-retired-legacy-attach.test.ts', () => {
    const h = useHarness()
    const attachAcrossGenerations = notBuilt('attach-only reattach across daemon generations (0023 stage 2)')

    test('skips a legacy daemon that already accepted idle retirement and lands on the current daemon', async () => {
        test.fixme(true, STAGE_2)
        const current = await h.startOwnDaemon()
        const shell = await current.client.spawn({ id: 's1', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(shell.pid)
        const landed = await attachAcrossGenerations(current.paths.dir, 's1')
        expect(landed).toMatchObject({ protocol: PTY_DAEMON_PROTOCOL, pid: shell.pid })
    })
})

test.describe('orca providers/routing/daemon-unlisted-session.test.ts', () => {
    const h = useHarness()
    // To be written when the record becomes per protocol (`daemon-v<protocol>.pid`, content `<pid>\n<generation>\n` as
    // today's `daemon.pid`). Today one `daemon.pid` serves every protocol, so a v2 daemon overwrites a living v1's
    // record (catalogue G10). Orca's protocol 5 stands for «a protocol other than the current one».
    const mayUnaskedDaemonRunSessions: (dir: string | null, asked: Set<number>) => boolean = notBuilt('mayUnaskedDaemonRunSessions')
    const PER_PROTOCOL_RECORD = 'needs per-protocol daemon records (`daemon-v<n>.pid`) and a reader of other protocols\' records — today one `daemon.pid` for every protocol (catalogue G10)'

    function record(dir: string, protocol: number | string, content: string): void {
        fs.writeFileSync(path.join(dir, `daemon-v${protocol}.pid`), content)
    }
    function exitedPid(): number {
        return spawnSync(process.execPath, ['-e', '']).pid!
    }
    /** Counts process.kill calls while `run` runs (signal 0 to a pid ≤ 0 targets a process group). */
    function killCalls(run: () => void): number {
        const original = process.kill
        let calls = 0
        process.kill = ((...args: Parameters<typeof process.kill>) => {
            calls++
            return original.apply(process, args)
        }) as typeof process.kill
        try {
            run()
        } finally {
            process.kill = original
        }
        return calls
    }

    test('counts an older daemon that is still alive and no adapter asked', () => {
        test.fixme(true, PER_PROTOCOL_RECORD)
        const dir = h.userData()
        record(dir, 5, `${process.pid}\ngen\n`)
        expect(mayUnaskedDaemonRunSessions(dir, new Set())).toBe(true)
        expect(mayUnaskedDaemonRunSessions(dir, new Set([5]))).toBe(false)
    })

    test('ignores pid files that name no live process or no older protocol', () => {
        test.fixme(true, PER_PROTOCOL_RECORD)
        const dir = h.userData()
        expect(mayUnaskedDaemonRunSessions(dir, new Set())).toBe(false)
        record(dir, 'x', `${process.pid}\ngen\n`)
        expect(mayUnaskedDaemonRunSessions(dir, new Set())).toBe(false)
    })

    test('reads a pid file naming a process that has exited as no daemon', () => {
        test.fixme(true, PER_PROTOCOL_RECORD)
        const dir = h.userData()
        record(dir, 5, `${exitedPid()}\ngen\n`)
        expect(mayUnaskedDaemonRunSessions(dir, new Set())).toBe(false)
    })

    test('treats an unparsable or unreadable pid file as a daemon that may still run', () => {
        test.fixme(true, PER_PROTOCOL_RECORD)
        const dir = h.userData()
        record(dir, 5, 'not a pid record')
        expect(mayUnaskedDaemonRunSessions(dir, new Set())).toBe(true)
        const other = h.userData()
        fs.mkdirSync(path.join(other, 'daemon-v5.pid')) // EISDIR
        expect(mayUnaskedDaemonRunSessions(other, new Set())).toBe(true)
    })

    test('never probes a record whose pid is not a positive integer, and counts it as possibly running', () => {
        test.fixme(true, PER_PROTOCOL_RECORD)
        for (const pid of ['-1', '0', '1.5']) {
            const dir = h.userData()
            record(dir, 5, `${pid}\ngen\n`)
            let answer = false
            expect(killCalls(() => { answer = mayUnaskedDaemonRunSessions(dir, new Set()) }), `no signal for pid ${pid}`).toBe(0)
            expect(answer).toBe(true)
        }
    })

    test('never lets a torn record name a process by its integer prefix', () => {
        test.fixme(true, PER_PROTOCOL_RECORD)
        const n = exitedPid()
        // Orca's torn JSON records, and the same tears in our bare format.
        for (const content of [`{"pid": ${n}.5`, `{"pid": ${n}e3,`, `{"pid": ${n}`, `${n}.5`, `${n}e3`]) {
            const dir = h.userData()
            record(dir, 5, content)
            let answer = false
            expect(killCalls(() => { answer = mayUnaskedDaemonRunSessions(dir, new Set()) }), content).toBe(0)
            expect(answer, content).toBe(true)
        }
    })

    test('reads a bare record as a pid only when it is plain digits', () => {
        test.fixme(true, PER_PROTOCOL_RECORD)
        const n = exitedPid()
        for (const content of ['1e3', '0x10', `0${n}`, `${n}.0`]) {
            const dir = h.userData()
            record(dir, 5, content)
            let answer = false
            expect(killCalls(() => { answer = mayUnaskedDaemonRunSessions(dir, new Set()) }), content).toBe(0)
            expect(answer, content).toBe(true)
        }
        const dir = h.userData()
        record(dir, 5, `${n}\n`)
        expect(mayUnaskedDaemonRunSessions(dir, new Set())).toBe(false)
    })

    test('ignores a live pid file for the current protocol, which the inventory already asks', () => {
        test.fixme(true, PER_PROTOCOL_RECORD)
        const dir = h.userData()
        record(dir, PTY_DAEMON_PROTOCOL, `${process.pid}\ngen\n`)
        expect(mayUnaskedDaemonRunSessions(dir, new Set())).toBe(false)
    })

    test('treats an unreadable runtime directory as possibly owned', () => {
        test.fixme(true, PER_PROTOCOL_RECORD)
        expect(mayUnaskedDaemonRunSessions(path.join(h.userData(), 'missing'), new Set())).toBe(true)
        expect(mayUnaskedDaemonRunSessions(null, new Set())).toBe(true)
    })
})

test.describe('orca pty-subprocess/spawn-environment.test.ts', () => {
    const h = useHarness()

    // Restated: Orca drops the inherited Chromium crashpad pipe but keeps an explicit one. Ours: the pty's environment
    // is exactly what the app sent — nothing of the daemon's own environment (ELECTRON_RUN_AS_NODE, its folder and
    // socket) leaks in. App side (TerminalManager.spawnSpec passes env through unchanged): by reading.
    test('drops the inherited Chromium crashpad pipe but keeps an explicit one (#19792)', async () => {
        const { client } = await h.startClient()
        const p = await client.spawn({ id: 'env', file: '/usr/bin/env', args: [], cwd: os.tmpdir(), cols: 200, rows: 24, env: { PATH: '/usr/bin:/bin', ONLY: '1' } })
        let out = ''
        let exited = false
        p.onData((d) => { out += d })
        p.onExit(() => { exited = true })
        await expect.poll(() => exited, { timeout: 5_000 }).toBe(true)
        await sleep(200)
        const vars = new Map(out.split(/\r?\n/).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
        expect([...vars.keys()].sort()).toEqual(['ONLY', 'PATH', 'PWD', 'TERM'])
        expect(vars.get('TERM')).toBe('xterm-256color')
        expect(vars.get('ONLY')).toBe('1')
        for (const leaked of ['ELECTRON_RUN_AS_NODE', 'CLIMANAGER_PTY_DAEMON_DIR', 'CLIMANAGER_PTY_DAEMON_SOCKET']) expect(vars.has(leaked), leaked).toBe(false)
        client.shutdown()
    })
})

test.describe('orca server/daemon-request-router.test.ts', () => {
    const h = useHarness()

    test('a write to a session the host lost reads as host loss, not an unconfirmed stop', async () => {
        // Restated: `input` to an id the daemon no longer has. The client must learn the terminal is gone.
        test.fail(true, 'orca-port bug: input/resize/clear/kill for an unknown or exited id are dropped silently (catalogue G12)')
        const { client, paths } = await h.startClient()
        const raw = await h.rawClient(paths)
        raw.send('{"t":"input","id":"gone","data":"x"}\n')
        await expect.poll(() => raw.lines.some((l) => l.t === 'exit' && l.id === 'gone' && l.exitCode === -1), { timeout: 3_000 }).toBe(true)
        expect(await client.list()).toEqual([])
        client.shutdown()
    })
})

test.describe('orca transport/stream/daemon-stream-backpressure.test.ts', () => {
    const h = useHarness()
    const rssOf = (pid: number): number => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)]).toString().trim()) * 1024

    // Was fixme in the catalogue (no backpressure); cross review R6 added it. Orca pauses per session (≥ 200 KiB) and
    // never pauses a quiet sibling; ours pauses the ptys sending to a client more than 4 MB behind, quiet ones included
    // — so the case is restated as the catalogue does: memory stays bounded, and once the client reads again the quiet
    // session's output arrives and the flood resumes.
    test('pauses a flooding session on its own backlog and never pauses its quiet sibling', async () => {
        test.setTimeout(60_000)
        const { client } = await h.startClient()
        const daemonPid = client.daemon!.pid
        const flood = await client.spawn({ id: 'flood', file: '/bin/sh', args: ['-c', 'exec yes 0123456789abcdefghijklmnopqrstuvwxyz'], cwd: os.tmpdir(), cols: 120, rows: 40, env: SHELL_ENV })
        const tui = await client.spawn({ id: 'tui', file: '/bin/sh', args: ['-c', 'i=0; while true; do i=$((i+1)); echo "TUI-TICK $i"; sleep 0.2; done'], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(flood.pid, tui.pid)
        let floodBytes = 0
        let lastTick = 0
        flood.onData((d) => { floodBytes += d.length })
        tui.onData((d) => {
            for (const m of d.matchAll(/TUI-TICK (\d+)/g)) lastTick = Math.max(lastTick, Number(m[1]))
        })
        const socket = (client as unknown as { socket: import('net').Socket }).socket
        socket.pause()
        const samples: number[] = []
        for (let i = 0; i < 10; i++) {
            await sleep(500)
            samples.push(rssOf(daemonPid))
        }
        test.info().annotations.push({ type: 'rss MB', description: JSON.stringify(samples.map((b) => Math.round(b / 1048576))) })
        expect(Math.max(...samples), 'daemon memory stays bounded while the client does not read (under 400 MB)').toBeLessThan(400 * 1048576)
        const floodBefore = floodBytes
        socket.resume()
        await sleep(1_000)
        const tickAfterBacklog = lastTick
        await expect.poll(() => lastTick, { timeout: 10_000, message: 'the quiet session keeps flowing' }).toBeGreaterThanOrEqual(tickAfterBacklog + 5)
        await expect.poll(() => floodBytes - floodBefore, { timeout: 10_000, message: 'the flood resumes past what was buffered' }).toBeGreaterThan(16 * 1048576)
        expect(alive(daemonPid)).toBe(true)
        client.shutdown()
    })

    // Was fixme in the catalogue; R6 added the stall rule. Orca's (and our default) stall is 60 s; this test sets
    // CLIMANAGER_PTY_DAEMON_STALL_MS=3000 so it runs in seconds.
    test('sheds a stalled consumer at 60 s even while the user keeps typing', async () => {
        test.setTimeout(60_000)
        const { client: viewer, paths } = await h.startClient({ CLIMANAGER_PTY_DAEMON_STALL_MS: '3000' })
        const daemonPid = viewer.daemon!.pid
        // About 4 MB/s: enough to put a client that does not read 4 MB behind, slow enough for the reading one.
        const flood = await viewer.spawn({ id: 'flood', file: '/bin/sh', args: ['-c', 'while :; do yes 0123456789abcdef | head -c 200000; sleep 0.05; done'], cwd: os.tmpdir(), cols: 120, rows: 40, env: SHELL_ENV })
        const typing = await viewer.spawn({ id: 'typing', file: '/bin/cat', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(flood.pid, typing.pid)
        let viewerBytes = 0
        flood.onData((d) => { viewerBytes += d.length })

        const stalled = await h.rawClient(paths)
        stalled.send('{"t":"attach","rid":1,"id":"flood"}\n')
        await expect.poll(() => stalled.replies(1).length, { timeout: 10_000 }).toBe(1)
        stalled.send('{"t":"attached","id":"flood"}\n')
        stalled.socket.pause()
        // The user keeps typing on the stalled connection, once a second.
        const typist = setInterval(() => stalled.send('{"t":"input","id":"typing","data":"k"}\n'), 1_000)
        try {
            await expect.poll(() => stalled.closed(), { timeout: 20_000, message: 'the stalled client is let go' }).toBe(true)
        } finally {
            clearInterval(typist)
        }
        const afterShed = viewerBytes
        await expect.poll(() => viewerBytes - afterShed, { timeout: 10_000, message: 'the other client keeps getting output' }).toBeGreaterThan(1048576)
        expect(viewer.connected).toBe(true)
        expect((await viewer.list())?.map((t) => [t.id, t.exited])).toEqual([['flood', null], ['typing', null]])
        expect(alive(typing.pid)).toBe(true)
        expect(alive(daemonPid)).toBe(true)
        viewer.shutdown()
    })
})
