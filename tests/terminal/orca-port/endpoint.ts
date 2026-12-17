// Orca tests ported for group `endpoint` — where the daemon's socket lives when the data folder's path is too long.
// Source: github.com/stablyai/orca @04039cd (MIT, Copyright (c) 2026 Lovecast Inc.) —
//   src/main/daemon/endpoint/publication/testing/daemon-socket-endpoint-path.test.ts (2)
// Ours: PtyDaemonClient `ptyDaemonPaths` moves a socket path over 103 bytes to
// `${os.tmpdir()}/climanager-pty-<sha256(dir)[0..12]>/v<protocol>.sock`, the folder made 0700 by `startDaemon`.
import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'
import { createHash } from 'crypto'
import { PtyDaemonClient, ptyDaemonPaths } from '../../../src/main/ptyDaemon/PtyDaemonClient'
import { PTY_DAEMON_PROTOCOL, socketFileName } from '../../../src/main/ptyDaemon/protocol'
import { useHarness, electronBinary, daemonEntry } from './harness'

test.describe('orca endpoint/publication/testing/daemon-socket-endpoint-path.test.ts', () => {
    const h = useHarness()

    /** Orca: `mkdtemp(tmpdir, 'orca-long-')` + `'x'.repeat(130)`. */
    function longDataRoot(): string {
        return path.join(h.userData('long-'), 'x'.repeat(130))
    }

    test('creates a private dir the over-long data root can bind its socket in', async () => {
        const paths = ptyDaemonPaths(longDataRoot())
        const relocated = path.dirname(paths.socket)
        h.dirs.push(relocated)
        const hash = createHash('sha256').update(paths.dir).digest('hex').slice(0, 12)
        expect(paths.socket.startsWith(paths.dir), 'not inside the over-long data root').toBe(false)
        const temporary = path.join(os.tmpdir(), `climanager-pty-${hash}`, socketFileName())
        if (Buffer.byteLength(temporary) <= 103) expect(paths.socket).toBe(temporary)
        else {
            expect(path.dirname(relocated)).toBe('/tmp')
            expect(path.basename(relocated)).toMatch(new RegExp(`^climanager-pty-${process.getuid!()}-[0-9a-f]{12}$`))
            expect(path.basename(paths.socket)).toBe(socketFileName())
        }
        expect(Buffer.byteLength(paths.socket)).toBeLessThanOrEqual(103)
        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry: daemonEntry })
        await client.ensure()
        h.pids.push(client.daemon!.pid)
        expect(fs.statSync(relocated).mode & 0o777, 'the relocated folder is private').toBe(0o700)
        // Orca binds a server there; ours: the daemon did, and the client reached it.
        expect(fs.statSync(paths.socket).isSocket()).toBe(true)
        expect(client.connected).toBe(true)
        client.shutdown()
    })

    test('never connects to a listener planted in a shared relocated dir', async () => {
        const paths = ptyDaemonPaths(longDataRoot())
        const relocated = path.dirname(paths.socket)
        h.dirs.push(relocated)
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        fs.writeFileSync(paths.token, 'a'.repeat(64) + '\n', { mode: 0o600 })
        fs.mkdirSync(relocated, { recursive: true })
        fs.chmodSync(relocated, 0o777)
        let accepted = 0
        let received = ''
        const planted = net.createServer((socket) => {
            accepted++
            socket.setEncoding('utf8')
            socket.on('error', () => undefined)
            socket.on('data', (chunk: string) => {
                received += chunk
                socket.write(JSON.stringify({ t: 'hello', ok: true, protocol: PTY_DAEMON_PROTOCOL, pid: 999_997, generation: 'planted' }) + '\n')
            })
        })
        h.servers.push(planted)
        await new Promise<void>((resolve) => planted.listen(paths.socket, () => resolve()))
        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry: daemonEntry })
        const outcome = await client.ensure().then(() => 'connected', (e: unknown) => String(e))
        client.disconnect()
        expect(outcome, 'refused before connecting').toMatch(/not a private directory/)
        expect(accepted, 'the planted listener accepted nothing').toBe(0)
        expect(received, 'and received nothing (no token)').toBe('')
    })
})
