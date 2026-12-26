import { test, expect } from '@playwright/test'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { PTY_DAEMON_PROTOCOL, PTY_DAEMON_REMOTE_FEATURES } from '../../src/main/ptyDaemon/protocol'
import { APP_ROOT } from './helpers'

/**
 * T1470 — the bridge another Mac reads this Mac's terminals through (decision 0024) hands on the daemon's last words.
 *
 * The built bridge runs here against a stand-in daemon on the same socket path, with a reader that has fallen behind
 * when the daemon closes: what was said last still arrives, and a reader that is gone does not keep the bridge.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')

const MB = 1024 * 1024
const LAST_OUTPUT_BYTES = 4 * MB
const SETTLED_MS = 1_000

interface StandIn {
    userData: string
    client: Promise<net.Socket>
    close(): void
}

const line = (message: object): string => JSON.stringify(message) + '\n'

async function standInDaemon(): Promise<StandIn> {
    const userData = fs.mkdtempSync(path.join('/tmp', 't1470-'))
    const paths = ptyDaemonPaths(userData)
    fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
    fs.mkdirSync(path.dirname(paths.socket), { recursive: true, mode: 0o700 })
    fs.writeFileSync(paths.token, 'stand-in\n', { mode: 0o600 })
    let greeted: (socket: net.Socket) => void
    const client = new Promise<net.Socket>((resolve) => { greeted = resolve })
    const server = net.createServer((socket) => {
        socket.on('error', () => undefined)
        socket.once('data', () => {
            socket.write(line({ t: 'hello', ok: true, protocol: PTY_DAEMON_PROTOCOL, pid: process.pid, generation: 'stand-in', features: [...PTY_DAEMON_REMOTE_FEATURES] }))
            greeted(socket)
        })
    })
    await new Promise<void>((resolve) => server.listen(paths.socket, resolve))
    return {
        userData,
        client,
        close: () => {
            server.close()
            fs.rmSync(userData, { recursive: true, force: true })
        }
    }
}

function startBridge(userData: string): ChildProcessWithoutNullStreams {
    const bridge = spawn(electronBinary, [bridgeEntry, '--user-data', userData], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HOME: os.tmpdir() }
    })
    bridge.stdin.on('error', () => undefined)
    bridge.stdin.write(line({ t: 'hello', token: '', protocol: PTY_DAEMON_PROTOCOL }))
    return bridge
}

async function helloThenStopReading(bridge: ChildProcessWithoutNullStreams): Promise<void> {
    await new Promise<void>((resolve) => bridge.stdout.once('data', () => resolve()))
    bridge.stdout.pause()
}

test.describe('T1470 the bridge ends after the last output', () => {
    let daemon: StandIn
    let bridge: ChildProcessWithoutNullStreams

    test.beforeEach(async () => {
        daemon = await standInDaemon()
        bridge = startBridge(daemon.userData)
    })

    test.afterEach(() => {
        if (bridge.exitCode === null) bridge.kill('SIGKILL')
        daemon.close()
    })

    test('what the daemon said last before it closed still arrives', async () => {
        const socket = await daemon.client
        await helloThenStopReading(bridge)
        const closed = new Promise<void>((resolve) => bridge.once('close', () => resolve()))
        const exit = line({ t: 'exit', id: 'noisy', gen: 'g', exitCode: 7 })
        socket.end(line({ t: 'output', id: 'noisy', gen: 'g', data: 'x'.repeat(LAST_OUTPUT_BYTES) }) + exit)
        await new Promise((resolve) => setTimeout(resolve, SETTLED_MS))

        let tail = ''
        bridge.stdout.setEncoding('utf8')
        bridge.stdout.on('data', (chunk: string) => { tail = (tail + chunk).slice(-exit.length) })
        bridge.stdout.resume()
        await closed
        expect(tail).toBe(exit)
    })

    test('a reader that left does not keep it once the daemon closed', async () => {
        const socket = await daemon.client
        await helloThenStopReading(bridge)
        socket.end(line({ t: 'output', id: 'noisy', gen: 'g', data: 'x'.repeat(LAST_OUTPUT_BYTES) }))
        await new Promise((resolve) => setTimeout(resolve, SETTLED_MS))

        const ended = new Promise<void>((resolve) => bridge.once('exit', () => resolve()))
        if (bridge.exitCode !== null) return
        bridge.stdout.destroy()
        await ended
    })
})
