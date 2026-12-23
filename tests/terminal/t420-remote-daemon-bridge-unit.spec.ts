import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Duplex } from 'stream'
import { PtyDaemonClient, ptyDaemonPaths, type DaemonPty, type PtyDaemonTransport } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { cleanSessionMeta } from '../../src/main/ptyDaemon/protocol'
import { bridgeUserData, hostSpawn } from '../../src/main/ptyDaemon/ptyDaemonBridge'
import { bridgeRemoteCommand, commandTransport, remoteDaemonRefusalLine } from '../../src/main/ptyDaemon/remoteTransport'
import { APP_ROOT } from './helpers'

/**
 * T420 — another Mac reaches this Mac's terminal daemon through a byte pipe (decision 0024, slice 1). Electron-less:
 * the built daemon (out/main/ptyDaemon.js) started by a «host app» client, and a «remote» client whose pipe is
 * `sh -c "<bridge>"` — what `ssh <host> <bridge>` gives — running the built bridge (out/main/ptyDaemonBridge.js).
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

test.describe('T420 a remote Mac drives this Mac\'s daemon through the bridge', () => {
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
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t420-${name}-`))
        dirs.push(dir)
        return dir
    }

    /** The host app's own client: it starts the daemon (the bridge never does). */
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

    /** The other Mac's client. `pipes` gets every pipe it opens, so a test can cut one. */
    function remoteMac(userData: string, home: string, pipes: Duplex[] = []): PtyDaemonClient {
        const inner = commandTransport(
            'sh',
            ['-c', `ELECTRON_RUN_AS_NODE=1 exec "$0" "$1" --user-data "$2"`, electronBinary, bridgeEntry, userData],
            'fake-host',
            { ...process.env, HOME: home, SHELL: '/bin/sh', SECRET_ON_HOST_SIDE: 'host-only' }
        )
        const transport: PtyDaemonTransport = {
            describe: inner.describe,
            open() {
                const pipe = inner.open()
                pipes.push(pipe)
                return pipe
            }
        }
        // The paths are never read with a transport: no socket folder, no token, no launch.
        const client = new PtyDaemonClient(ptyDaemonPaths(tempDir('unused')), { execPath: '/nonexistent', entry: '/nonexistent' }, { transport })
        clients.push(client)
        return client
    }

    const spawnRemote = (client: PtyDaemonClient, id: string, extraEnv: Record<string, string> = {}): Promise<DaemonPty> =>
        client.spawn({
            id,
            file: '',
            args: [],
            cwd: '~',
            cols: 90,
            rows: 24,
            env: { TERM: 'xterm-256color', PATH: '/macbook/only', MACBOOK_SECRET: 'do-not-cross', ...extraEnv },
            meta: { name: '배포 점검', from: 'MacBook', openedBy: { id: 'lead-0001', name: '이벤트 팀장' } }
        })

    test('the remote spawn runs in the host\'s environment, carries its origin, and the host app drives the same shell', async () => {
        const userData = tempDir('ud')
        const home = tempDir('home')
        const host = await hostApp(userData)
        const remote = remoteMac(userData, home)
        const pty = await spawnRemote(remote, 'remote-1')
        expect(remote.features).toEqual(expect.arrayContaining(['meta', 'foreign']))
        const remoteOut = collect(pty)

        pty.write('echo "M=${MACBOOK_SECRET:-none} E=${ELECTRON_RUN_AS_NODE:-none} H=$HOME P=$PWD"\n')
        await until(remoteOut, `M=none E=none H=${home} P=${home}`)

        const listed = (await host.list())?.find((t) => t.id === 'remote-1')
        expect(listed?.meta).toEqual({ name: '배포 점검', from: 'MacBook', openedBy: { id: 'lead-0001', name: '이벤트 팀장' } })
        expect(listed?.pid).toBe(pty.pid)

        const taken = await host.attach('remote-1')
        expect(taken?.attach.gen).toBe(listed?.gen)
        const hostOut = collect(taken!.pty)
        taken!.pty.confirmAttached()
        taken!.pty.write('echo FROM-HOST-$((40+2))\n')
        await until(hostOut, 'FROM-HOST-42')
        await until(remoteOut, 'FROM-HOST-42')
    })

    test('a cut pipe is tried again: the remote client reattaches to the same shell and nothing ended', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const pipes: Duplex[] = []
        const remote = remoteMac(userData, tempDir('home'), pipes)
        const pty = await spawnRemote(remote, 'remote-2')
        const remoteOut = collect(pty)
        let exited = false
        pty.onExit(() => {
            exited = true
        })
        pty.write('echo BEFORE-CUT\n')
        await until(remoteOut, 'BEFORE-CUT')
        const shell = pty.pid

        pipes[0].destroy()
        await expect.poll(() => pipes.length, { timeout: 10_000 }).toBeGreaterThan(1)
        await expect.poll(() => remote.connected, { timeout: 10_000 }).toBe(true)
        await sleep(300)
        pty.write('echo AFTER-CUT\n')
        await until(remoteOut, 'AFTER-CUT')
        expect(exited).toBe(false)
        expect(alive(shell)).toBe(true)
        expect((await host.list())?.filter((t) => t.id === 'remote-2')).toHaveLength(1)
    })

    test('the host app quitting with keepForeign ends its own shell and keeps the other Mac\'s', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const remote = remoteMac(userData, tempDir('home'))
        const foreign = await spawnRemote(remote, 'remote-3')
        const own = await host.spawn({ id: 'own-1', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' } })
        const daemonPid = host.daemon!.pid
        let ownExit = false
        own.onExit(() => {
            ownExit = true
        })
        await host.shutdown({ keepForeign: true })
        await expect.poll(() => ownExit, { timeout: 8_000 }).toBe(true)
        expect(alive(own.pid)).toBe(false)
        expect(alive(foreign.pid)).toBe(true)
        expect(alive(daemonPid)).toBe(true)
        const left = (await remote.list())?.map((t) => t.id)
        expect(left).toContain('remote-3')
    })

    test('with no daemon on the host the bridge refuses and starts none', async () => {
        const userData = tempDir('empty')
        const remote = remoteMac(userData, tempDir('home'))
        await expect(remote.ensure()).rejects.toThrow(/no-daemon/)
        expect(fs.existsSync(path.join(userData, 'pty-daemon', 'daemon.pid'))).toBe(false)
    })

    test('pieces: spawn rewrite, origin meta, userData from arguments, the remote command', () => {
        const rewritten = hostSpawn(
            { t: 'spawn', rid: 1, id: 'x', file: '', args: ['ignored'], cwd: '~/work', cols: 80, rows: 24, env: { TERM: 'xterm-256color', LANG: 'ko_KR.UTF-8', PATH: '/mac', AWS_SECRET_ACCESS_KEY: 'k' } },
            { PATH: '/usr/bin:/bin', SHELL: '/bin/zsh', ELECTRON_RUN_AS_NODE: '1', CLIMANAGER_PTY_DAEMON_DIR: '/d', USER: 'host' },
            '/Users/host'
        )
        expect(rewritten.file).toBe('/bin/zsh')
        expect(rewritten.args).toEqual(['-l'])
        expect(rewritten.cwd).toBe('/Users/host/work')
        expect(rewritten.env).toEqual({ PATH: '/usr/bin:/bin', SHELL: '/bin/zsh', USER: 'host', HOME: '/Users/host', TERM: 'xterm-256color', LANG: 'ko_KR.UTF-8' })
        const named = hostSpawn({ t: 'spawn', rid: 1, id: 'y', file: '/bin/sh', args: ['-c', 'true'], cwd: '/tmp', cols: 80, rows: 24, env: {} }, {}, '/h')
        expect([named.file, named.args, named.cwd]).toEqual(['/bin/sh', ['-c', 'true'], '/tmp'])

        expect(cleanSessionMeta({ name: '  a\nb\u0007c ', from: 'MacBook', openedBy: { id: 'l1', name: 7 }, extra: 'x' })).toEqual({ name: 'a b c', from: 'MacBook', openedBy: { id: 'l1' } })
        expect(cleanSessionMeta({ name: '가'.repeat(500) })?.name).toHaveLength(200)
        expect(cleanSessionMeta({ openedBy: { name: 'no id' } })).toBeUndefined()
        expect(cleanSessionMeta('x')).toBeUndefined()

        expect(bridgeUserData(['--user-data', '/x/ud'])).toBe('/x/ud')
        expect(bridgeUserData(['--app-name', 'CLI Manager'], '/Users/h')).toBe('/Users/h/Library/Application Support/CLI Manager')
        expect(bridgeUserData(['--app-name', '../etc'], '/Users/h')).toBeNull()
        expect(bridgeUserData([])).toBeNull()

        const command = bridgeRemoteCommand()
        expect(command).toContain(`'/Applications/CLI Manager.app'`)
        expect(command).toContain('ELECTRON_RUN_AS_NODE=1 exec "$A/Contents/MacOS/"\'CLI Manager\'')
        expect(command).toContain('--app-name \'CLI Manager\'')
    })

    test('while the other Mac watches, the host app\'s resize waits; it applies when that Mac leaves', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const pipes: Duplex[] = []
        const remote = remoteMac(userData, tempDir('home'), pipes)
        const pty = await spawnRemote(remote, 'remote-size')
        const taken = await host.attach('remote-size')
        const hostOut = collect(taken!.pty)
        taken!.pty.confirmAttached()
        const size = async (): Promise<string> => {
            const t = (await host.list())?.find((x) => x.id === 'remote-size')
            return `${t?.cols}x${t?.rows}`
        }
        taken!.pty.resize(120, 40)
        await sleep(400)
        expect(await size()).toBe('90x24')
        pty.resize(100, 30)
        await expect.poll(size).toBe('100x30')
        // the other Mac goes (its pipe ends, as a closed lid does): the host's last size applies
        remote.disconnect()
        await expect.poll(size, { timeout: 8_000 }).toBe('120x40')
        taken!.pty.write('stty size\n')
        await until(hostOut, '40 120')
    })

    test('a client on another Mac sees this Mac\'s own ptys but cannot end them nor the daemon', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const own = await host.spawn({ id: 'own-2', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' } })
        let ownExited = false
        own.onExit(() => {
            ownExited = true
        })
        const remote = remoteMac(userData, tempDir('home'))
        await spawnRemote(remote, 'remote-4')
        // slice 3b (the person 2026-12-15): listed, marked as this Mac's — reading and typing are T480's
        const listed = await remote.list()
        expect(listed?.map((t) => t.id).sort()).toEqual(['own-2', 'remote-4'])
        expect(listed?.find((t) => t.id === 'own-2')?.hostOwn).toBe(true)
        remote.send({ t: 'kill', id: 'own-2' })
        await remote.shutdown()
        await sleep(600)
        expect(ownExited).toBe(false)
        expect(alive(own.pid)).toBe(true)
        expect(alive(host.daemon!.pid)).toBe(true)
        // a spawn without an origin is still marked as another Mac's
        const bare = await remote.spawn({ id: 'remote-bare', file: '', args: [], cwd: '~', cols: 80, rows: 24, env: {} })
        expect(bare.pid).toBeGreaterThan(0)
        expect((await host.list())?.find((t) => t.id === 'remote-bare')?.meta?.from).toBe('another Mac')
        // what the other Mac did is in this Mac's daemon.log, for a person looking later
        const log = fs.readFileSync(ptyDaemonPaths(userData).log, 'utf8')
        expect(log).toMatch(/another Mac connected \(1 connected\)/)
        expect(log).toMatch(/spawn remote-4 pid \d+ 90x24 from MacBook/)
        expect(log).toContain("another Mac's kill on own-2 refused: a session of this Mac")
        expect(log).toContain('another Mac asked to shut the daemon down: refused')
        remote.disconnect()
        await expect.poll(() => fs.readFileSync(ptyDaemonPaths(userData).log, 'utf8')).toMatch(/another Mac disconnected \(0 connected\)/)
    })

    test('the host app lets go of another Mac\'s pty with detach; it runs on for that Mac', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        const remote = remoteMac(userData, tempDir('home'))
        const pty = await spawnRemote(remote, 'remote-5')
        const remoteOut = collect(pty)
        const taken = await host.attach('remote-5')
        const hostOut = collect(taken!.pty)
        taken!.pty.confirmAttached()
        host.detach(taken!.pty)
        await sleep(300)
        pty.write('echo STILL-$((6*7))\n')
        await until(remoteOut, 'STILL-42')
        expect(hostOut()).not.toContain('STILL-42')
        expect(alive(pty.pid)).toBe(true)
    })

    test('a local client that was disconnected reconnects after its connection drops again', async () => {
        const userData = tempDir('ud')
        const host = await hostApp(userData)
        host.disconnect()
        await host.ensure()
        const p = await host.spawn({ id: 'local-1', file: '/bin/sh', args: [], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' } })
        const out = collect(p)
        let lost = false
        p.onExit((e) => {
            if (e.hostLost) lost = true
        })
        // the daemon ends the connection (not the client): the client must try again, as it does when never disconnected
        const socket = (host as unknown as { socket: { destroy(): void } }).socket
        socket.destroy()
        await expect.poll(() => host.connected, { timeout: 8_000 }).toBe(true)
        await sleep(300)
        p.write('echo BACK-$((1+1))\n')
        await until(out, 'BACK-2')
        expect(lost).toBe(false)
    })

    test('the remote command answers no-app on a host without CLI Manager', () => {
        const home = tempDir('noapp')
        const { execFileSync } = require('child_process') as typeof import('child_process')
        let out = ''
        try {
            execFileSync('sh', ['-c', bridgeRemoteCommand('No Such Product 420')], { env: { ...process.env, HOME: home }, encoding: 'utf8' })
        } catch (e) {
            out = String((e as { stdout?: string }).stdout ?? '')
        }
        expect(JSON.parse(out.trim())).toMatchObject({ t: 'hello', ok: false, error: 'no-app' })
    })

    const probe = (userData: string): string => {
        const { execFileSync } = require('child_process') as typeof import('child_process')
        return execFileSync(electronBinary, [bridgeEntry, '--user-data', userData, '--probe'], {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            encoding: 'utf8',
            timeout: 15_000
        }).trim()
    }

    test('the bridge probe answers what a session from another Mac would get, and leaves a line in daemon.log', async () => {
        const empty = tempDir('probe-empty')
        expect(probe(empty)).toBe('no-daemon')
        // no daemon folder: the bridge makes none, not even for its log
        expect(fs.existsSync(path.join(empty, 'pty-daemon'))).toBe(false)

        const userData = tempDir('probe-ud')
        const host = await hostApp(userData)
        expect(probe(userData)).toBe('ok')
        await expect.poll(() => fs.readFileSync(ptyDaemonPaths(userData).log, 'utf8')).toMatch(/bridge: probe ok/)
        expect(alive(host.daemon!.pid)).toBe(true)

        fs.writeFileSync(ptyDaemonPaths(userData).token, 'not-the-token\n', { mode: 0o600 })
        expect(probe(userData)).toBe('token')
        expect(fs.readFileSync(ptyDaemonPaths(userData).log, 'utf8')).toMatch(/bridge: probe refused: token/)
    })

    test('a child that fails at once still says why; the pipe always closes, and carries what was printed', async () => {
        const run = (script: string): Promise<{ text: string; error: string | null; ms: number }> => new Promise((resolve, reject) => {
            const since = Date.now()
            const pipe = commandTransport('sh', ['-c', script], 'mini').open()
            const late = setTimeout(() => reject(new Error(`the pipe did not close: ${script}`)), 8_000)
            let text = ''
            let error: string | null = null
            pipe.on('data', (chunk) => { text += chunk })
            pipe.on('error', (e) => { error = e.message })
            pipe.on('close', () => { clearTimeout(late); resolve({ text, error, ms: Date.now() - since }) })
            pipe.write('hello\n')
        })
        // a race before: ssh's words were lost in most runs
        for (const { error } of await Promise.all(Array.from({ length: 24 }, () => run("echo 'connect: timed out' >&2; exit 255")))) expect(error).toBe('ssh: connect: timed out')
        expect(await run('exit 0')).toMatchObject({ text: '', error: null })
        expect(await run('read -r line; echo "got $line"')).toMatchObject({ text: 'got hello\n', error: null })
        expect((await run('head -c 3000000 /dev/zero | tr "\\0" x')).text).toHaveLength(3_000_000)
        // ControlPersist: what stays behind keeps stderr open
        const kept = await run("echo 'connect: refused' >&2; sleep 4 >/dev/null </dev/null & exit 255")
        expect(kept.error).toBe('ssh: connect: refused')
        expect(kept.ms).toBeLessThan(3_000)
    })

    test('ssh\'s own last line says why the pipe ended — masked — in the session\'s refusal line', async () => {
        const home = os.homedir()
        const transport = commandTransport(
            'sh',
            ['-c', 'echo "Warning: Permanently added mini" >&2; echo "Load key \\"$0/.ssh/id_t420\\": bad permissions" >&2; echo "Permission denied (publickey)." >&2; exit 255', home],
            'mini'
        )
        const client = new PtyDaemonClient(ptyDaemonPaths(tempDir('unused')), { execPath: '/nonexistent', entry: '/nonexistent' }, { transport })
        clients.push(client)
        const error = await client.ensure().then(() => null, (e: Error) => e)
        expect(error?.message).toBe('ssh: Permission denied (publickey).')
        const line = remoteDaemonRefusalLine(error, 'mini')
        expect(line).toContain('[Not started — could not reach mini (Permission denied (publickey).). Press Enter to try again.]')

        const masked = remoteDaemonRefusalLine(new Error(`ssh: Load key "${home}/.ssh/id_t420": bad permissions`), 'mini')
        expect(masked).toContain('Load key "~/.ssh/id_t420": bad permissions')
        expect(masked).not.toContain(home)

        // an ssh complaint that mentions a protocol is still ssh's, not an older CLI Manager
        expect(remoteDaemonRefusalLine(new Error('ssh: Protocol major versions differ: 2 vs. 1'), 'mini')).toContain('could not reach mini (Protocol major versions differ')
        // the bridge's own refusals keep their words
        expect(remoteDaemonRefusalLine(new Error('pty daemon refused: no-app'), 'mini')).toContain('CLI Manager is not installed on mini')
        expect(remoteDaemonRefusalLine(new Error('pty daemon refused: daemon-too-old'), 'mini')).toContain('older version')
        // a child that ends cleanly, or ends quiet, gives no reason
        expect(remoteDaemonRefusalLine(new Error('pty daemon closed the connection before hello'), 'mini')).toContain('could not reach mini. Press Enter')
    })
})
