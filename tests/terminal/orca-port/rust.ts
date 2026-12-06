// Orca tests ported for group `rust` — the native host's end-to-end daemon tests, restated against our daemon.
// Source: github.com/stablyai/orca @04039cd (MIT, Copyright (c) 2026 Lovecast Inc.) —
//   native/orca-terminal-host/tests/daemon_integration.rs (3 of 4 apply; the Windows named-pipe test is n/a)
// Each Rust test is a long script; the parts that apply are kept in Orca's order (the catalogue lists which letters
// are n/a: binary-v1 streams, OSC 7 cwd tracking, process inspection, fenced kill, agent sessions, background-job
// detection). The daemon here is one this test process started itself, so its exit code can be read.
import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import { spawn } from 'child_process'
import { PTY_DAEMON_PROTOCOL } from '../../../src/main/ptyDaemon/protocol'
import { useHarness, SHELL_ENV, alive, sleep, notBuilt, spawnLine, electronBinary, daemonEntry, RawClient } from './harness'

test.describe('orca native/orca-terminal-host/tests/daemon_integration.rs', () => {
    const h = useHarness()

    test('daemon_protocol_v66_pty_lifecycle_binary_v1_and_occupied_exit_20', async () => {
        test.setTimeout(60_000)
        const d = await h.startOwnDaemon()
        const generation = d.client.daemon!.generation

        await test.step('a. a second daemon on the same socket exits (Orca: code 20; ours: 0 and a log line); the first still answers', async () => {
            const out = fs.openSync(d.paths.log, 'a', 0o600)
            const second = spawn(electronBinary, [daemonEntry], {
                stdio: ['ignore', out, out],
                env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLIMANAGER_PTY_DAEMON_DIR: d.paths.dir, CLIMANAGER_PTY_DAEMON_SOCKET: d.paths.socket }
            })
            fs.closeSync(out)
            h.pids.push(second.pid!)
            const code = await new Promise<number | null>((resolve) => second.once('exit', (c) => resolve(c)))
            expect(code).toBe(0)
            expect(d.log()).toContain('another daemon serves this socket')
            expect(await d.client.list()).toEqual([])
            expect(alive(d.child.pid!)).toBe(true)
        })

        // Ours adds the protocol and the start time (seventh review #1 — what a client checks before reading a live pid
        // as this daemon); the first two lines are Orca's.
        await test.step('b. daemon.pid is `<pid>\\n<generation>\\n<protocol>\\n<startedAtMs>\\n` and the generation is the hello\'s', async () => {
            const lines = fs.readFileSync(`${d.paths.dir}/daemon.pid`, 'utf8').split('\n')
            expect(lines.slice(0, 3)).toEqual([String(d.child.pid), generation, String(PTY_DAEMON_PROTOCOL)])
            expect(Math.abs(Number(lines[3]) - Date.now()), 'started just now').toBeLessThan(60_000)
            expect(lines.slice(4)).toEqual([''])
        })

        const s1 = await test.step('c. spawn with a history seed answers ok with a numeric pid', async () => {
            const p = await d.client.spawn({ id: 's1', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: { ...SHELL_ENV, LANG: 'en_US.UTF-8' }, history: 'SEEDED_LINE\r\n' })
            expect(typeof p.pid).toBe('number')
            expect(p.pid).toBeGreaterThan(0)
            h.pids.push(p.pid)
            return p
        })
        let out = ''
        s1.onData((data) => { out += data })

        await test.step('d. input reaches the shell and its output comes back (Orca\'s rawLength/seq: n/a)', async () => {
            s1.write("printf '\\033]7;file://localhost/tmp/rust-pty\\007\\033[32m%s%s 🐳\\033[0m\\n' ORCA_RUST _OK\n")
            await expect.poll(() => out.includes('ORCA_RUST_OK') && out.includes('🐳'), { timeout: 5_000 }).toBe(true)
        })

        await test.step('e. a second client\'s attach snapshot holds the seed and the output (Orca\'s OSC 7 cwd: n/a)', async () => {
            const other = h.client(d.paths)
            const taken = await other.attach('s1')
            expect(taken).not.toBeNull()
            expect(taken!.attach.snapshot).toContain('SEEDED_LINE')
            expect(taken!.attach.snapshot).toContain('ORCA_RUST_OK')
            taken!.pty.confirmAttached()
            other.disconnect()
        })

        await test.step('f. resize to 100×30 shows in list; one terminal', async () => {
            s1.resize(100, 30)
            await expect.poll(async () => (await d.client.list())?.map((t) => [t.id, t.cols, t.rows]), { timeout: 5_000 }).toEqual([['s1', 100, 30]])
        })

        // Since the fourth review (12-07) as Orca: a program whose exit a client heard is pruned. One that ends with no
        // client attached stays as a bounded tombstone (T398 1b).
        await test.step('h. a program that ends is pruned from the list once the client heard its exit', async () => {
            const ephemeral = await d.client.spawn({ id: 'ephemeral', file: '/bin/sh', args: ['-c', 'echo BYE && exit 0'], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
            const exits: Array<{ exitCode: number }> = []
            ephemeral.onExit((e) => exits.push(e))
            await expect.poll(() => exits, { timeout: 5_000 }).toEqual([{ exitCode: 0 }])
            await expect.poll(async () => (await d.client.list())?.map((t) => t.id), { timeout: 5_000 }).toEqual(['s1'])
        })

        await test.step('i. shutdown → the daemon exits 0', async () => {
            d.client.shutdown()
            expect(await d.exited).toEqual({ code: 0, signal: null })
            await expect.poll(() => alive(s1.pid), { timeout: 5_000 }).toBe(false)
        })
    })

    test('torture_concurrent_spawn_stalled_client_bg_jobs_and_dos_guards', async () => {
        test.setTimeout(60_000)
        const d = await h.startOwnDaemon()

        await test.step('a. 80 KiB without a newline before hello does not crash the daemon', async () => {
            const junk = await h.rawClient(d.paths, { hello: false })
            junk.send('x'.repeat(80 * 1024))
            await sleep(300)
            expect(alive(d.child.pid!)).toBe(true)
            expect(await d.client.list()).toEqual([])
            junk.socket.destroy()
        })

        await test.step('b. a client that stops reading does not keep a healthy one from hello and list within 8 s', async () => {
            const stalled = await h.rawClient(d.paths)
            stalled.send(spawnLine(1, 'flood', ['-c', 'exec yes 0123456789abcdefghijklmnopqrstuvwxyz']))
            await expect.poll(() => stalled.replies(1).length, { timeout: 5_000 }).toBe(1)
            h.pids.push(stalled.replies(1)[0].pid)
            stalled.socket.pause()
            await sleep(1_000)
            const started = Date.now()
            const healthy = await h.rawClient(d.paths)
            healthy.send('{"t":"list","rid":1}\n')
            await expect.poll(() => healthy.replies(1).length, { timeout: 8_000 }).toBe(1)
            expect(Date.now() - started).toBeLessThan(8_000)
            healthy.send('{"t":"kill","id":"flood"}\n')
            stalled.socket.destroy()
            healthy.socket.destroy()
        })

        await test.step('c. six connections spawn the same id at once: exactly one starts it', async () => {
            const racers: RawClient[] = []
            for (let i = 0; i < 6; i++) racers.push(await h.rawClient(d.paths))
            for (const r of racers) r.send(spawnLine(1, 'race', []))
            await expect.poll(() => racers.every((r) => r.replies(1).length === 1), { timeout: 10_000 }).toBe(true)
            const replies = racers.map((r) => r.replies(1)[0])
            const ok = replies.filter((r) => r.ok)
            expect(ok, 'one ok with a pid').toHaveLength(1)
            expect(typeof ok[0].pid).toBe('number')
            h.pids.push(ok[0].pid)
            expect(replies.filter((r) => !r.ok).map((r) => r.error)).toEqual(Array(5).fill('terminal race is already running'))
            for (const r of racers) r.socket.destroy()
        })

        await test.step('f. kill race, then shutdown → exit 0', async () => {
            const last = await h.rawClient(d.paths)
            last.send('{"t":"kill","id":"race"}\n{"t":"shutdown"}\n')
            expect(await d.exited).toEqual({ code: 0, signal: null })
        })
    })

    test('torture_concurrent_spawn_stalled_client_bg_jobs_and_dos_guards — d. out-of-range sizes are refused', async () => {
        // Part d of the same Rust test. Orca sends 65535×65535 (next test); these small bad values show the same gap
        // without making the daemon allocate a 51 GB buffer.
        const d = await h.startOwnDaemon()
        const raw = await h.rawClient(d.paths)
        raw.send(spawnLine(1, 'zero', ['-c', 'sleep 30'], { cols: 0, rows: 0 }))
        raw.send(spawnLine(2, 'negative', ['-c', 'sleep 30'], { cols: -1, rows: 5 }))
        await expect.poll(() => raw.replies(1).length + raw.replies(2).length, { timeout: 5_000 }).toBe(2)
        for (const rid of [1, 2]) if (raw.replies(rid)[0].pid) h.pids.push(raw.replies(rid)[0].pid)
        expect(raw.replies(1)[0]).toMatchObject({ ok: false })
        expect(raw.replies(2)[0]).toMatchObject({ ok: false })
    })

    test('torture_concurrent_spawn_stalled_client_bg_jobs_and_dos_guards — d. 65535×65535 is refused', async () => {
        const d = await h.startOwnDaemon()
        const raw = await h.rawClient(d.paths)
        raw.send(spawnLine(1, 'huge', ['-c', 'sleep 30'], { cols: 65535, rows: 65535 }))
        await expect.poll(() => raw.replies(1).length, { timeout: 5_000 }).toBe(1)
        expect(raw.replies(1)[0]).toMatchObject({ ok: false })
        expect(alive(d.child.pid!)).toBe(true)
    })

    test('live_pty_handover_across_three_daemons_preserves_pids_env_cwd_and_io', async () => {
        test.fixme(true, 'needs stage 2 of decision 0023 (handing live ptys from one daemon to the next) — not built')
        const handOver = notBuilt('live pty handover between daemons (0023 stage 2)')
        const d1 = await h.startOwnDaemon()
        const pids: number[] = []
        for (let i = 0; i < 10; i++) {
            const p = await d1.client.spawn({ id: `ho-${i}`, file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
            pids.push(p.pid)
            h.pids.push(p.pid)
            p.write(`export HANDOVER_TOKEN=SECRET_${i}; printf '\\033]7;file://localhost/tmp/ho-${i}\\007BEFORE_${i}\\n'\n`)
        }
        for (let i = 0; i < 10; i++) {
            const probe = h.client(d1.paths)
            await expect.poll(async () => (await probe.attach(`ho-${i}`))?.attach.snapshot.includes(`BEFORE_${i}`), { timeout: 5_000 }).toBe(true)
            probe.disconnect()
        }
        const d2 = await handOver(d1)
        expect(await d1.exited).toEqual({ code: 0, signal: null })
        const d3 = await handOver(d2)
        expect(await d2.exited).toEqual({ code: 0, signal: null })
        expect((await d3.client.list())?.length).toBe(10)
        for (let i = 0; i < 10; i++) {
            const taken = await d3.client.attach(`ho-${i}`)
            expect(taken!.attach.pid).toBe(pids[i])
            expect(taken!.attach.snapshot).toContain(`BEFORE_${i}`)
            taken!.pty.confirmAttached()
            taken!.pty.resize(100, 30)
            let out = ''
            taken!.pty.onData((data: string) => { out += data })
            taken!.pty.write('echo AFTER_${HANDOVER_TOKEN}_PID=$$\n')
            await expect.poll(() => out.includes(`AFTER_SECRET_${i}_PID=${pids[i]}`), { timeout: 5_000 }).toBe(true)
        }
        d3.client.shutdown()
        expect(await d3.exited).toEqual({ code: 0, signal: null })
    })
})
