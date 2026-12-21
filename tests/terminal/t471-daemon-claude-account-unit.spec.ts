import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import type { Duplex } from 'stream'
import { PtyDaemonClient, ptyDaemonPaths, type DaemonPty, type PtyDaemonTransport } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { commandTransport } from '../../src/main/ptyDaemon/remoteTransport'
import { REMOTE_CLAUDE_TOKEN_DIR, normalizeRemoteTarget, remoteClaudeAccountLines, remoteDaemonAccountShell, type RemoteClaudeAccount } from '../../src/shared/remoteSession'
import { APP_ROOT } from './helpers'

/**
 * T471 — a daemon session (decision 0024) carries the host entry's Claude account like a tmux session (0021). Electron-less:
 * the built daemon started by a «host app» client, another Mac's client through `sh -c "<bridge>"`. The token the shell
 * gets hashes the same as the tmux path's, and its value is in no pipe byte, daemon.log, argv or session record.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const daemonEntry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')

/** A made-up token, put together at run time (the secret scan reads test files too). */
const fakeToken = (): string => ['sk', 'ant', 'oat01', 'T471', randomBytes(16).toString('hex')].join('-')
const sha = (value: string): string => createHash('sha256').update(value).digest('hex')

/** A developer's own CLAUDE_CODE_OAUTH_TOKEN must not reach the host shell, or `unset` checks would see it. */
function withoutToken(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const { CLAUDE_CODE_OAUTH_TOKEN: _drop, ...rest } = env
    return rest
}

function collect(p: DaemonPty): () => string {
    let out = ''
    p.onData((d) => {
        out += d
    })
    return () => out
}

test.describe('T471 a daemon session starts with the host entry\'s Claude account', () => {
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
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t471-${name}-`))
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

    /** The other Mac's client; every byte it sends to and gets from the bridge goes into `wire`. */
    function remoteMac(userData: string, home: string, wire: { bytes: string }): PtyDaemonClient {
        const inner = commandTransport(
            'sh',
            ['-c', `ELECTRON_RUN_AS_NODE=1 exec "$0" "$1" --user-data "$2"`, electronBinary, bridgeEntry, userData],
            'fake-host',
            { ...withoutToken(process.env), HOME: home, SHELL: '/bin/sh' }
        )
        const transport: PtyDaemonTransport = {
            describe: inner.describe,
            open() {
                const pipe: Duplex = inner.open()
                const write = pipe.write.bind(pipe)
                pipe.write = ((chunk: unknown, ...rest: unknown[]) => {
                    wire.bytes += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
                    return (write as (...a: unknown[]) => boolean)(chunk, ...rest)
                }) as typeof pipe.write
                pipe.on('data', (d: Buffer | string) => {
                    wire.bytes += typeof d === 'string' ? d : d.toString('utf8')
                })
                return pipe
            }
        }
        const client = new PtyDaemonClient(ptyDaemonPaths(tempDir('unused')), { execPath: '/nonexistent', entry: '/nonexistent' }, { transport })
        clients.push(client)
        return client
    }

    /** As TerminalManager.openRemotePty asks: the account shell when there is one, else the host's login shell. */
    const spawnWith = (client: PtyDaemonClient, id: string, account: RemoteClaudeAccount | undefined): Promise<DaemonPty> =>
        client.spawn({
            id,
            ...(remoteDaemonAccountShell(account) ?? { file: '', args: [] }),
            cwd: '~',
            cols: 100,
            rows: 24,
            env: { TERM: 'xterm-256color', LANG: 'en_US.UTF-8' },
            meta: { name: 'T471', from: 'MacBook' }
        })

    function putToken(home: string, name: string, value: string): void {
        const dir = path.join(home, REMOTE_CLAUDE_TOKEN_DIR)
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        fs.writeFileSync(path.join(dir, `token-${name}`), `${value}\n`, { mode: 0o600 })
    }

    /** What 0021's tmux command gives the same account on the same host: its lines, then the agent. */
    function tmuxPathHash(home: string, account: RemoteClaudeAccount): string {
        const script = [...remoteClaudeAccountLines(account), `printf '%s' "\${CLAUDE_CODE_OAUTH_TOKEN-unset}" | shasum -a 256 | cut -c1-64`].join('\n')
        return execFileSync('/bin/sh', ['-c', script], { env: { PATH: '/usr/bin:/bin', HOME: home }, encoding: 'utf8' }).trim().split('\n').pop()!
    }

    test('the token hashes the same in the daemon shell as in a tmux session, and its value is nowhere else', async () => {
        const userData = tempDir('ud')
        const home = tempDir('home')
        const token = fakeToken()
        putToken(home, 'work', token)
        const host = await hostApp(userData)
        const wire = { bytes: '' }
        const remote = remoteMac(userData, home, wire)
        const account: RemoteClaudeAccount = { via: 'fixed', name: 'work' }

        const pty = await spawnWith(remote, 'acct-1', account)
        const out = collect(pty)
        const seen = path.join(home, 'seen')
        pty.write(`printf '%s' "$CLAUDE_CODE_OAUTH_TOKEN" | shasum -a 256 | cut -c1-64 > ${seen}; echo "PID=$$ DONE"\n`)
        await expect.poll(out, { timeout: 10_000 }).toMatch(/PID=\d+ DONE/)

        expect(fs.readFileSync(seen, 'utf8').trim()).toBe(sha(token))
        expect(tmuxPathHash(home, account)).toBe(sha(token))

        // the shell became the login shell in place: the pty's pid is the shell that answers, and its argv names a path, not a value
        expect(Number(/PID=(\d+)/.exec(out())![1])).toBe(pty.pid)
        const args = execFileSync('ps', ['-o', 'args=', '-p', String(pty.pid)], { encoding: 'utf8' })
        expect(args).not.toContain(token)
        const listed = (await host.list())?.find((t) => t.id === 'acct-1')
        expect(listed?.pid).toBe(pty.pid)

        // control: the account's name did cross (in the spawn), so the wire was recorded; the value did not
        expect(wire.bytes).toContain('token-work')
        expect(wire.bytes).not.toContain(token)
        const log = fs.existsSync(ptyDaemonPaths(userData).log) ? fs.readFileSync(ptyDaemonPaths(userData).log, 'utf8') : ''
        expect(log).toContain('spawn acct-1')
        expect(log).not.toContain(token)
        expect(JSON.stringify(listed)).not.toContain(token)
        expect(out()).not.toContain(token)
    })

    test('no file, no account chosen, no account: a line in the pane like tmux\'s, and the variable unset', async () => {
        const userData = tempDir('ud')
        const home = tempDir('home')
        await hostApp(userData)
        const remote = remoteMac(userData, home, { bytes: '' })
        const cases: Array<[string, RemoteClaudeAccount | undefined, string | null]> = [
            ['nofile', { via: 'fixed', name: 'nofile' }, `[CLI Manager] Claude account: no ~/${REMOTE_CLAUDE_TOKEN_DIR}/token-nofile on this host — this session has none.`],
            ['noswap', { via: 'aswap', note: 'aswap_missing' }, '[CLI Manager] Claude account: agent-swap (aswap) is not installed on this Mac — this session has none.'],
            ['none', undefined, null]
        ]
        for (const [id, account, line] of cases) {
            const pty = await spawnWith(remote, id, account)
            const out = collect(pty)
            pty.write(`echo "V=\${CLAUDE_CODE_OAUTH_TOKEN-unset} END"\n`)
            await expect.poll(out, { timeout: 10_000 }).toContain('V=unset END')
            if (line) expect(out().replace(/\r/g, '')).toContain(line)
            else expect(out()).not.toContain('[CLI Manager] Claude account')
        }
        expect(remoteDaemonAccountShell(undefined)).toBeNull()
    })

    test('a stored daemon session keeps its account; attaching takes nothing of it', () => {
        const target = normalizeRemoteTarget({ host: 'mini', via: 'daemon', claudeAccount: { via: 'aswap', name: 'work' } })
        expect(target).toMatchObject({ host: 'mini', via: 'daemon', claudeAccount: { via: 'aswap', name: 'work' } })
        const attaching = normalizeRemoteTarget({ host: 'mini', via: 'daemon', claudeAccount: { via: 'fixed', name: 'work' }, tmux: { socket: 'default', name: 'mine' } })
        expect(attaching?.claudeAccount).toBeUndefined()
        const shell = remoteDaemonAccountShell({ via: 'fixed', name: 'work' })!
        expect(shell.file).toBe('/bin/sh')
        expect(shell.args[0]).toBe('-c')
        expect(shell.args[1]).toContain(remoteClaudeAccountLines({ via: 'fixed', name: 'work' })[0])
        expect(shell.args[1].split('\n').pop()).toBe('exec "${SHELL:-/bin/zsh}" -l')
    })
})
