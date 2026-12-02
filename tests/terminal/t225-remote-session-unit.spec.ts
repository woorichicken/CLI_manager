import { test, expect } from '@playwright/test'
import { spawnSync } from 'child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
    REMOTE_TMUX_SOCKET,
    isValidRemoteHost,
    normalizeRemoteTarget,
    remoteCdArgument,
    remoteHostLabel,
    remoteKillCommand,
    remoteLauncherScript,
    remoteSshCommand,
    remoteTmuxSessionName,
    shQuote,
    sshConfigHosts,
    type RemoteTarget
} from '../../src/shared/remoteSession'
import { RemoteSessions } from '../../src/main/RemoteSessions'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/**
 * T225 — remote sessions (decision 0017), Electron-free. The launcher goes through four shells
 * (sh → ssh → the host's login shell → tmux), so the quoting is checked by running it, not by
 * reading it: a fake `ssh` runs the remote command here the way sshd would (`$SHELL -c "<args>"`),
 * and a fake `tmux` records its arguments and runs the session's command.
 */

const SESSION_ID = '9bfe93a8-99fa-4d88-8c81-99fdb96f322b'

/** Runs the launcher as the app's terminal would, with the sandbox's bin first on PATH. */
function runLauncher(box: Sandbox, target: RemoteTarget, sessionId = SESSION_ID): { status: number | null; stdout: string } {
    const script = join(box.root, 'launcher.sh')
    writeFileSync(script, remoteLauncherScript(target, sessionId), { mode: 0o700 })
    const result = spawnSync('/bin/sh', [script], {
        env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home },
        encoding: 'utf8',
        timeout: 20_000
    })
    return { status: result.status, stdout: result.stdout }
}

test.describe('T225 remote sessions — launcher', () => {
    test('a command full of quotes, $( ), spaces and Korean reaches the host unchanged, in a ~ folder with spaces', () => {
        const box = sandbox()
        try {
            const folder = join(box.home, 'work dir', '한글')
            mkdirSync(folder, { recursive: true })
            const out = join(box.root, 'out.txt')
            // The command writes what it saw: if any layer re-split or expanded it, the file differs.
            const command = `printf '%s|%s|%s' "it's" '$(not run)' "$(pwd)" > ${shQuote(out)}; exit 7`
            const { status } = runLauncher(box, { host: 'macmini', cwd: '~/work dir/한글', command })
            expect(readFileSync(out, 'utf8')).toBe(`it's|$(not run)|${folder}`)
            // `; exec "$SHELL" -l` follows the command inside tmux, and the fake tmux runs it with sh -c:
            // the `exit 7` ends that shell first, so the code comes back through ssh. Not 255: no reconnect.
            expect(status).toBe(7)
            const log = readFileSync(box.log, 'utf8')
            expect(log.match(/^ssh /gm)?.length).toBe(1)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('tmux gets our own socket, no config file, this session\'s name, escape-time 0, no alternate screen, no status bar', () => {
        const box = sandbox()
        try {
            runLauncher(box, { host: 'macmini', command: 'exit 0' })
            const args = readFileSync(box.log, 'utf8').split('\n').filter((l) => l.startsWith('tmux-arg ')).map((l) => l.slice('tmux-arg '.length))
            expect(args.slice(0, 4)).toEqual(['-L', REMOTE_TMUX_SOCKET, '-f', '/dev/null'])
            const joined = args.join(' ')
            expect(joined).toContain('set-option -s escape-time 0')
            expect(joined).toContain('set-option -g terminal-overrides ,*:smcup@:rmcup@')
            expect(joined).toContain(`new-session -A -s ${remoteTmuxSessionName(SESSION_ID)} exit 0; exec "$SHELL" -l`)
            expect(joined).toContain('set-option status off')
            // tmux commands are separated by a lone `;` argument, never glued to a word.
            expect(args.filter((a) => a === ';').length).toBe(4)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('without tmux on the host the command runs directly, after a line saying so', () => {
        const box = sandbox({ tmux: false })
        try {
            const out = join(box.root, 'out.txt')
            const { status, stdout } = runLauncher(box, { host: 'spark', command: `echo direct > ${shQuote(out)}; exit 3` })
            expect(stdout).toContain('tmux is not installed here')
            expect(readFileSync(out, 'utf8').trim()).toBe('direct')
            expect(status).toBe(3)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('a dropped connection (ssh exit 255) reconnects; the next run reattaches and the launcher ends with it', () => {
        const box = sandbox({ sshFailures: 1 })
        try {
            const started = Date.now()
            const { status, stdout } = runLauncher(box, { host: 'macmini', command: 'exit 0' })
            expect(stdout).toContain('Connection to macmini lost. Reconnecting in 3s')
            expect(readFileSync(box.log, 'utf8').match(/^ssh /gm)?.length).toBe(2)
            expect(status).toBe(0)
            expect(Date.now() - started).toBeGreaterThanOrEqual(2_900)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('a folder that does not exist on the host ends the launcher instead of starting somewhere else', () => {
        const box = sandbox()
        try {
            const { status } = runLauncher(box, { host: 'macmini', cwd: '/no/such/folder', command: 'touch should-not-exist' })
            expect(status).toBe(1)
            expect(readFileSync(box.log, 'utf8')).not.toContain('tmux-arg')
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('the kill command stops only this session\'s tmux session, on our socket, and always exits 0', () => {
        const box = sandbox()
        try {
            const result = spawnSync(join(box.bin, 'ssh'), ['-o', 'BatchMode=yes', 'macmini', remoteKillCommand(SESSION_ID)], {
                env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home },
                encoding: 'utf8'
            })
            expect(result.status).toBe(0)
            const log = readFileSync(box.log, 'utf8')
            expect(log).toContain(`tmux-arg ${REMOTE_TMUX_SOCKET}`)
            expect(log).toContain(`killed ${remoteTmuxSessionName(SESSION_ID)}`)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })
})

test.describe('T225 remote sessions — rules', () => {
    test('hosts: aliases and user@host pass; options, spaces and shell characters do not', () => {
        for (const ok of ['macmini', 'macmini-personal', 'spark-ts', 'user@host.local', 'a_b', '100.67.134.61']) expect(isValidRemoteHost(ok), ok).toBe(true)
        for (const bad of ['', '-oProxyCommand=touch x', '-t', 'a b', 'a;b', 'a$(x)', 'a`x`', 'a|b', "a'b", 'a\nb', 'x'.repeat(256), 42, null]) {
            expect(isValidRemoteHost(bad), String(bad)).toBe(false)
        }
    })

    test('targets read from untrusted input: trimmed, ~ dropped, a newline or bad host refused', () => {
        expect(normalizeRemoteTarget({ host: ' macmini ', cwd: '~', command: ' claude ' })).toEqual({ host: 'macmini', command: 'claude' })
        expect(normalizeRemoteTarget({ host: 'macmini', cwd: '~/a b', command: '' })).toEqual({ host: 'macmini', cwd: '~/a b' })
        expect(normalizeRemoteTarget({ host: 'macmini', cwd: 'a\nb' })).toBeNull()
        expect(normalizeRemoteTarget({ host: 'macmini', command: 'claude\nrm -rf ~' })).toBeNull()
        expect(normalizeRemoteTarget({ host: '-oProxyCommand=x' })).toBeNull()
        expect(normalizeRemoteTarget('macmini')).toBeNull()
        expect(normalizeRemoteTarget(null)).toBeNull()
    })

    test('cd argument: ~ expands on the host, everything else is quoted', () => {
        expect(remoteCdArgument(undefined)).toBe('"$HOME"')
        expect(remoteCdArgument('~')).toBe('"$HOME"')
        expect(remoteCdArgument("~/it's")).toBe(`"$HOME"/'it'\\''s'`)
        expect(remoteCdArgument('/srv/$(x)')).toBe(`'/srv/$(x)'`)
    })

    test('ssh config hosts: every name on Host lines, without patterns, duplicates or comments', () => {
        const config = [
            'Host macmini-personal',
            '    HostName macmini-1   # comment',
            'Host spark spark-ts',
            'host *.internal',
            'Host !blocked github.com',
            'Host macmini-personal',
            '  # Host commented-out',
            'Match host foo',
            'Host  bad;name  ok',
            ''
        ].join('\n')
        expect(sshConfigHosts(config)).toEqual(['macmini-personal', 'spark', 'spark-ts', 'github.com', 'ok'])
    })

    test('labels and names', () => {
        expect(remoteHostLabel('jeong@macmini')).toBe('macmini')
        expect(remoteHostLabel('spark')).toBe('spark')
        expect(remoteTmuxSessionName(SESSION_ID)).toBe('clim-9bfe93a8')
        expect(remoteSshCommand({ host: 'h' }, SESSION_ID).startsWith('exec "$SHELL" -lc ')).toBe(true)
    })
})

test.describe('T225 remote sessions — main side', () => {
    test('the launcher file is private, typed with exec, and ending the session kills tmux in the background and removes it', async () => {
        const box = sandbox()
        try {
            const dir = join(box.root, 'remote')
            const remote = new RemoteSessions({ dir, sshBinary: join(box.bin, 'ssh'), sshConfigPath: join(box.root, 'none') })
            const line = remote.launchCommand(SESSION_ID, { host: 'macmini', command: 'claude' })
            const file = join(dir, `${SESSION_ID}.sh`)
            expect(line).toBe(`exec /bin/sh ${shQuote(file)}`)
            expect(statSync(dir).mode & 0o777).toBe(0o700)
            expect(statSync(file).mode & 0o777).toBe(0o700)
            expect(readFileSync(file, 'utf8')).toContain(`${shQuote(join(box.bin, 'ssh'))} -t 'macmini'`)
            expect(remote.hosts()).toEqual([])

            remote.end(SESSION_ID, { host: 'macmini' })
            expect(existsSync(file)).toBe(false)
            await expect.poll(() => readFileSync(box.log, 'utf8'), { timeout: 5_000 }).toContain(`killed ${remoteTmuxSessionName(SESSION_ID)}`)

            // A bad host stored by hand never reaches ssh: no launcher is written, no kill is sent.
            expect(() => remote.launchCommand(SESSION_ID, { host: '-oProxyCommand=touch x' })).toThrow()
            expect(existsSync(file)).toBe(false)
            writeFileSync(box.log, '')
            remote.end(SESSION_ID, { host: '-oProxyCommand=touch x' })
            await new Promise((r) => setTimeout(r, 300))
            expect(readFileSync(box.log, 'utf8')).toBe('')
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })
})
