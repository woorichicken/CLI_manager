// herdr rules ported for group `herdr` — the documented behaviour of herdr's server, as cases for our daemon.
// Source: herdr docs `session-state.mdx` and `persistence-remote.mdx` (Apache-2.0). No herdr code is copied: each rule
// (quoted in the test title's source line) is turned into a case against our messages. H9 and H10 (one writable
// attach client, observers) are n/a — one app per userData is the only client (catalogue).
import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { PTY_DAEMON_PROTOCOL, socketFileName } from '../../../src/main/ptyDaemon/protocol'
import { PtyDaemonClient, PtyDaemonSpawnError, DaemonPty } from '../../../src/main/ptyDaemon/PtyDaemonClient'
import { useHarness, SHELL_ENV, alive, sleep, notBuilt, electronBinary } from './harness'

const STAGE_2 = 'needs stage 2 of decision 0023 (handing live ptys from one daemon to the next) — not built'

/** `echo` the shell's own pid with a marker, return it. */
async function shellPid(p: DaemonPty, read: () => string, marker: string): Promise<number> {
    p.write(`echo ${marker}=$$\n`)
    let pid = 0
    await expect.poll(() => {
        const m = new RegExp(`${marker}=(\\d+)`).exec(read())
        pid = m ? Number(m[1]) : 0
        return pid
    }, { timeout: 5_000 }).toBeGreaterThan(0)
    return pid
}

test.describe('herdr docs', () => {
    const h = useHarness()

    // H1 — session-state «Live handoff»: «Plain update installs the new client and keeps endpoint-generation-1 servers running».
    // T386 covers it with the whole app (SIGKILL); this is the protocol half: the app's connection drops without a goodbye.
    test('H1 plain update keeps the running daemon: same pid, generation and shell', async () => {
        const { client, paths } = await h.startClient()
        const before = { ...client.daemon! }
        const p = await client.spawn({ id: 'sh', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(p.pid)
        let out = ''
        p.onData((d) => { out += d })
        const pid = await shellPid(p, () => out, 'H1A')
        // An app killed mid-session: the socket just goes.
        ;(client as unknown as { socket: import('net').Socket }).socket.destroy()
        await sleep(300)
        const next = h.client(paths)
        await next.ensure()
        expect(next.daemon).toEqual(before)
        expect(fs.readFileSync(path.join(paths.dir, 'daemon.pid'), 'utf8').split('\n').slice(0, 3)).toEqual([String(before.pid), before.generation, String(PTY_DAEMON_PROTOCOL)])
        const taken = await next.attach('sh')
        let live = ''
        taken!.pty.onData((d) => { live += d })
        taken!.pty.confirmAttached()
        expect(await shellPid(taken!.pty, () => live, 'H1B')).toBe(pid)
        next.shutdown()
    })

    // H2 — persistence-remote: «A version difference alone does not replace or restart a running remote server».
    test('H2 an app build of another version but the same protocol reuses the running daemon', async () => {
        const { client, paths } = await h.startClient()
        const before = { ...client.daemon! }
        const p = await client.spawn({ id: 'keep', file: '/bin/sh', args: ['-c', 'sleep 60'], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(p.pid)
        client.disconnect()
        // Another build: its daemon entry is somewhere else (it would start that one if none answered).
        const otherBuild = new PtyDaemonClient(paths, { execPath: electronBinary, entry: path.join(h.userData('other-build-'), 'ptyDaemon.js') })
        await otherBuild.ensure()
        expect(otherBuild.daemon).toEqual(before)
        expect((await otherBuild.list())?.map((t) => [t.id, t.exited])).toEqual([['keep', null]])
        otherBuild.disconnect()
        await sleep(300)
        expect(alive(before.pid), 'nothing sent shutdown').toBe(true)
        expect(alive(p.pid)).toBe(true)
    })

    // H3 — session-state: «A stop is required only for the one-time upgrade from a pre-generation-1 server».
    test('H3 a protocol bump: the new client is refused and the old daemon keeps its ptys; the new one gets its own socket', async () => {
        const { client, paths } = await h.startClient()
        const p = await client.spawn({ id: 'old', file: '/bin/sh', args: ['-c', 'sleep 60'], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(p.pid)
        const token = fs.readFileSync(paths.token, 'utf8').trim()
        const raw = await h.rawClient(paths, { hello: false })
        raw.send(JSON.stringify({ t: 'hello', token, protocol: PTY_DAEMON_PROTOCOL + 1 }) + '\n')
        await expect.poll(() => raw.closed(), { timeout: 5_000 }).toBe(true)
        expect(raw.lines).toEqual([expect.objectContaining({ t: 'hello', ok: false, protocol: PTY_DAEMON_PROTOCOL, error: 'protocol' })])
        expect((await client.list())?.map((t) => [t.id, t.exited])).toEqual([['old', null]])
        expect(alive(p.pid)).toBe(true)
        expect(socketFileName(PTY_DAEMON_PROTOCOL + 1)).toBe(`v${PTY_DAEMON_PROTOCOL + 1}.sock`)
        expect(socketFileName(PTY_DAEMON_PROTOCOL + 1)).not.toBe(socketFileName())
        client.shutdown()
    })

    // H4 — persistence-remote: «On Linux and macOS, the server ignores SIGHUP … use `server stop` or SIGTERM; shutdown logs record the reason».
    test('H4 SIGHUP is ignored; SIGTERM ends every pty, logs why and exits 0', async () => {
        const d = await h.startOwnDaemon()
        const p = await d.client.spawn({ id: 'sleeper', file: '/bin/sh', args: ['-c', 'sleep 60'], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(p.pid)
        process.kill(d.child.pid!, 'SIGHUP')
        await expect.poll(() => d.log(), { timeout: 5_000 }).toContain('SIGHUP ignored')
        expect(alive(d.child.pid!)).toBe(true)
        expect(alive(p.pid)).toBe(true)
        process.kill(d.child.pid!, 'SIGTERM')
        expect(await d.exited).toEqual({ code: 0, signal: null })
        expect(d.log()).toContain('SIGTERM: ending every terminal')
        await expect.poll(() => alive(p.pid), { timeout: 5_000 }).toBe(false)
    })

    // H5 — session-state «Live handoff»: «Handoff … transfers live panes … in-flight requests, waits, subscription
    // streams, client sockets … may be interrupted; clients should reconnect».
    test('H5 a handoff moves live panes; a client whose socket was cut reconnects to them', async () => {
        test.fixme(true, STAGE_2)
        const handOver = notBuilt('live pty handover between daemons (0023 stage 2)')
        const d1 = await h.startOwnDaemon()
        const p = await d1.client.spawn({ id: 'pane', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(p.pid)
        const d2 = await handOver(d1)
        const again = h.client(d2.paths)
        const taken = await again.attach('pane')
        expect(taken!.attach.pid).toBe(p.pid)
    })

    // H6 — persistence-remote: «Updated Unix servers can send more than 64 panes in one handoff by transferring them in batches».
    test('H6 a handoff carries more than 64 panes (fds passed in batches)', async () => {
        test.fixme(true, STAGE_2)
        const handOver = notBuilt('live pty handover between daemons (0023 stage 2)')
        const d1 = await h.startOwnDaemon()
        const pids: number[] = []
        for (let i = 0; i < 65; i++) {
            const p = await d1.client.spawn({ id: `p${i}`, file: '/bin/sh', args: ['-c', 'sleep 60'], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
            pids.push(p.pid)
            h.pids.push(p.pid)
        }
        const d2 = await handOver(d1)
        expect((await d2.client.list())?.map((t: { pid: number }) => t.pid).sort()).toEqual([...pids].sort())
    })

    // H7 — persistence-remote: «Remote attach asks before stopping a server … The default answer is No; stopping the
    // server ends its pane processes». Ours: a newer-protocol app never stops an older daemon — it cannot even greet it.
    test('H7 a newer-protocol app cannot stop or kill in an older daemon', async () => {
        const { client, paths } = await h.startClient()
        const daemonPid = client.daemon!.pid
        const p = await client.spawn({ id: 'pane', file: '/bin/sh', args: ['-c', 'sleep 60'], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(p.pid)
        const token = fs.readFileSync(paths.token, 'utf8').trim()
        const raw = await h.rawClient(paths, { hello: false })
        raw.send(JSON.stringify({ t: 'hello', token, protocol: PTY_DAEMON_PROTOCOL + 1 }) + '\n{"t":"kill","id":"pane"}\n{"t":"shutdown"}\n')
        await expect.poll(() => raw.closed(), { timeout: 5_000 }).toBe(true)
        await sleep(300)
        expect(alive(daemonPid)).toBe(true)
        expect(alive(p.pid)).toBe(true)
        expect((await client.list())?.map((t) => [t.id, t.exited])).toEqual([['pane', null]])
        client.shutdown()
    })

    // H8 — persistence-remote: «Removing a saved machine only disconnects the client; it does not stop that machine's sessions».
    // Ours: PtyDaemonClient.disconnect() (the `install-update` path, killAll({ keepDaemonPtys: true })).
    test('H8 a client that disconnects leaves the daemon\'s ptys running', async () => {
        const { client, paths } = await h.startClient()
        const p = await client.spawn({ id: 'kept', file: '/bin/sh', args: ['-c', 'sleep 60'], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(p.pid)
        client.disconnect()
        await sleep(500)
        expect(alive(p.pid)).toBe(true)
        const next = h.client(paths)
        expect((await next.list())?.map((t) => [t.id, t.pid, t.exited])).toEqual([['kept', p.pid, null]])
        next.shutdown()
    })

    // H11 — session-state: «Detach and reattach … recent screen returns from the live terminal; processes keep running».
    // T386 checks attaching mid-stream with a second client; this is detach → output while nobody is there → reattach.
    test('H11 detach and reattach: what the program printed while detached comes back, and it keeps running', async () => {
        const { client, paths } = await h.startClient()
        const p = await client.spawn({
            id: 'ticker', file: '/bin/sh', args: ['-c', 'i=0; while true; do i=$((i+1)); echo "H11-TICK $i"; sleep 0.1; done'],
            cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV
        })
        h.pids.push(p.pid)
        let seen = ''
        p.onData((d) => { seen += d })
        await expect.poll(() => seen.includes('H11-TICK 3'), { timeout: 5_000 }).toBe(true)
        client.disconnect()
        const lastSeen = Math.max(...[...seen.matchAll(/H11-TICK (\d+)/g)].map((m) => Number(m[1])))
        await sleep(1_000)
        const next = h.client(paths)
        const taken = await next.attach('ticker')
        expect(taken!.attach.pid).toBe(p.pid)
        expect(taken!.attach.exited).toBeNull()
        const inSnapshot = [...taken!.attach.snapshot.matchAll(/H11-TICK (\d+)/g)].map((m) => Number(m[1]))
        expect(Math.max(...inSnapshot), 'ticks printed while detached are in the screen').toBeGreaterThan(lastSeen + 3)
        let live = ''
        taken!.pty.onData((d) => { live += d })
        taken!.pty.confirmAttached()
        await expect.poll(() => [...live.matchAll(/H11-TICK (\d+)/g)].map((m) => Number(m[1])).some((n) => n > Math.max(...inSnapshot)), { timeout: 5_000 }).toBe(true)
        next.shutdown()
    })

    // H12 — persistence-remote: «If a saved directory is unavailable or the shell cannot start, the pane stays … with an
    // error instead of disappearing». Ours: the client is told (the spawn is refused, or one exit arrives) and the
    // daemon keeps serving — the app shows an exited session.
    test('H12 a missing cwd: the client is told once and the daemon keeps serving', async () => {
        const { client } = await h.startClient()
        const daemonPid = client.daemon!.pid
        let refused: unknown = null
        const exits: unknown[] = []
        try {
            const p = await client.spawn({ id: 'nowhere', file: '/bin/sh', args: ['-c', 'echo hi'], cwd: '/nonexistent/dir', cols: 80, rows: 24, env: SHELL_ENV })
            p.onExit((e) => exits.push(e))
        } catch (e) {
            refused = e
        }
        if (refused) {
            expect(refused).toBeInstanceOf(PtyDaemonSpawnError)
        } else {
            await expect.poll(() => exits.length, { timeout: 5_000 }).toBe(1)
            await sleep(300)
            expect(exits).toHaveLength(1)
        }
        expect(alive(daemonPid)).toBe(true)
        expect(await client.list()).not.toBeNull()
        client.shutdown()
    })

    // H13 — session-state «Endpoint generation»: the generation is the same across reconnects to one daemon and
    // different once that daemon is gone and another started.
    test('H13 the generation is stable across reconnects and changes with a new daemon', async () => {
        const { client, paths } = await h.startClient()
        const first = { ...client.daemon! }
        client.disconnect()
        const again = h.client(paths)
        await again.ensure()
        expect(again.daemon).toEqual(first)
        process.kill(first.pid, 'SIGKILL')
        await expect.poll(() => alive(first.pid), { timeout: 5_000 }).toBe(false)
        await expect.poll(() => again.connected, { timeout: 5_000 }).toBe(false)
        const fresh = h.client(paths)
        await fresh.ensure()
        h.pids.push(fresh.daemon!.pid)
        expect(fresh.daemon!.pid).not.toBe(first.pid)
        expect(fresh.daemon!.generation).not.toBe(first.generation)
        expect(fresh.daemon!.generation).toMatch(/^[0-9a-f]{16}$/)
        fresh.shutdown()
    })
})

