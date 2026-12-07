// Orca tests ported for group `framing` — JSON lines on the daemon socket (protocol.ts `takeLines`, ptyDaemonEntry
// `serve`, PtyDaemonClient `greet`/`dispatch`).
// Source: github.com/stablyai/orca @04039cd (MIT, Copyright (c) 2026 Lovecast Inc.) —
//   src/main/daemon/transport/framing/testing/ndjson.test.ts                       (4 of 9 apply)
//   src/main/daemon/transport/framing/testing/daemon-stream-binary-unicode.test.ts (4 of 5 apply)
//   src/main/daemon/transport/framing/testing/daemon-stream-binary-negotiation.test.ts (1)
//   src/main/daemon/server/testing/daemon-client-frame-validation.test.ts          (2 it.each, 10 rows)
// Inputs and expected values are Orca's. Orca's messages have `type`/`id`, ours `t`/`rid`; Orca's NDJSON cap is
// injectable (24 bytes in its tests), ours is the fixed PTY_DAEMON_MAX_LINE_BYTES (64 MiB) — rows that need the small
// cap use ours. Orca has a separate binary-v1 stream; ours is JSON lines only, so its binary rows are n/a
// (catalogue) and only the «survives the frame» halves are kept.
import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'
import { ptyDaemonPaths, PtyDaemonClient } from '../../../src/main/ptyDaemon/PtyDaemonClient'
import { PTY_DAEMON_MAX_LINE_BYTES, PTY_DAEMON_PROTOCOL, takeLines } from '../../../src/main/ptyDaemon/protocol'
import { useHarness, SHELL_ENV, alive, sleep, daemonLog, electronBinary, daemonEntry, spawnLine } from './harness'

/**
 * Cross review S2 made this deliberate: a line that is not a JSON object with a string `t`, or one past the cap, closes
 * that connection (ptyDaemonEntry serve(); protocol.ts «a line this long is a broken peer, not a message»). Orca drops
 * the line, reports an error and keeps reading.
 */
const CLOSES_ON_A_BAD_LINE =
    'deliberate (cross review S2): a line that is not a message, or one past PTY_DAEMON_MAX_LINE_BYTES, closes that connection only — ptyDaemonEntry serve(), protocol.ts «a line this long is a broken peer». Orca drops the line and keeps the connection'

test.describe('orca transport/framing/testing/ndjson.test.ts', () => {
    const h = useHarness()

    test('measures multibyte payloads in UTF-8 bytes, not characters', async () => {
        test.setTimeout(90_000)
        // Orca: '{"data":"🐙"}\n' is 15 bytes — cap 15 passes, cap 14 throws. Ours, at our fixed cap: a pending line of
        // cap+1 UTF-8 bytes made of 3-byte characters is refused although its string length is a third of the cap.
        const { client, paths } = await h.startClient()
        const raw = await h.rawClient(paths)
        const chars = Math.floor(PTY_DAEMON_MAX_LINE_BYTES / 3) + 1
        expect(chars, 'under the cap counted in UTF-16 units').toBeLessThan(PTY_DAEMON_MAX_LINE_BYTES)
        expect(Buffer.byteLength('한'.repeat(chars)), 'over the cap counted in bytes').toBeGreaterThan(PTY_DAEMON_MAX_LINE_BYTES)
        const block = '한'.repeat(1 << 20)
        let sent = 0
        while (sent < chars && !raw.closed()) {
            const n = Math.min(block.length, chars - sent)
            raw.send(n === block.length ? block : block.slice(0, n))
            sent += n
            await sleep(0)
        }
        await expect.poll(() => raw.closed(), { timeout: 60_000 }).toBe(true)
        expect(await client.list(), 'the daemon keeps serving the others').toEqual([])
        // Not ported: Orca's «a line of exactly the cap passes» half — at our 64 MiB cap that is another 64 MiB through
        // the socket; the check is `bufferBytes > PTY_DAEMON_MAX_LINE_BYTES` (strictly greater).
        client.shutdown()
    })

    test('recovers after malformed JSON and parses next line', async () => {
        test.fixme(true, CLOSES_ON_A_BAD_LINE)
        const { client, paths } = await h.startClient()
        const raw = await h.rawClient(paths)
        raw.send('bad\n{"t":"list","rid":1}\n')
        await expect.poll(() => raw.replies(1).length, { timeout: 5_000 }).toBe(1)
        expect(raw.closed()).toBe(false)
        expect(daemonLog(paths)).not.toContain('uncaught')
        client.shutdown()
    })

    test('drops oversized complete lines and parses following messages', async () => {
        test.fixme(true, CLOSES_ON_A_BAD_LINE)
        test.setTimeout(90_000)
        // Orca: cap 24, `'x'.repeat(25)\n{"good":true}\n` → one error «exceeds max 24 bytes», the good line parsed.
        const { client, paths } = await h.startClient()
        const raw = await h.rawClient(paths)
        raw.send('x'.repeat(PTY_DAEMON_MAX_LINE_BYTES + 1) + '\n{"t":"list","rid":1}\n')
        await expect.poll(() => raw.replies(1).length, { timeout: 60_000 }).toBe(1)
        expect(raw.closed()).toBe(false)
        expect(daemonLog(paths)).toMatch(/over-long/)
        client.shutdown()
    })

    test('discards oversized partial lines until the next delimiter', async () => {
        test.fixme(true, CLOSES_ON_A_BAD_LINE)
        test.setTimeout(90_000)
        // Orca: cap 24, feeds '{"too":' then '"' + 'x'.repeat(24) + '"}' then '\n{"fresh":true}\n' → one error, fresh parsed.
        const { client, paths } = await h.startClient()
        const raw = await h.rawClient(paths)
        raw.send('{"too":')
        await sleep(20)
        raw.send(`"${'x'.repeat(PTY_DAEMON_MAX_LINE_BYTES)}"}`)
        await sleep(20)
        raw.send('\n{"t":"list","rid":2}\n')
        await expect.poll(() => raw.replies(2).length, { timeout: 60_000 }).toBe(1)
        expect(raw.closed()).toBe(false)
        client.shutdown()
    })
})

test.describe('orca transport/framing/testing/daemon-stream-binary-unicode.test.ts', () => {
    const h = useHarness()

    // it.each — 3 rows. These can only originate client → daemon (`input`): at the pty, Node encodes a lone surrogate as
    // U+FFFD, which is the tty's doing, not the protocol's.
    for (const data of ['\ud83d', '\ude00', '😀�']) {
        test(`preserves exact code units for ${JSON.stringify(data)}`, () => {
            const lines: string[] = []
            const rest = takeLines(JSON.stringify({ t: 'output', id: 'session', data }) + '\n', (line) => lines.push(line))
            expect(rest).toBe('')
            expect(lines).toHaveLength(1)
            const parsed = JSON.parse(lines[0]) as { data: string }
            expect(parsed.data).toBe(data)
            expect(parsed.data.length).toBe(data.length)
        })
    }

    test('keeps JSON fallback frames inside the byte cap and preserves sequence positions', () => {
        // Orca also asserts ≤ 1024 bytes per frame and `seq`/`rawLength` — n/a: our protocol has neither a per-frame
        // cap below PTY_DAEMON_MAX_LINE_BYTES nor sequence numbers. The round trip is what applies.
        const data = '\ud83d\x1b[32m"quoted"\n'.repeat(1000)
        expect(data.length).toBe(15_000)
        const line = JSON.stringify({ t: 'output', id: 'session', data }) + '\n'
        expect(Buffer.byteLength(line)).toBeLessThan(PTY_DAEMON_MAX_LINE_BYTES)
        const lines: string[] = []
        expect(takeLines(line, (l) => lines.push(l))).toBe('')
        expect(lines).toHaveLength(1)
        expect((JSON.parse(lines[0]) as { data: string }).data).toBe(data)
    })

    test('preserves Unicode split by the real shell recovery barrier', async () => {
        // Orca's barrier is n/a (we inject none); what applies: pty reads split UTF-8 the same way, and the daemon's
        // `output` (after the screen-wipe guard) must carry the string unchanged.
        const data = `\x1b[?1049hTUI\x1b]133;D;😀${'x'.repeat(4094)}\x07prompt`
        const { client } = await h.startClient()
        const p = await client.spawn({
            id: 'barrier', file: '/bin/sh', args: ['-c', 'printf "%s" "$S"; sleep 30'], cwd: os.tmpdir(), cols: 80, rows: 24,
            env: { ...SHELL_ENV, S: data }
        })
        h.pids.push(p.pid)
        let out = ''
        p.onData((d) => { out += d })
        await expect.poll(() => out.endsWith('prompt'), { timeout: 10_000 }).toBe(true)
        expect(out).toBe(data)
        expect(out).not.toContain('�')
        client.shutdown()
    })

    test('carries an agent line as raw bytes and restores it exactly, split across socket chunks', async () => {
        // Orca's raw-byte frame is n/a; the analogue is a client → daemon JSON line split mid-character across reads.
        const text = `{"method":"item/delta","params":{"text":"é漢\\"quote\\" 😀 ${'x'.repeat(70_000)}"}}`
        const { client, paths } = await h.startClient()
        const raw = await h.rawClient(paths)
        const frame = Buffer.from(spawnLine(1, 'big', ['-c', 'printf %s "$BIG" | wc -c; sleep 30'], { env: { ...SHELL_ENV, BIG: text } }))
        for (let at = 0; at < frame.length; at += 4093) {
            raw.send(frame.subarray(at, at + 4093))
            await sleep(2)
        }
        await expect.poll(() => raw.replies(1).length, { timeout: 10_000 }).toBe(1)
        const reply = raw.replies(1)[0]
        expect(reply).toMatchObject({ ok: true })
        h.pids.push(reply.pid)
        const printed = (): number | null => {
            const out = raw.lines.filter((l) => l.t === 'output' && l.id === 'big').map((l) => l.data).join('')
            const m = /(\d+)/.exec(out)
            return m ? Number(m[1]) : null
        }
        await expect.poll(printed, { timeout: 10_000 }).toBe(Buffer.byteLength(text))
        client.shutdown()
    })
})

test.describe('orca transport/framing/testing/daemon-stream-binary-negotiation.test.ts', () => {
    const h = useHarness()
    const TERMINAL_TEXT = '\x1b[1;32m✔\x1b[0m done ┌──┐ \u{1F680} "q" \\\r\n'

    // it.each — 1 row (Orca: v39). The binary negotiation is n/a; «a message that arrives in the same read as the
    // handshake must not be lost» applies to our client.
    test('falls back to NDJSON against a v39 daemon and keeps an event that shares the hello read', async () => {
        const paths = ptyDaemonPaths(h.userData('fake-'))
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        fs.mkdirSync(path.dirname(paths.socket), { recursive: true, mode: 0o700 })
        fs.writeFileSync(paths.token, 'f'.repeat(64) + '\n', { mode: 0o600 })
        const server = net.createServer((socket) => {
            socket.setEncoding('utf8')
            socket.on('error', () => undefined)
            let buffer = ''
            socket.on('data', (chunk: string) => {
                buffer = takeLines(buffer + chunk, (line) => {
                    const m = JSON.parse(line)
                    if (m.t === 'hello') {
                        // The hello and the next event in one write (one read on the client).
                        socket.write(
                            JSON.stringify({ t: 'hello', ok: true, protocol: PTY_DAEMON_PROTOCOL, pid: 999_999, generation: 'fake' }) + '\n' +
                            JSON.stringify({ t: 'output', id: 'x', data: TERMINAL_TEXT }) + '\n'
                        )
                    } else if (m.t === 'attach') {
                        socket.write(
                            JSON.stringify({ t: 'reply', rid: m.rid, ok: true, attach: { pid: 999_998, snapshot: '', cols: 80, rows: 24, exited: null } }) + '\n' +
                            JSON.stringify({ t: 'output', id: 's1', data: TERMINAL_TEXT }) + '\n'
                        )
                    }
                })
            })
        })
        h.servers.push(server)
        await new Promise<void>((resolve) => server.listen(paths.socket, () => resolve()))

        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry: daemonEntry })
        await client.ensure()
        expect(client.connected).toBe(true)
        const taken = await client.attach('s1')
        expect(taken).not.toBeNull()
        let seen = ''
        taken!.pty.onData((d) => { seen += d })
        expect(seen, 'the output that came in the reply\'s read is kept').toBe(TERMINAL_TEXT)
        client.disconnect()
    })
})

test.describe('orca server/testing/daemon-client-frame-validation.test.ts', () => {
    const h = useHarness()

    async function withSurvivor(): Promise<{ client: PtyDaemonClient; paths: ReturnType<typeof ptyDaemonPaths>; survivorPid: number }> {
        const { client, paths } = await h.startClient()
        const survivor = await client.spawn({ id: 'survivor', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: SHELL_ENV })
        h.pids.push(survivor.pid)
        return { client, paths, survivorPid: survivor.pid }
    }

    async function expectDaemonStillServing(client: PtyDaemonClient, survivorPid: number): Promise<void> {
        const listed = await client.list()
        expect(listed).toContainEqual(expect.objectContaining({ id: 'survivor', exited: null }))
        expect(alive(survivorPid)).toBe(true)
    }

    // it.each — 6 rows. Orca's last row `{"type":"hello","version":"x"}` is ours `{"t":"hello","protocol":"x"}`.
    // Orca expects a reply containing «Expected hello» before the close. Ours (S2, deliberate): a line that is not a
    // message closes without a reply; a hello that does not pass gets `{t:'hello',ok:false}`. The close and the
    // survivor are Orca's assertions unchanged.
    for (const frame of ['null', '42', '"hello"', '[]', '{}', '{"t":"hello","protocol":"x"}']) {
        test(`refuses the pre-auth frame ${frame} on that connection only`, async () => {
            const { client, paths, survivorPid } = await withSurvivor()
            const raw = await h.rawClient(paths, { hello: false })
            raw.send(`${frame}\n`)
            await expect.poll(() => raw.closed(), { timeout: 5_000, message: 'the daemon closes the connection' }).toBe(true)
            if (frame.startsWith('{"t":"hello"')) {
                expect(raw.lines).toEqual([expect.objectContaining({ t: 'hello', ok: false, error: 'protocol' })])
            } else {
                expect(raw.text(), 'a line that is not a message gets no answer').toBe('')
            }
            await expectDaemonStillServing(client, survivorPid)
            client.shutdown()
        })
    }

    // it.each — 4 rows; ours spelled with `t`/`rid`. Orca drops the connection; ours must at least answer rid 1 once,
    // then either close or answer rid 2 once — never wedge (catalogue G1).
    for (const frame of ['null', '{}', '{"t":"ping"}', '{"t":"ping","rid":123}']) {
        test(`drops the authenticated connection that sends ${frame}`, async () => {
            const { client, paths, survivorPid } = await withSurvivor()
            const token = fs.readFileSync(paths.token, 'utf8').trim()
            const raw = await h.rawClient(paths, { hello: false })
            raw.send(`${JSON.stringify({ t: 'hello', token, protocol: PTY_DAEMON_PROTOCOL })}\n{"t":"list","rid":1}\n${frame}\n`)
            await expect.poll(() => raw.replies(1).length, { timeout: 5_000 }).toBe(1)
            expect(raw.lines[0]).toMatchObject({ t: 'hello', ok: true })
            await sleep(300)
            if (!raw.closed()) raw.send('{"t":"list","rid":2}\n')
            await expect.poll(() => raw.closed() || raw.replies(2).length === 1, { timeout: 5_000, message: 'closed, or still answering' }).toBe(true)
            await sleep(300)
            expect(raw.replies(1), 'rid 1 answered once').toHaveLength(1)
            expect(raw.replies(2).length, 'rid 2 at most once').toBeLessThanOrEqual(1)
            await expectDaemonStillServing(client, survivorPid)
            client.shutdown()
        })
    }
})
