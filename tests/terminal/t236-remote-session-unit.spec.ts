import { test, expect } from '@playwright/test'
import { spawn, spawnSync } from 'child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
    REMOTE_TMUX_SOCKET,
    RemoteStateScanner,
    nextRemoteState,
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
import { RemoteSessions, sshTreeOf, listProcesses } from '../../src/main/RemoteSessions'
import { RemoteTranscripts, parseRemoteSync, remoteSyncCommand, remoteSyncScript } from '../../src/main/RemoteTranscripts'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/** What the launcher does for its ssh (writes the pid main ends a stale connection by), with `body` as the ssh. */
function launchersSsh(dir: string, sessionId: string, body: string): string {
    return `/bin/sh -c 'printf %s "$$" > "$0"; exec "$@"' ${shQuote(join(dir, `${sessionId}.sh.ssh`))} /bin/sh -c ${shQuote(body)}`
}

/** The tree main would end for that launcher now. */
function sshTreeNow(launcherPid: number, dir: string, sessionId: string): number[] {
    try {
        return sshTreeOf(launcherPid, Number(readFileSync(join(dir, `${sessionId}.sh.ssh`), 'utf8')), listProcesses())
    } catch {
        return []
    }
}

/**
 * T236 — remote sessions (decision 0018), Electron-free. The launcher goes through four shells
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

/** The launcher's `sleep 1` takes a tenth of its time here, and each is written down: how many seconds it waited. */
const FASTER = 10
function fasterSleep(box: Sandbox): () => number {
    const log = join(box.root, 'sleeps')
    writeFileSync(log, '')
    writeFileSync(join(box.bin, 'sleep'), `#!/bin/sh\necho "$1" >> ${shQuote(log)}\nexec /bin/sleep ${1 / FASTER}\n`, { mode: 0o755 })
    return () => readFileSync(log, 'utf8').split('\n').reduce((sum, seconds) => sum + Number(seconds), 0)
}

test.describe('T236 remote sessions — launcher', () => {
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
            const all = readFileSync(box.log, 'utf8').split('\n').filter((l) => l.startsWith('tmux-arg ')).map((l) => l.slice('tmux-arg '.length))
            // ③ first a look whether this session's tmux session runs there (on our socket only), then the start
            expect(all.slice(0, 5)).toEqual(['-L', REMOTE_TMUX_SOCKET, 'has-session', '-t', `=${remoteTmuxSessionName(SESSION_ID)}`])
            const args = all.slice(5)
            expect(args.slice(0, 4)).toEqual(['-L', REMOTE_TMUX_SOCKET, '-f', '/dev/null'])
            const joined = args.join(' ')
            expect(joined).toContain('set-option -s escape-time 0')
            expect(joined).toContain('set-option -g terminal-overrides ,*:smcup@:rmcup@')
            expect(joined).toContain(`new-session -A -s ${remoteTmuxSessionName(SESSION_ID)} exit 0; exec "$SHELL" -l`)
            expect(joined).toContain('set-option status off')
            // T291: no mouse and no prefix key on this session, and a pane left in copy-mode is let go of
            expect(joined).toContain('set-option status off ; set-option mouse off ; set-option prefix None ; if-shell -F #{pane_in_mode} send-keys -X cancel')
            // tmux commands are separated by a lone `;` argument, never glued to a word.
            expect(args.filter((a) => a === ';').length).toBe(7)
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
            expect(stdout).toContain('Connection to macmini lost. Reconnecting in 1s')
            expect(readFileSync(box.log, 'utf8').match(/^ssh /gm)?.length).toBe(2)
            expect(status).toBe(0)
            expect(Date.now() - started).toBeGreaterThanOrEqual(900)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('a folder that does not exist on the host ends the launcher instead of starting somewhere else', () => {
        const box = sandbox()
        try {
            const { status } = runLauncher(box, { host: 'macmini', cwd: '/no/such/folder', command: 'touch should-not-exist' })
            expect(status).toBe(1)
            // only the look whether a session runs there (③), never a session started
            expect(readFileSync(box.log, 'utf8')).not.toContain('tmux-arg new-session')
            expect(existsSync(join(box.home, 'should-not-exist'))).toBe(false)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('the kill command stops only this session\'s tmux session, on our socket, and always exits 0', () => {
        const box = sandbox()
        try {
            const result = spawnSync(join(box.bin, 'ssh'), ['-o', 'BatchMode=yes', 'macmini', remoteKillCommand(SESSION_ID)!], {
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

test.describe('T236 remote sessions — rules', () => {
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

test.describe('T236 remote sessions — main side', () => {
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
            expect(readFileSync(file, 'utf8')).toContain(`${shQuote(join(box.bin, 'ssh'))} -t -o ServerAliveInterval=15 -o ServerAliveCountMax=3 'macmini'`)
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

const MARK = (state: string): string => `\x1b]6973;climanager-remote;${state}\x07`

test.describe('T236 remote sessions — connection state (2nd stage ①)', () => {
    test('the launcher reports connecting → waiting → connecting, the host reports connected; ssh gets the keepalive', () => {
        const box = sandbox({ sshFailures: 1 })
        fasterSleep(box)
        try {
            const { stdout } = runLauncher(box, { host: 'macmini', command: 'exit 0' })
            const markers = new RemoteStateScanner().feed(stdout)
            expect(markers).toEqual(['connecting', 'waiting', 'connecting', 'connected'])
            const script = remoteLauncherScript({ host: 'macmini' }, SESSION_ID)
            expect(script).toContain('-o ServerAliveInterval=15 -o ServerAliveCountMax=3')
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('reconnect ladder: 1, 2, 5 s between failed tries, the seconds in each waiting marker; no connect timeout over the person\'s', () => {
        const box = sandbox({ sshFailures: 3 })
        const slept = fasterSleep(box)
        try {
            const started = Date.now()
            const { status, stdout } = runLauncher(box, { host: 'macmini', command: 'exit 0' })
            expect(status).toBe(0)
            const waits = new RemoteStateScanner().feedMarkers(stdout).filter((m) => m.state === 'waiting').map((m) => m.retryIn)
            expect(waits).toEqual([1, 2, 5])
            expect(stdout).toContain('Reconnecting in 5s')
            expect((Date.now() - started) * FASTER).toBeGreaterThanOrEqual(7_500)
            expect(slept()).toBe(8)
            expect(remoteLauncherScript({ host: 'macmini' }, SESSION_ID)).not.toContain('ConnectTimeout')
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('retry now: the flag beside the launcher ends its wait at once and starts the ladder again', async () => {
        const box = sandbox({ sshFailures: 4 })
        try {
            const script = join(box.root, 'launcher.sh')
            writeFileSync(script, remoteLauncherScript({ host: 'macmini', command: 'exit 0' }, SESSION_ID), { mode: 0o700 })
            const child = spawn('/bin/sh', [script], { env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home } })
            let out = ''
            child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString() })
            const done = new Promise<number | null>((resolve) => child.on('exit', resolve))
            // after three failures it waits 5 s; ask for a retry now during that wait
            await expect.poll(() => (out.match(/Reconnecting in 5s/g) ?? []).length, { timeout: 10_000 }).toBe(1)
            const asked = Date.now()
            writeFileSync(`${script}.retry`, '')
            expect(await done).toBe(0)
            expect(Date.now() - asked).toBeLessThan(3_000)
            const waits = new RemoteStateScanner().feedMarkers(out).filter((m) => m.state === 'waiting').map((m) => m.retryIn)
            // the try after it failed once more: the ladder started again (1 s), then the host answered
            expect(waits).toEqual([1, 2, 5, 1])
            expect(existsSync(`${script}.retry`)).toBe(false)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('review: an ssh ended by main\'s SIGINT while still connecting (130) reconnects too', () => {
        const box = sandbox()
        fasterSleep(box)
        try {
            // the first try ends with 130 (as a connecting ssh does on SIGINT, measured), the second ends normally
            const once = '[ -f "$HOME/once" ] && exit 0; touch "$HOME/once"; exit 130'
            const { status } = runLauncher(box, { host: 'macmini', command: once })
            expect(status).toBe(0)
            expect(readFileSync(box.log, 'utf8').match(/^ssh /gm)?.length).toBe(2)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('review: a stale connection that does not end (its ssh ignores SIGINT) shows as up again after 3 s', async () => {
        const box = sandbox()
        try {
            const remote = new RemoteSessions({ dir: join(box.root, 'remote'), sshBinary: join(box.bin, 'ssh') })
            remote.launchCommand(SESSION_ID, { host: 'macmini' })
            remote.noteOutput(SESSION_ID, MARK('connected'))
            const launcher = spawn('/bin/sh', ['-c', `${launchersSsh(join(box.root, 'remote'), SESSION_ID, "trap '' INT; sleep 30")}; exit 0`], { stdio: 'ignore' })
            try {
                await expect.poll(() => sshTreeNow(launcher.pid!, join(box.root, 'remote'), SESSION_ID).length).toBeGreaterThan(0)
                expect(remote.retryNow(SESSION_ID, launcher.pid!, 'stale')).toBe(true)
                expect(remote.state(SESSION_ID)).toBe('waiting')
                expect(remote.retryNow(SESSION_ID, launcher.pid!, 'stale')).toBe(false) // once per wake
                await expect.poll(() => remote.state(SESSION_ID), { timeout: 5_000 }).toBe('connected')
                expect(remote.inputRefusal(SESSION_ID)).toBeNull()
            } finally {
                launcher.kill('SIGKILL')
            }
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('review: a retry flag never turns an ended session into a reconnect — only ssh\'s 255 does', () => {
        const box = sandbox()
        try {
            const script = join(box.root, 'launcher.sh')
            // the remote side leaves the flag behind (as a retry asked a moment too late would) and ends normally
            writeFileSync(script, remoteLauncherScript({ host: 'macmini', command: `touch ${shQuote(`${script}.retry`)}; exit 0` }, SESSION_ID), { mode: 0o700 })
            const result = spawnSync('/bin/sh', [script], { env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home }, encoding: 'utf8', timeout: 15_000 })
            expect(result.status).toBe(0)
            expect(readFileSync(box.log, 'utf8').match(/^ssh /gm)?.length).toBe(1)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('main: retry now writes the flag only for a waiting or failing launcher, once per wake, and a stale connection is marked waiting first', async () => {
        const box = sandbox()
        try {
            const dir = join(box.root, 'remote')
            const remote = new RemoteSessions({ dir, sshBinary: join(box.bin, 'ssh') })
            remote.launchCommand(SESSION_ID, { host: 'macmini' })
            const flag = join(dir, `${SESSION_ID}.sh.retry`)
            expect(remote.retryNow(SESSION_ID, 1, 'wake')).toBe(false) // connecting: maybe a password prompt
            remote.noteOutput(SESSION_ID, MARK('connected'))
            expect(remote.retryNow(SESSION_ID, 1, 'wake')).toBe(false) // a short sleep leaves a connection alone
            expect(existsSync(flag)).toBe(false)
            remote.noteOutput(SESSION_ID, MARK('waiting:10'))
            const info = remote.infos()[SESSION_ID]
            expect(info.state).toBe('waiting')
            expect(info.retryAt! - Date.now()).toBeGreaterThan(8_000)
            expect(remote.retryNow(SESSION_ID, 1, 'wake')).toBe(true)
            expect(existsSync(flag)).toBe(true)
            // ending a wait is harmless twice: no cooldown (an `online` right after a wake still goes through — review)
            expect(remote.retryNow(SESSION_ID, 1, 'online' as never)).toBe(true)
            expect(remote.retryNow(SESSION_ID, 1, 'person')).toBe(true)
            // review: during a try (connecting after the wait) no flag — it would outlive a connection that then works
            rmSync(flag, { force: true })
            remote.noteOutput(SESSION_ID, MARK('connecting'))
            expect(remote.state(SESSION_ID)).toBe('waiting')
            expect(remote.retryNow(SESSION_ID, 1, 'person')).toBe(false)
            expect(existsSync(flag)).toBe(false)
            writeFileSync(flag, '') // one left behind anyway: the connection removes it
            remote.noteOutput(SESSION_ID, MARK('connected'))
            expect(existsSync(flag)).toBe(false)
            expect(remote.infos()[SESSION_ID].retryAt).toBeUndefined()
            // a long sleep: no pid known → nothing asked; a pid → waiting before anything is ended
            const other = '1f4e7ae0-1e7a-4f54-b912-4050c488d8c9'
            remote.launchCommand(other, { host: 'macmini' })
            remote.noteOutput(other, MARK('connected'))
            expect(remote.retryNow(other, undefined, 'stale')).toBe(false)
            // review: no ssh under that process (gone, or a pid now someone else's) — nothing ended, no flag left
            expect(remote.retryNow(other, 999_999_999, 'stale')).toBe(false)
            expect(remote.state(other)).toBe('connected')
            expect(existsSync(join(dir, `${other}.sh.retry`))).toBe(false)
            // a launcher with its ssh: waiting first, then the ssh (here a sleep) is ended
            const launcher = spawn('/bin/sh', ['-c', `${launchersSsh(dir, other, 'sleep 30')}; exit 0`], { stdio: 'ignore' })
            const ended = new Promise<void>((resolve) => launcher.on('exit', () => resolve()))
            const start = Date.now()
            while (Date.now() - start < 2_000 && sshTreeNow(launcher.pid!, dir, other).length === 0) {
                spawnSync('sleep', ['0.05'])
            }
            expect(remote.retryNow(other, launcher.pid!, 'stale')).toBe(true)
            expect(remote.state(other)).toBe('waiting')
            expect(remote.inputRefusal(other)).toMatch(/reconnecting/)
            await ended
            remote.end(other, { host: 'macmini' })
            expect(existsSync(join(dir, `${other}.sh.retry`))).toBe(false)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('③ a reconnect that finds the host\'s session gone says so; the first start does not', () => {
        const box = sandbox({ sshFailures: 1 })
        fasterSleep(box)
        try {
            // the first try fails before the host; the host's script reports its tmux session was not running
            const { stdout } = runLauncher(box, { host: 'macmini', command: 'exit 0' })
            const states = new RemoteStateScanner().feedMarkers(stdout).map((m) => m.state)
            expect(states).toEqual(['connecting', 'waiting', 'connecting', 'fresh', 'connected'])
            const remote = new RemoteSessions({ dir: join(box.root, 'remote'), sshBinary: join(box.bin, 'ssh') })
            remote.launchCommand(SESSION_ID, { host: 'macmini' })
            remote.noteOutput(SESSION_ID, MARK('fresh') + MARK('connected'))
            expect(remote.infos()[SESSION_ID].restartedAt).toBeUndefined()
            remote.noteOutput(SESSION_ID, MARK('waiting:1') + MARK('connecting'))
            remote.noteOutput(SESSION_ID, MARK('connected'))
            expect(remote.infos()[SESSION_ID].restartedAt).toBeUndefined() // reattached: still running there
            remote.noteOutput(SESSION_ID, MARK('waiting:1') + MARK('connecting') + MARK('fresh') + MARK('connected'))
            expect(remote.infos()[SESSION_ID].state).toBe('connected')
            expect(remote.infos()[SESSION_ID].restartedAt).toBeGreaterThan(Date.now() - 5_000)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('ssh tree: the launcher\'s ssh by the pid it wrote, and what that started — never the launcher, another child or a reused pid', () => {
        const ps = ' 10 1\n 20 10\n 21 20\n 22 21\n 25 10\n 26 25\n 30 1\n 31 30\nbad line\n'
        expect(sshTreeOf(10, 20, ps).sort()).toEqual([20, 21, 22])
        expect(sshTreeOf(10, 30, ps)).toEqual([]) // the pid is now someone else's, not the launcher's child
        expect(sshTreeOf(10, 10, ps)).toEqual([])
        expect(sshTreeOf(10, Number.NaN, ps)).toEqual([])
        expect(sshTreeOf(10, 99, ps)).toEqual([])
    })

    test('review: a stale connection is ended through a wrapper that execs ssh (the pid, not the name)', async () => {
        const box = sandbox()
        try {
            const dir = join(box.root, 'remote')
            // a company wrapper that execs the real ssh: `ps` shows only ssh, never the configured name
            const wrapper = join(box.root, 'company-ssh')
            writeFileSync(wrapper, `#!/bin/sh\nexec ${shQuote(join(box.bin, 'ssh'))} "$@"\n`, { mode: 0o755 })
            const remote = new RemoteSessions({ dir, sshBinary: wrapper })
            const command = remote.launchCommand(SESSION_ID, { host: 'macmini' })!
            writeFileSync(join(box.root, 'ssh-hold'), '') // the fake ssh waits here: a connection that hangs
            const launcher = spawn('/bin/sh', ['-c', command], { stdio: 'ignore', env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home } })
            try {
                await expect.poll(() => (existsSync(box.log) ? readFileSync(box.log, 'utf8') : '').match(/^ssh /gm)?.length ?? 0).toBe(1)
                remote.noteOutput(SESSION_ID, MARK('connected'))
                expect(remote.retryNow(SESSION_ID, launcher.pid!, 'stale')).toBe(true)
                // the hung ssh ended (130) and the launcher dialled again
                await expect.poll(() => readFileSync(box.log, 'utf8').match(/^ssh /gm)?.length ?? 0, { timeout: 8_000 }).toBe(2)
            } finally {
                launcher.kill('SIGKILL')
                rmSync(join(box.root, 'ssh-hold'), { force: true })
            }
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('review: a long sleep ends only the launcher\'s ssh — a job the login shell left under it keeps running', async () => {
        const box = sandbox()
        try {
            const remote = new RemoteSessions({ dir: join(box.root, 'remote'), sshBinary: join(box.bin, 'ssh') })
            remote.launchCommand(SESSION_ID, { host: 'macmini' })
            remote.noteOutput(SESSION_ID, MARK('connected'))
            // the launcher's ssh beside a watcher job started before it (job control: not INT-immune)
            const watcherPid = join(box.root, 'watcher.pid')
            const launcher = spawn('/bin/sh', ['-c', `set -m; sleep 31 & echo $! > ${shQuote(watcherPid)}; ${launchersSsh(join(box.root, 'remote'), SESSION_ID, 'sleep 30')}; exit 0`], { stdio: 'ignore' })
            const ended = new Promise<void>((resolve) => launcher.on('exit', () => resolve()))
            let watcher = 0
            try {
                await expect.poll(() => sshTreeNow(launcher.pid!, join(box.root, 'remote'), SESSION_ID).length).toBeGreaterThan(0)
                watcher = Number(readFileSync(watcherPid, 'utf8'))
                expect(remote.retryNow(SESSION_ID, launcher.pid!, 'stale')).toBe(true)
                await ended // the ssh ended; the launcher went on
                await new Promise((resolve) => setTimeout(resolve, 300))
                expect(() => process.kill(watcher, 0)).not.toThrow() // the watcher was not signalled
            } finally {
                launcher.kill('SIGKILL')
                if (watcher) try { process.kill(watcher, 'SIGKILL') } catch { /* gone */ }
            }
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('a marker split across chunks is found once; other OSC and text are not markers', () => {
        const scanner = new RemoteStateScanner()
        const full = `abc${MARK('connected')}def`
        const found = [...full].map((ch) => scanner.feed(ch)).flat()
        expect(found).toEqual(['connected'])
        expect(scanner.feed('\x1b]0;title\x07 waiting connected')).toEqual([])
        expect(scanner.feed(MARK('waiting') + MARK('connecting'))).toEqual(['waiting', 'connecting'])
        // the seconds to the next try ride on waiting, also split across chunks
        const split = MARK('waiting:30')
        expect([...split].map((ch) => scanner.feedMarkers(ch)).flat()).toEqual([{ state: 'waiting', retryIn: 30 }])
        expect(scanner.feedMarkers(MARK('connected:5'))).toEqual([{ state: 'connected' }])
    })

    test('states: waiting only after a connect (else failing); a retry keeps the wait shown', () => {
        expect(nextRemoteState(undefined, 'connecting', false)).toBe('connecting')
        expect(nextRemoteState('connecting', 'waiting', false)).toBe('failing')
        expect(nextRemoteState('connected', 'waiting', true)).toBe('waiting')
        expect(nextRemoteState('waiting', 'connecting', true)).toBe('waiting')
        expect(nextRemoteState('failing', 'connecting', false)).toBe('failing')
        expect(nextRemoteState('waiting', 'connected', true)).toBe('connected')
    })

    test('main: input is refused until the host reports, again while it waits, and the state is announced once per change', () => {
        const box = sandbox()
        try {
            const changes: Array<[string, string | null]> = []
            const remote = new RemoteSessions({ dir: join(box.root, 'remote'), sshBinary: join(box.bin, 'ssh'), onState: (id, info) => changes.push([id, info?.state ?? null]) })
            expect(remote.inputRefusal('other')).toBeNull()
            remote.launchCommand(SESSION_ID, { host: 'macmini' })
            expect(remote.inputRefusal(SESSION_ID)).toMatch(/still connecting/)
            const marker = MARK('connected')
            remote.noteOutput(SESSION_ID, `${MARK('connecting')}login text${marker.slice(0, 9)}`)
            remote.noteOutput(SESSION_ID, `${marker.slice(9)}prompt`)
            expect(remote.state(SESSION_ID)).toBe('connected')
            expect(remote.inputRefusal(SESSION_ID)).toBeNull()
            remote.noteOutput(SESSION_ID, MARK('waiting'))
            expect(remote.inputRefusal(SESSION_ID)).toMatch(/reconnecting/)
            remote.noteOutput(SESSION_ID, MARK('connecting'))
            expect(remote.state(SESSION_ID)).toBe('waiting')
            remote.noteOutput(SESSION_ID, MARK('connected'))
            expect(remote.states()).toEqual({ [SESSION_ID]: 'connected' })
            remote.noteExited(SESSION_ID)
            expect(remote.state(SESSION_ID)).toBeUndefined()
            expect(changes).toEqual([[SESSION_ID, 'connecting'], [SESSION_ID, 'connected'], [SESSION_ID, 'waiting'], [SESSION_ID, 'connected'], [SESSION_ID, null]])

            // a host that never answered: failing, never 대기
            remote.launchCommand(SESSION_ID, { host: 'macmini' })
            remote.noteOutput(SESSION_ID, MARK('connecting') + MARK('waiting'))
            expect(remote.state(SESSION_ID)).toBe('failing')
            expect(remote.inputRefusal(SESSION_ID)).toMatch(/cannot reach/)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('review: two markers in one chunk end at the last one — a drop right after a reconnect is not read as connected', () => {
        const box = sandbox()
        try {
            const remote = new RemoteSessions({ dir: join(box.root, 'remote'), sshBinary: join(box.bin, 'ssh') })
            remote.launchCommand(SESSION_ID, { host: 'macmini' })
            remote.noteOutput(SESSION_ID, MARK('connected') + MARK('waiting'))
            expect(remote.state(SESSION_ID)).toBe('waiting')
            remote.noteOutput(SESSION_ID, MARK('connected') + 'prompt' + MARK('waiting'))
            expect(remote.state(SESSION_ID)).toBe('waiting')
            expect(remote.inputRefusal(SESSION_ID)).toMatch(/reconnecting/)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('review: a stored remote session with no launcher yet (or a failed launch) refuses input', () => {
        const box = sandbox()
        try {
            const remote = new RemoteSessions({ dir: join(box.root, 'remote'), sshBinary: join(box.bin, 'ssh') })
            expect(remote.inputRefusal(SESSION_ID, true)).toMatch(/still connecting/)
            expect(remote.inputRefusal(SESSION_ID, false)).toBeNull()
            expect(remote.inputRefusal(SESSION_ID)).toBeNull()
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('review: a session id that is not a plain id is refused before any launcher is written', () => {
        const box = sandbox()
        try {
            const remote = new RemoteSessions({ dir: join(box.root, 'remote'), sshBinary: join(box.bin, 'ssh') })
            expect(() => remote.launchCommand('x\nprintf INJECTED\n#', { host: 'macmini' })).toThrow(/session id/)
            expect(existsSync(join(box.root, 'remote'))).toBe(false)
            expect(() => remoteLauncherScript({ host: 'macmini' }, 'a b')).toThrow(/session id/)
            expect(remoteLauncherScript({ host: 'macmini' }, SESSION_ID)).not.toContain(SESSION_ID + ' on')
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })
})

/** Starts a fake tmux session on the sandbox host, as if someone had left it running there. */
async function startHostSession(box: Sandbox, socket: 'default' | 'climanager', name: string): Promise<() => void> {
    const args = socket === 'default' ? ['new-session', '-d', '-s', name, 'sleep 60'] : ['-L', socket, 'new-session', '-d', '-s', name, 'sleep 60']
    const child = spawn(join(box.bin, 'tmux'), args, { env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home }, stdio: 'ignore', detached: true })
    child.unref()
    await expect.poll(() => existsSync(join(box.home, '.fake-tmux', socket, name))).toBe(true)
    return () => {
        try {
            process.kill(-child.pid!, 'SIGKILL')
        } catch {
            // already gone
        }
    }
}

test.describe('T236 remote sessions — attach to a running tmux session (2nd stage ④)', () => {
    test('targets: a tmux ref is checked, and a folder or command beside it is dropped (nothing of ours runs there)', () => {
        expect(normalizeRemoteTarget({ host: 'macmini', cwd: '~/x', command: 'claude', tmux: { socket: 'default', name: 'work' } }))
            .toEqual({ host: 'macmini', tmux: { socket: 'default', name: 'work' } })
        expect(normalizeRemoteTarget({ host: 'macmini', tmux: { socket: 'default', name: 'a;rm -rf ~' } })).toBeNull()
        expect(normalizeRemoteTarget({ host: 'macmini', tmux: { socket: 'other', name: 'work' } })).toBeNull()
        expect(normalizeRemoteTarget({ host: 'macmini', tmux: 'work' })).toBeNull()
    })

    test('attaching runs no options and no new session; a gone session ends with a line; ending never kills the person\'s own tmux', async () => {
        const box = sandbox()
        const stop = await startHostSession(box, 'default', 'mine')
        try {
            writeFileSync(box.log, '')
            const { stdout } = runLauncher(box, { host: 'macmini', tmux: { socket: 'default', name: 'mine' } })
            expect(stdout).toContain('ATTACHED mine on default')
            const args = readFileSync(box.log, 'utf8')
            expect(args).not.toContain('tmux-arg new-session')
            expect(args).not.toContain('tmux-arg set-option')
            expect(args).not.toContain('tmux-arg climanager')

            const gone = runLauncher(box, { host: 'macmini', tmux: { socket: 'default', name: 'nothere' } })
            expect(gone.stdout).toContain('The tmux session nothere is not running on this host any more.')
            expect(gone.status).toBe(1)

            expect(remoteKillCommand(SESSION_ID, { host: 'macmini', tmux: { socket: 'default', name: 'mine' } })).toBeNull()
            expect(remoteKillCommand(SESSION_ID, { host: 'macmini', tmux: { socket: 'climanager', name: 'clim-0ld0ld00' } })).toContain("'=clim-0ld0ld00'")
        } finally {
            stop()
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('an orphan on our socket is adopted: attached, and ended with this session', async () => {
        const box = sandbox()
        const stop = await startHostSession(box, 'climanager', 'clim-0ld0ld00')
        try {
            const target: RemoteTarget = { host: 'macmini', tmux: { socket: 'climanager', name: 'clim-0ld0ld00' } }
            expect(runLauncher(box, target).stdout).toContain('ATTACHED clim-0ld0ld00 on climanager')
            const remote = new RemoteSessions({ dir: join(box.root, 'remote'), sshBinary: join(box.bin, 'ssh') })
            remote.end(SESSION_ID, target)
            await expect.poll(() => readFileSync(box.log, 'utf8'), { timeout: 5_000 }).toContain('killed clim-0ld0ld00')
        } finally {
            stop()
            rmSync(box.root, { recursive: true, force: true })
        }
    })
})

test.describe('T236 remote sessions — the Chat\'s copy of a host transcript (2nd stage ②)', () => {
    const CONV = '1f4e7ae0-1e7a-4f54-b912-4050c488d8c8'
    const CONV2 = '2a5f8bf1-2f8b-4065-ca23-5161d599e9d9'

    test('frames: what a login profile prints before the sentinel is skipped; a cut frame and what follows it are left out', () => {
        const head = (id: string, conv: string, size: number, offset: number, n: number): string => `@@ ${id} ${conv} ${size} ${offset} ${n}\n`
        const body = Buffer.concat([
            Buffer.from('fnm: command not found\nWelcome!\n__S__\n'),
            Buffer.from(head(SESSION_ID, CONV, 5, 0, 5)), Buffer.from('a\nb\nc'),
            Buffer.from(head('other', '-', 0, 0, 0)),
            Buffer.from(head('third', CONV2, 99, 0, 50)), Buffer.from('only part')
        ])
        const frames = parseRemoteSync(body, '__S__')
        expect(frames.map((f) => [f.sessionId, f.conversation, f.bytes.toString()])).toEqual([[SESSION_ID, CONV, 'a\nb\nc'], ['other', null, '']])
        expect(parseRemoteSync(Buffer.from('no sentinel\n'), '__S__')).toEqual([])
        // a conversation id that is not one is not trusted (it names a file here)
        expect(parseRemoteSync(Buffer.from(`__S__\n${head(SESSION_ID, '../x', 0, 0, 0)}`), '__S__')).toEqual([])
    })

    test('review: a conversation a stored session holds points at its copy before the first sync — never elsewhere', () => {
        const remote = new RemoteTranscripts({ sessions: () => [], onConversation: () => undefined, dir: '/x/copies', controlDir: '/x/cm' })
        expect(remote.fileFor(CONV)).toBeUndefined()
        remote.remember(SESSION_ID, { agent: 'claude', id: CONV })
        expect(remote.fileFor(CONV)).toBe(`/x/copies/${SESSION_ID}.jsonl`)
        remote.remember(SESSION_ID, { agent: 'claude', id: CONV2 })
        expect(remote.fileFor(CONV)).toBeUndefined()
        expect(remote.fileFor(CONV2)).toBe(`/x/copies/${SESSION_ID}.jsonl`)
        remote.forget(SESSION_ID)
        expect(remote.fileFor(CONV2)).toBeUndefined()
    })

    test('review: frames for sessions we did not ask about are skipped, not collected, and a flood stops at what was asked', () => {
        const head = (id: string, conv: string, size: number, offset: number, n: number): string => `@@ ${id} ${conv} ${size} ${offset} ${n}\n`
        const flood = head('x', '-', 0, 0, 0).repeat(100_000)
        const body = Buffer.from(`__S__\n${flood}${head(SESSION_ID, CONV, 1, 0, 1)}a${head(SESSION_ID, CONV, 1, 0, 1)}b`)
        const frames = parseRemoteSync(body, '__S__', new Set([SESSION_ID]))
        expect(frames.map((f) => [f.sessionId, f.bytes.toString()])).toEqual([[SESSION_ID, 'a']])
    })

    test('the copy follows the host: the pane\'s conversation, its growth, a rewrite, a new conversation, none', async () => {
        const box = sandbox()
        const name = remoteTmuxSessionName(SESSION_ID)
        const stop = await startHostSession(box, 'climanager', name)
        try {
            const pane = readFileSync(join(box.home, '.fake-tmux', 'climanager', name), 'utf8').trim()
            const sessions = join(box.home, '.claude', 'sessions')
            const project = join(box.home, '.claude', 'projects', '-h-proj')
            mkdirSync(sessions, { recursive: true })
            mkdirSync(project, { recursive: true })
            // as Claude Code 2.1.334 writes it (measured on the Mac mini, 2026-12-02): one line, the pid's name
            writeFileSync(join(sessions, `${pane}.json`), JSON.stringify({ pid: Number(pane), sessionId: CONV, cwd: '/h/proj', kind: 'interactive' }))
            const transcript = join(project, `${CONV}.jsonl`)
            writeFileSync(transcript, '{"n":1}\n{"n":2,"text":"한글 ✓"}\n')

            const seen: Array<string | null> = []
            const remote = new RemoteTranscripts({
                sessions: () => [{ sessionId: SESSION_ID, target: { host: 'macmini' } }],
                onConversation: (_id, conversation) => seen.push(conversation?.id ?? null),
                dir: join(box.root, 'copies'),
                controlDir: join(box.root, 'cm'),
                sshBinary: join(box.bin, 'ssh')
            })
            await remote.tick()
            expect(seen).toEqual([CONV])
            const copy = remote.fileFor(CONV)!
            expect(readFileSync(copy, 'utf8')).toBe(readFileSync(transcript, 'utf8'))
            expect(statSync(copy).mode & 0o777).toBe(0o600)

            // it grows: only the new bytes travel, the copy matches
            writeFileSync(transcript, readFileSync(transcript, 'utf8') + '{"n":3}\n')
            await remote.tick()
            expect(readFileSync(copy, 'utf8')).toBe(readFileSync(transcript, 'utf8'))
            expect(seen).toEqual([CONV])

            // rewritten shorter (a compaction on another build): starts over
            writeFileSync(transcript, '{"n":"new"}\n')
            await remote.tick()
            expect(readFileSync(copy, 'utf8')).toBe('{"n":"new"}\n')

            // /clear or /resume there: another conversation in the same pane
            writeFileSync(join(project, `${CONV2}.jsonl`), '{"second":true}\n')
            writeFileSync(join(sessions, `${pane}.json`), JSON.stringify({ pid: Number(pane), sessionId: CONV2 }))
            await remote.tick()
            expect(seen).toEqual([CONV, CONV2])
            expect(remote.fileFor(CONV)).toBeUndefined()
            expect(readFileSync(remote.fileFor(CONV2)!, 'utf8')).toBe('{"second":true}\n')

            // the agent exited: no registry under the pane
            rmSync(join(sessions, `${pane}.json`))
            await remote.tick()
            expect(seen).toEqual([CONV, CONV2, null])

            remote.forget(SESSION_ID)
            expect(existsSync(join(box.root, 'copies', `${SESSION_ID}.jsonl`))).toBe(false)
        } finally {
            stop()
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('a transcript longer than one answer arrives in pieces, each from where the last ended', async () => {
        const box = sandbox()
        const name = remoteTmuxSessionName(SESSION_ID)
        const stop = await startHostSession(box, 'climanager', name)
        try {
            const pane = readFileSync(join(box.home, '.fake-tmux', 'climanager', name), 'utf8').trim()
            mkdirSync(join(box.home, '.claude', 'sessions'), { recursive: true })
            mkdirSync(join(box.home, '.claude', 'projects', '-p'), { recursive: true })
            writeFileSync(join(box.home, '.claude', 'sessions', `${pane}.json`), `{"pid":${pane},"sessionId":"${CONV}"}`)
            writeFileSync(join(box.home, '.claude', 'projects', '-p', `${CONV}.jsonl`), '0123456789abcdefghij')
            const ask = (offset: number) => {
                const script = remoteSyncScript([{ sessionId: SESSION_ID, tmux: { socket: 'climanager', name }, known: CONV, offset }], '__S__', 8)
                const result = spawnSync(join(box.bin, 'ssh'), ['macmini', remoteSyncCommand(script)], { env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home } })
                return parseRemoteSync(result.stdout, '__S__')[0]
            }
            expect([ask(0).offset, ask(0).bytes.toString(), ask(0).size]).toEqual([0, '01234567', 20])
            expect(ask(8).bytes.toString()).toBe('89abcdef')
            expect(ask(16).bytes.toString()).toBe('ghij')
            expect(ask(20).bytes.length).toBe(0)
        } finally {
            stop()
            rmSync(box.root, { recursive: true, force: true })
        }
    })
})
