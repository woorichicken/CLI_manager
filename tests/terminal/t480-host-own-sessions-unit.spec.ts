import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Duplex } from 'stream'
import { PtyDaemonClient, ptyDaemonPaths, type DaemonPty } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { commandTransport } from '../../src/main/ptyDaemon/remoteTransport'
import { APP_ROOT } from './helpers'

/**
 * T480 — another Mac sees this Mac's own sessions (decision 0024, slice 3b, the person 2026-12-15). Electron-less, as
 * T420: the built daemon started by a «host app» client, and a «remote» client whose pipe is `sh -c "<bridge>"`.
 * The other Mac lists, reads and types into the host's own ptys; it cannot end, resize or clear them, nor take their ids.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const daemonEntry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

function collect(p: DaemonPty): () => string {
    let out = ''
    p.onData((d) => {
        out += d
    })
    return () => out
}

async function until(read: () => string, text: string, ms = 8_000): Promise<void> {
    await expect.poll(read, { timeout: ms }).toContain(text)
}

test.describe('T480 another Mac reads and types into the host\'s own sessions', () => {
    const dirs: string[] = []
    const daemons: number[] = []
    const clients: PtyDaemonClient[] = []

    test.afterEach(async () => {
        for (const c of clients.splice(0)) c.disconnect()
        for (const pid of daemons.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    function tempDir(name: string): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t480-${name}-`))
        dirs.push(dir)
        return dir
    }

    async function hostApp(userData: string): Promise<PtyDaemonClient> {
        const saved = process.env.CLIMANGER_TEST_USERDATA
        process.env.CLIMANGER_TEST_USERDATA = 'pty-daemon-test'
        const client = new PtyDaemonClient(ptyDaemonPaths(userData), { execPath: electronBinary, entry: daemonEntry })
        try {
            await client.ensure()
        } finally {
            if (saved === undefined) delete process.env.CLIMANGER_TEST_USERDATA
            else process.env.CLIMANGER_TEST_USERDATA = saved
        }
        clients.push(client)
        if (client.daemon) daemons.push(client.daemon.pid)
        return client
    }

    function remoteMac(userData: string, pipes: Duplex[] = []): PtyDaemonClient {
        const inner = commandTransport(
            'sh',
            ['-c', `ELECTRON_RUN_AS_NODE=1 exec "$0" "$1" --user-data "$2"`, electronBinary, bridgeEntry, userData],
            'fake-host',
            { ...process.env, HOME: tempDir('home'), SHELL: '/bin/sh' }
        )
        const transport = {
            describe: inner.describe,
            open() {
                const pipe = inner.open()
                pipes.push(pipe)
                return pipe
            }
        }
        const client = new PtyDaemonClient(ptyDaemonPaths(tempDir('unused')), { execPath: '/nonexistent', entry: '/nonexistent' }, { transport })
        clients.push(client)
        return client
    }

    const ownShell = (host: PtyDaemonClient, id: string, name = '맥미니 일'): Promise<DaemonPty> =>
        host.spawn({ id, file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin', PS1: '$ ' }, meta: { name, openedBy: { id: 'lead-mini', name: '맥미니 팀장' } } })

    const sizeOf = async (host: PtyDaemonClient, id: string): Promise<string> => {
        const t = (await host.list())?.find((x) => x.id === id)
        return `${t?.cols}x${t?.rows}`
    }

    test('the other Mac lists the host\'s own ptys, marked as the host\'s, next to its own', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        await ownShell(host, 'own-1')
        const remote = remoteMac(userData)
        await remote.spawn({ id: 'remote-1', file: '', args: [], cwd: '~', cols: 90, rows: 24, env: {}, meta: { name: 'from mac', from: 'MacBook' } })
        expect(remote.features).toContain('host-sessions')
        const listed = await remote.list()
        const own = listed?.find((t) => t.id === 'own-1')
        expect(own, JSON.stringify(listed)).toBeTruthy()
        expect(own?.hostOwn).toBe(true)
        expect(own?.meta).toEqual({ name: '맥미니 일', openedBy: { id: 'lead-mini', name: '맥미니 팀장' } })
        expect(listed?.find((t) => t.id === 'remote-1')?.hostOwn).toBeUndefined()
        // the host app's own list is as before: no mark
        expect((await host.list())?.find((t) => t.id === 'own-1')?.hostOwn).toBeUndefined()
    })

    test('the other Mac attaches, reads what the host typed, and its input reaches the host\'s shell', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const own = await ownShell(host, 'own-2')
        const hostOut = collect(own)
        own.write('echo HOST-TYPED-$((40+2))\n')
        await until(hostOut, 'HOST-TYPED-42')
        const remote = remoteMac(userData)
        const taken = await remote.attach('own-2')
        expect(taken, 'attach to the host\'s own pty').not.toBeNull()
        expect(taken!.attach.snapshot).toContain('HOST-TYPED-42')
        const remoteOut = collect(taken!.pty)
        taken!.pty.confirmAttached()
        taken!.pty.write('echo FROM-MAC-$((6*7))\n')
        await until(hostOut, 'FROM-MAC-42')
        await until(remoteOut, 'FROM-MAC-42')
        own.write('echo HOST-AGAIN\n')
        await until(remoteOut, 'HOST-AGAIN')
        // letting go: the host's shell runs on, the other Mac gets nothing more
        remote.detach(taken!.pty)
        await sleep(300)
        own.write('echo AFTER-DETACH\n')
        await until(hostOut, 'AFTER-DETACH')
        expect(remoteOut()).not.toContain('AFTER-DETACH')
        expect(alive(own.pid)).toBe(true)
    })

    test('kill, resize, clear and shutdown from the other Mac are refused: the shell lives and keeps its size', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const own = await ownShell(host, 'own-3')
        let ownExited = false
        own.onExit(() => {
            ownExited = true
        })
        const remote = remoteMac(userData)
        const taken = await remote.attach('own-3')
        expect(taken).not.toBeNull()
        const remoteOut = collect(taken!.pty)
        let remoteExited = false
        taken!.pty.onExit(() => {
            remoteExited = true
        })
        taken!.pty.confirmAttached()
        taken!.pty.resize(132, 40)
        taken!.pty.clearHistory()
        remote.send({ t: 'kill', id: 'own-3' })
        await remote.shutdown()
        await sleep(800)
        expect(ownExited).toBe(false)
        expect(remoteExited, 'a refused resize or clear must not read as the pty ending').toBe(false)
        expect(alive(own.pid)).toBe(true)
        expect(alive(host.daemon!.pid)).toBe(true)
        expect(await sizeOf(host, 'own-3')).toBe('80x24')
        // the other Mac is still attached and typing
        taken!.pty.write('echo STILL-$((1+2))\n')
        await until(remoteOut, 'STILL-3')
        const log = fs.readFileSync(ptyDaemonPaths(userData).log, 'utf8')
        expect(log).toContain("another Mac's kill on own-3 refused: a session of this Mac")
        expect(log).toContain("another Mac's resize on own-3 refused: a session of this Mac")
        expect(log).toContain("another Mac's clear on own-3 refused: a session of this Mac")
        expect(log).toContain('another Mac asked to shut the daemon down: refused')
    })

    test('the other Mac cannot take a host session\'s id, running or ended', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const own = await ownShell(host, 'own-4')
        const remote = remoteMac(userData)
        await expect(remote.spawn({ id: 'own-4', file: '', args: [], cwd: '~', cols: 80, rows: 24, env: {} })).rejects.toThrow()
        expect(alive(own.pid)).toBe(true)
        // ended while no host app listened: the tombstone (its last screen) stays the host's
        const ended = await ownShell(host, 'own-5')
        ended.write('sleep 1; echo LAST-SCREEN; exit 3\n')
        await sleep(200)
        host.disconnect()
        await sleep(2_000)
        await expect(remote.spawn({ id: 'own-5', file: '', args: [], cwd: '~', cols: 80, rows: 24, env: {} })).rejects.toThrow()
        // an ended host pty is not handed to the other Mac either: hearing its exit would drop what the host keeps
        expect(await remote.attach('own-5')).toBeNull()
        await host.ensure()
        const kept = (await host.list())?.find((t) => t.id === 'own-5')
        expect(kept?.exited).toBeTruthy()
        expect(kept?.meta?.from).toBeUndefined()
    })

    test('a host pty that ends while only the other Mac watches stays the host\'s tombstone', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const own = await ownShell(host, 'own-6')
        // the host app goes (an update keeps its daemon ptys): the other Mac is the only one attached
        host.disconnect()
        await sleep(400)
        const remote = remoteMac(userData)
        const taken = await remote.attach('own-6')
        expect(taken).not.toBeNull()
        let heard = false
        taken!.pty.onExit(() => {
            heard = true
        })
        taken!.pty.confirmAttached()
        taken!.pty.write('echo BYE; exit 5\n')
        await expect.poll(() => heard, { timeout: 8_000 }).toBe(true)
        await sleep(400)
        expect(alive(own.pid)).toBe(false)
        await host.ensure()
        const kept = (await host.list())?.find((t) => t.id === 'own-6')
        expect(kept?.exited?.exitCode).toBe(5)
    })

    test('let go while the pipe is down: the pipe coming back does not attach it again', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const own = await ownShell(host, 'own-7')
        const pipes: Duplex[] = []
        const remote = remoteMac(userData, pipes)
        const taken = await remote.attach('own-7')
        expect(taken).not.toBeNull()
        const remoteOut = collect(taken!.pty)
        taken!.pty.confirmAttached()
        pipes[0].destroy()
        // the client is trying the pipe again (a new bridge is starting): let go now, before it is back
        await expect.poll(() => pipes.length, { timeout: 10_000, intervals: [20] }).toBeGreaterThan(1)
        expect(remote.connected).toBe(false)
        remote.detach(taken!.pty)
        await expect.poll(() => remote.connected, { timeout: 10_000 }).toBe(true)
        await sleep(800)
        own.write('echo AFTER-LET-GO\n')
        await sleep(800)
        expect(remoteOut()).not.toContain('AFTER-LET-GO')
    })
})
