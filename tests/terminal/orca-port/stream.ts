// Orca transport/stream/daemon-stream-backpressure.test.ts (04039cd, MIT — Copyright (c) 2026 Lovecast Inc.), re-read
// for the Orca-design pass (2026-12-07): Orca keeps a backlog per (client, session), pauses a session's pty on its own
// backlog (200 KiB → pause, 32 KiB → resume), and a session stalled 60 s with no progress is switched to keep-tail —
// its oldest queued output is dropped, a `dataGap` is sent, the pty reads again — instead of ending anything.
//
// Orca drives its state machine directly (`setQueued`, fake timers). We have no such seam, so each case is restated as
// what a client sees over the socket: a «ticker» program bumps a counter file before every chunk it prints — while
// its pty is paused the write blocks and the counter stops. The 60 s stall is CLIMANAGER_PTY_DAEMON_STALL_MS=3000.
import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { useHarness, spawnLine, sleep, alive, SHELL_ENV } from './harness'

/** Prints `bytes` per tick every `ms`, after writing its tick count to `file`. */
function ticker(file: string, bytes: number, ms: number): string[] {
    return ['-c', `i=0; while :; do i=$((i+1)); echo $i > '${file}'; head -c ${bytes} /dev/zero | tr '\\0' a; echo; sleep ${ms / 1000}; done`]
}

function ticks(file: string): number {
    try {
        return Number(fs.readFileSync(file, 'utf8').trim()) || 0
    } catch {
        return 0
    }
}

const rssOf = (pid: number): number => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)]).toString().trim()) * 1024

test.describe('orca transport/stream/daemon-stream-backpressure.test.ts (per-session backlog)', () => {
    const h = useHarness()

    function tickFile(name: string): string {
        const dir = h.userData('ticks')
        return path.join(dir, `${name}.count`)
    }

    test('per session: a flooding session pauses on its own backlog and never pauses its quiet sibling', async () => {
        test.setTimeout(60_000)
        const { client, paths } = await h.startClient()
        const raw = await h.rawClient(paths)
        const quiet = tickFile('tui')
        // Orca: flood 200 KiB queued → paused; tui 1 KiB queued → never paused. Here the client stops reading while
        // `flood` (yes) floods and `tui` prints 4 KB every 200 ms — far under 200 KiB in the few seconds measured.
        raw.send(spawnLine(1, 'flood', ['-c', 'exec yes 0123456789abcdefghijklmnopqrstuvwxyz']))
        raw.send(spawnLine(2, 'tui', ticker(quiet, 4000, 200)))
        await expect.poll(() => raw.replies(2).length, { timeout: 5_000 }).toBe(1)
        for (const r of [raw.replies(1)[0], raw.replies(2)[0]]) h.pids.push(r.pid)
        raw.socket.pause()
        await sleep(2_000)
        const before = ticks(quiet)
        await sleep(3_000)
        expect(ticks(quiet) - before, 'the quiet session keeps running while its sibling floods (≈15 ticks in 3 s)').toBeGreaterThanOrEqual(8)
        client.shutdown()
    })

    test('sheds a stalled consumer at 60 s even while the user keeps typing — the session resumes, nothing ends', async () => {
        test.setTimeout(60_000)
        const { client, paths } = await h.startClient({ CLIMANAGER_PTY_DAEMON_STALL_MS: '3000' })
        const daemonPid = client.daemon!.pid
        const raw = await h.rawClient(paths)
        const count = tickFile('tui')
        // 20 KB every 50 ms: past the per-session 200 KiB in well under a second once the client stops reading.
        raw.send(spawnLine(1, 'tui', ticker(count, 20000, 50)))
        await expect.poll(() => raw.replies(1).length, { timeout: 5_000 }).toBe(1)
        h.pids.push(raw.replies(1)[0].pid)
        raw.socket.pause()
        const typist = setInterval(() => raw.send('{"t":"input","id":"tui","data":"a"}\n'), 1_000)
        try {
            // Orca: paused while the backlog is held …
            await sleep(1_500)
            const pausedAt = ticks(count)
            await sleep(1_000)
            expect(ticks(count) - pausedAt, 'paused on its backlog (typing does not keep it running)').toBeLessThanOrEqual(2)
            // … then, 60 s (here 3 s) without progress, released into keep-tail: the pty runs again.
            const released = ticks(count)
            await expect.poll(() => ticks(count) - released, { timeout: 8_000, message: 'the stalled session is released and runs again' }).toBeGreaterThanOrEqual(10)
        } finally {
            clearInterval(typist)
        }
        expect(raw.closed(), 'the stalled client is not disconnected (no session of it ends)').toBe(false)
        expect(rssOf(daemonPid), 'keep-tail bounds the daemon (under 300 MB)').toBeLessThan(300 * 1048576)
        // Reading again: the dropped stretch is announced, then output flows.
        raw.socket.resume()
        await expect.poll(() => raw.lines.some((l) => l.t === 'gap' && l.id === 'tui'), { timeout: 10_000, message: 'a gap marks the dropped output' }).toBe(true)
        const seen = raw.lines.length
        await expect.poll(() => raw.lines.slice(seen).some((l) => l.t === 'output' && l.id === 'tui'), { timeout: 5_000 }).toBe(true)
        expect((await client.list())?.map((t) => [t.id, t.exited])).toEqual([['tui', null]])
        expect(alive(daemonPid)).toBe(true)
        client.shutdown()
    })

    test('a respawn under the same id starts clean after its predecessor was paused — and inherits no keep-tail', async () => {
        test.setTimeout(60_000)
        const { client, paths } = await h.startClient()
        const raw = await h.rawClient(paths)
        const first = tickFile('first')
        const second = tickFile('second')
        raw.send(spawnLine(1, 'tui', ticker(first, 20000, 50)))
        await expect.poll(() => raw.replies(1).length, { timeout: 5_000 }).toBe(1)
        raw.socket.pause()
        // The predecessor pauses on its backlog.
        await expect.poll(async () => { const a = ticks(first); await sleep(700); return ticks(first) - a }, { timeout: 10_000 }).toBeLessThanOrEqual(1)
        // Killed and spawned again under the same id, still without reading: the new one owes nothing.
        raw.send('{"t":"kill","id":"tui"}\n')
        raw.send(spawnLine(2, 'tui', ticker(second, 100, 100)))
        await sleep(3_000)
        expect(ticks(second), 'the respawn runs (≈30 ticks in 3 s), not paused for its predecessor').toBeGreaterThanOrEqual(15)
        client.shutdown()
    })

    test("closing one connection drops only that connection's delivery credit", async () => {
        test.setTimeout(60_000)
        const { client: kept, paths } = await h.startClient()
        const count = tickFile('tui')
        const tui = await kept.spawn({ id: 'tui', file: '/bin/sh', args: ticker(count, 20000, 50), cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(tui.pid)
        let keptBytes = 0
        tui.onData((d) => { keptBytes += d.length })
        const other = await h.rawClient(paths)
        other.send('{"t":"attach","rid":1,"id":"tui"}\n')
        await expect.poll(() => other.replies(1).length, { timeout: 5_000 }).toBe(1)
        other.send('{"t":"attached","id":"tui"}\n')
        other.socket.pause()
        // The stalled one holds the session back; once it is gone, the reading one's credit alone decides.
        await sleep(2_000)
        other.socket.destroy()
        const after = keptBytes
        const ticked = ticks(count)
        await expect.poll(() => keptBytes - after, { timeout: 5_000 }).toBeGreaterThan(1048576)
        expect(ticks(count) - ticked, 'the session runs at the reading client\'s pace').toBeGreaterThanOrEqual(20)
        kept.shutdown()
    })

    test('a viewerless producer is skipped until a client attaches, then pauses again', async () => {
        test.setTimeout(60_000)
        const { client, paths } = await h.startClient()
        const count = tickFile('tui')
        const spawner = await h.rawClient(paths)
        spawner.send(spawnLine(1, 'tui', ticker(count, 20000, 50)))
        await expect.poll(() => spawner.replies(1).length, { timeout: 5_000 }).toBe(1)
        h.pids.push(spawner.replies(1)[0].pid)
        spawner.socket.destroy()
        // Nobody watches: it runs.
        const a = ticks(count)
        await sleep(1_500)
        expect(ticks(count) - a, 'viewerless: never paused').toBeGreaterThanOrEqual(10)
        // A viewer attaches and stops reading: paused again on that viewer's backlog.
        const viewer = await h.rawClient(paths)
        viewer.send('{"t":"attach","rid":1,"id":"tui"}\n')
        await expect.poll(() => viewer.replies(1).length, { timeout: 5_000 }).toBe(1)
        viewer.send('{"t":"attached","id":"tui"}\n')
        viewer.socket.pause()
        await expect.poll(async () => { const b = ticks(count); await sleep(700); return ticks(count) - b }, { timeout: 10_000, message: 'paused again for the viewer' }).toBeLessThanOrEqual(1)
        client.shutdown()
    })
})
