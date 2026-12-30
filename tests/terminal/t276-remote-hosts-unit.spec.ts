import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
    MAX_REMOTE_HOSTS,
    checkRemoteHostInput,
    findRemoteHost,
    importableSshAliases,
    readRemoteHosts,
    remoteHostDestination,
    resolveNewSessionHost,
    type RemoteHost
} from '../../src/shared/remoteHosts'
import { isValidRemoteHost, normalizeRemoteTarget, parseSshUri, remoteHostLabel, remoteLauncherScript, remoteTmuxSessionName, shQuote } from '../../src/shared/remoteSession'
import { REMOTE_HOSTS_KEY, RemoteHostStore } from '../../src/main/RemoteHostStore'
import { CHECK_SENTINEL, checkRemoteHost, parseRemoteHostCheck } from '../../src/main/RemoteHostCheck'
import { RemoteSessions } from '../../src/main/RemoteSessions'
import { sandbox } from './fixtures/fake-ssh-host'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'

/**
 * T276 — Settings › Remote hosts, without Electron (decision 0021): how a target becomes an ssh destination and
 * what it refuses, the stored list, lookups and the «off stops new sessions» rule, the Check against a fake host
 * (and that nothing but `loggedIn`/`authMethod` leaves it), and a port reaching every ssh the app runs.
 */

const SESSION_ID = 'a1b2c3d4-0000-4000-8000-000000000266'

function memoryStore(initial: Record<string, unknown> = {}): { get(key: string): unknown; set(key: string, value: unknown): void; data: Record<string, unknown> } {
    const data = { ...initial }
    return { data, get: (key) => data[key], set: (key, value) => { data[key] = JSON.parse(JSON.stringify(value)) } }
}

const entry = (over: Partial<RemoteHost> & Pick<RemoteHost, 'id' | 'name' | 'target'>): RemoteHost => ({ enabled: true, createdAt: 1, ...over })

test.describe('T276 remote hosts — targets', () => {
    test('a target becomes the ssh destination: aliases as they are, a port as ssh:// URI', () => {
        const cases: Array<[string, string]> = [
            ['macmini', 'macmini'],
            ['  macmini-company ', 'macmini-company'],
            ['bob@host.local', 'bob@host.local'],
            ['100.67.134.61', '100.67.134.61'],
            ['host.local:2222', 'ssh://host.local:2222'],
            ['bob@10.0.0.5:22', 'ssh://bob@10.0.0.5:22'],
            ['jeong_g@macmini-1:65535', 'ssh://jeong_g@macmini-1:65535'],
            ['ssh://bob@host:2200', 'ssh://bob@host:2200']
        ]
        for (const [input, expected] of cases) expect(remoteHostDestination(input), input).toBe(expected)
    })

    test('each part is checked: no option-looking names, no shell characters, ports 1–65535', () => {
        const bad = [
            '', '   ', '-oProxyCommand=touch x', 'host:0', 'host:65536', 'host:022', 'host:22a', 'host:', ':22',
            '-u@host:22', 'u@-host:22', 'u@h@x:22', 'a b', 'h;rm -rf ~', '$(id):22', 'host:22;id', 'u@host:22 -oX',
            'ssh://-oProxyCommand=x:22', 'ssh://host', 'ssh://host:22/path', 'ssh://u@h:99999', '`id`', 'h\nx', 'x'.repeat(256)
        ]
        for (const value of bad) expect(remoteHostDestination(value), JSON.stringify(value)).toBeNull()
        expect(remoteHostDestination(42)).toBeNull()
    })

    test('isValidRemoteHost takes the URI form and nothing else new; labels read the host out of it', () => {
        expect(isValidRemoteHost('ssh://bob@host:2222')).toBe(true)
        expect(isValidRemoteHost('ssh://host:22')).toBe(true)
        for (const bad of ['ssh://host', 'ssh://-o:22', 'ssh://h:0', 'ssh://h:22/x', 'ssh:/h:22', 'host:22', 'ssh://a b:22']) {
            expect(isValidRemoteHost(bad), bad).toBe(false)
        }
        expect(parseSshUri('ssh://bob@host:2222')).toEqual({ user: 'bob', host: 'host', port: 2222 })
        expect(remoteHostLabel('ssh://bob@macmini-1:2222')).toBe('macmini-1')
        expect(remoteHostLabel('bob@macmini')).toBe('macmini')
        // a session target keeps the entry's id only as a note
        expect(normalizeRemoteTarget({ host: 'ssh://bob@h:2222', hostId: 'h-1' })).toEqual({ host: 'ssh://bob@h:2222', hostId: 'h-1' })
        expect(normalizeRemoteTarget({ host: 'macmini', hostId: 'bad id;' })).toEqual({ host: 'macmini' })
    })
})

test.describe('T276 remote hosts — the list', () => {
    test('add, edit, turn off, delete; names unique ignoring case; folder cleared by an empty one', () => {
        const store = memoryStore()
        const changes: number[] = []
        const hosts = new RemoteHostStore(store, (list) => changes.push(list.length))
        const added = hosts.add({ name: '  Mac   mini ', target: 'macmini', defaultCwd: '~/work' }, 100)
        expect(added).toMatchObject({ ok: true, host: { name: 'Mac mini', target: 'macmini', defaultCwd: '~/work', enabled: true, createdAt: 100 } })
        const id = added.ok ? added.host.id : ''
        expect(hosts.add({ name: 'mac MINI', target: 'spark' })).toEqual({ ok: false, error: 'name_taken' })
        expect(hosts.add({ name: 'Spark', target: '-oProxyCommand=x' })).toEqual({ ok: false, error: 'bad_target' })
        expect(hosts.add({ name: '', target: 'spark' })).toEqual({ ok: false, error: 'bad_name' })
        expect(hosts.add({ name: 'Spark', target: 'spark', defaultCwd: 'a\nb' })).toEqual({ ok: false, error: 'bad_cwd' })

        // an edit keeps what it does not name; turning off is an edit
        expect(hosts.update(id, { enabled: false }, 200)).toMatchObject({ ok: true, host: { name: 'Mac mini', target: 'macmini', defaultCwd: '~/work', enabled: false, updatedAt: 200, createdAt: 100 } })
        expect(hosts.update(id, { target: 'bob@macmini:2222', defaultCwd: '' })).toMatchObject({ ok: true, host: { target: 'bob@macmini:2222' } })
        expect(hosts.list()[0].defaultCwd).toBeUndefined()
        // its own name is not «taken»
        expect(hosts.update(id, { name: 'MAC MINI' })).toMatchObject({ ok: true })
        expect(hosts.update('nope', { name: 'x' })).toEqual({ ok: false, error: 'not_found' })

        expect(hosts.remove(id)).toBe(true)
        expect(hosts.remove(id)).toBe(false)
        expect(hosts.list()).toEqual([])
        expect(changes).toEqual([1, 1, 1, 1, 0])
    })

    test('at most 50; the stored list is read defensively', () => {
        const store = memoryStore()
        const hosts = new RemoteHostStore(store)
        for (let i = 0; i < MAX_REMOTE_HOSTS; i++) expect(hosts.add({ name: `h${i}`, target: `h${i}` }).ok).toBe(true)
        expect(hosts.add({ name: 'one more', target: 'more' })).toEqual({ ok: false, error: 'too_many' })

        const read = readRemoteHosts([
            { id: 'ok-1', name: 'A', target: 'a', enabled: false, createdAt: 5 },
            { id: 'ok-1', name: 'dup', target: 'b' },
            { id: 'bad id', name: 'B', target: 'b' },
            { id: 'ok-2', name: 'C', target: '-oProxyCommand=x' },
            { id: 'ok-3', name: '', target: 'c' },
            { id: 'ok-4', name: 'D', target: 'd:2222', defaultCwd: 'x\ny' },
            'junk', null
        ])
        expect(read).toEqual([
            { id: 'ok-1', name: 'A', target: 'a', enabled: false, createdAt: 5 },
            { id: 'ok-4', name: 'D', target: 'd:2222', enabled: true, createdAt: 0 }
        ])
        expect(readRemoteHosts({})).toEqual([])
        expect(new RemoteHostStore(memoryStore({ [REMOTE_HOSTS_KEY]: 'nonsense' })).list()).toEqual([])
    })

    test('lookups: id, then name, then target or destination; off refuses, a raw destination in no entry passes', () => {
        const list = [
            entry({ id: 'h-1', name: 'Mac mini', target: 'bob@macmini:2222', defaultCwd: '~/w' }),
            entry({ id: 'h-2', name: 'spark', target: 'spark-ts', enabled: false }),
            entry({ id: 'h-3', name: 'h-1', target: 'other' })
        ]
        expect(findRemoteHost(list, 'h-1')?.id).toBe('h-1')
        expect(findRemoteHost(list, 'mac MINI')?.id).toBe('h-1')
        expect(findRemoteHost(list, 'ssh://bob@macmini:2222')?.id).toBe('h-1')
        expect(findRemoteHost(list, 'spark-ts')?.id).toBe('h-2')
        expect(findRemoteHost(list, 'nothing')).toBeUndefined()

        expect(resolveNewSessionHost(list, { hostId: 'h-1' })).toEqual({ ok: true, host: 'ssh://bob@macmini:2222', hostId: 'h-1', defaultCwd: '~/w' })
        expect(resolveNewSessionHost(list, { host: 'Mac mini' })).toMatchObject({ ok: true, host: 'ssh://bob@macmini:2222' })
        // off: by id, by name, by its target, by its destination
        for (const request of [{ hostId: 'h-2' }, { host: 'spark' }, { host: 'spark-ts' }, { host: ' spark-ts ' }]) {
            expect(resolveNewSessionHost(list, request), JSON.stringify(request)).toEqual({ ok: false, error: 'host_disabled' })
        }
        expect(resolveNewSessionHost(list, { hostId: 'gone' })).toEqual({ ok: false, error: 'unknown_host' })
        // v1.43.0 callers: an alias in no entry still opens (the list is not an allow-list)
        expect(resolveNewSessionHost(list, { host: 'macmini-company' })).toEqual({ ok: true, host: 'macmini-company' })
        expect(resolveNewSessionHost([], { host: 'macmini' })).toEqual({ ok: true, host: 'macmini' })

        expect(importableSshAliases(['spark-ts', 'macmini', 'ssh://bob@macmini:2222', 'gcp'], list)).toEqual(['macmini', 'gcp'])
        expect(checkRemoteHostInput({ name: 'x', target: 'y' }, list)).toMatchObject({ ok: true, fields: { enabled: true } })
    })
})

test.describe('T276 remote hosts — Check', () => {
    test('the answer is read after the sentinel; only the fields we ask for come back', () => {
        const parsed = parseRemoteHostCheck(['Welcome to the host', 'tmux=fake', CHECK_SENTINEL, 'tmux=tmux 3.8', 'claude=2.1.335 (Claude Code)', 'codex=-',
            'claudeLogin=true', 'claudeAuth=claude.ai', 'email=someone@example.com', 'tmux=second'].join('\n'))
        expect(parsed).toEqual({ tmux: 'tmux 3.8', claude: '2.1.335 (Claude Code)', codex: null, claudeLogin: 'logged-in', claudeAuthMethod: 'claude.ai' })
        expect(parseRemoteHostCheck('no sentinel here')).toBeNull()
        expect(parseRemoteHostCheck(`${CHECK_SENTINEL}\nclaudeLogin=maybe\nclaudeAuth=a b\ntmux=\x1b[31mred\x1b[0m`)).toEqual({ tmux: '[31mred[0m', claude: undefined, codex: undefined, claudeLogin: 'unknown' })
    })

    test('against a fake host: versions, Claude logged out, no email, BatchMode, the port in the destination', async () => {
        const box = sandbox({ tmux: false })
        try {
            // the host's programs: tmux, claude (logged out, as over ssh) — no codex
            writeFileSync(join(box.bin, 'tmux'), '#!/bin/sh\n[ "$1" = "-V" ] && echo "tmux 3.8"\n')
            writeFileSync(join(box.bin, 'claude'), [
                '#!/bin/sh',
                'case "$1" in',
                '  --version) echo "2.1.335 (Claude Code)" ;;',
                // the real output carries the account's email: it must not leave the host
                `  auth) printf '{\\n  "loggedIn": false,\\n  "authMethod": "none",\\n  "email": "person@example.com",\\n  "orgId": "org-secret"\\n}\\n'; exit 1 ;;`,
                'esac'
            ].join('\n'))
            chmodSync(join(box.bin, 'tmux'), 0o755)
            chmodSync(join(box.bin, 'claude'), 0o755)
            // the ssh argv, then the fake ssh
            const argv = join(box.root, 'argv.txt')
            const wrapper = join(box.root, 'ssh-wrapper')
            writeFileSync(wrapper, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> ${shQuote(argv)}; done\nexec ${shQuote(join(box.bin, 'ssh'))} "$@"\n`)
            chmodSync(wrapper, 0o755)

            const result = await checkRemoteHost('ssh://bob@fakehost:2222', { sshBinary: wrapper })
            expect(result).toMatchObject({ connected: true, tmux: 'tmux 3.8', claude: '2.1.335 (Claude Code)', codex: null, claudeLogin: 'logged-out', claudeAuthMethod: 'none' })
            expect(JSON.stringify(result)).not.toContain('example.com')
            expect(JSON.stringify(result)).not.toContain('org-secret')
            const args = readFileSync(argv, 'utf8').split('\n')
            expect(args.slice(0, 5)).toEqual(['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'ssh://bob@fakehost:2222'])
            expect(args).not.toContain('-t')

            // ssh's last line, when it says something; its own words otherwise
            writeFileSync(wrapper, '#!/bin/sh\necho "debug1: x" >&2\necho "bob@fakehost: Permission denied (publickey)." >&2\nexit 255\n')
            expect(await checkRemoteHost('fakehost', { sshBinary: wrapper })).toMatchObject({ connected: false, reason: 'permission-denied', error: 'SSH could not sign in with a key. Check the user and key in Terminal.' })
            writeFileSync(wrapper, '#!/bin/sh\necho "debug1: ignored" >&2\necho "Bad configuration option: token=fixture" >&2\nexit 255\n')
            expect(await checkRemoteHost('fakehost', { sshBinary: wrapper })).toMatchObject({ connected: false, error: 'Bad configuration option: token=[REDACTED]' })
            writeFileSync(wrapper, '#!/bin/sh\necho "Connection refused" >&2\nexit 1\n')
            const shellFailed = await checkRemoteHost('fakehost', { sshBinary: wrapper })
            expect(shellFailed.error).toBe('Connection refused')
            expect(shellFailed).not.toHaveProperty('reason')
            writeFileSync(join(box.root, 'fail-hosts'), 'down-host\n')
            expect(await checkRemoteHost('down-host', { sshBinary: join(box.bin, 'ssh') })).toMatchObject({ connected: false, error: 'ssh could not connect.' })
            // a host that never answers ends at the timeout, not later
            writeFileSync(join(box.root, 'ssh-hold'), '')
            const held = await checkRemoteHost('fakehost', { sshBinary: join(box.bin, 'ssh'), timeoutMs: 1000 })
            expect(held).toMatchObject({ connected: false, error: 'No answer within 1 s.' })
            expect(held.tookMs).toBeLessThan(3000)
            rmSync(join(box.root, 'ssh-hold'))
            // a bad destination never reaches ssh
            expect(await checkRemoteHost('-oProxyCommand=touch x', { sshBinary: wrapper })).toMatchObject({ connected: false, error: 'Not a valid ssh destination.' })
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })
})

test.describe('T276 remote hosts — Check: CLI Manager there (decision 0024)', () => {
    test('the CLI Manager lines are read only for the words the bridge probe prints', () => {
        const at = (lines: string[]) => parseRemoteHostCheck([CHECK_SENTINEL, ...lines, 'tmux=-'].join('\n'))
        expect(at(['cliManager=1.49.0', 'cliManagerSessions=ok'])).toMatchObject({ cliManager: '1.49.0', cliManagerSessions: 'ok' })
        expect(at(['cliManager=1.49.0', 'cliManagerSessions=no-daemon'])).toMatchObject({ cliManagerSessions: 'no-daemon' })
        // an app too old to probe prints nothing; a host's stray word is not taken as a state
        expect(at(['cliManager=1.48.0', 'cliManagerSessions='])).toMatchObject({ cliManager: '1.48.0', cliManagerSessions: 'unknown' })
        expect(at(['cliManager=1.49.0', 'cliManagerSessions=everything fine'])).toMatchObject({ cliManagerSessions: 'unknown' })
        expect(at(['cliManager=-'])).toEqual({ cliManager: null, tmux: null, claude: undefined, codex: undefined, claudeLogin: 'unknown' })
        // an older app's Check said nothing about it
        expect(at([])).not.toHaveProperty('cliManager')
    })

    test('against a fake host: the app\'s version and its bridge probe, run with --probe and no stdin', async () => {
        const box = sandbox({ tmux: false })
        const product = 'T276 Product'
        try {
            const result = await checkRemoteHost('fakehost', { sshBinary: join(box.bin, 'ssh'), productName: product })
            expect(result).toMatchObject({ connected: true, cliManager: null })

            const app = join(box.home, 'Applications', `${product}.app`, 'Contents')
            mkdirSync(join(app, 'MacOS'), { recursive: true })
            writeFileSync(join(app, 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>1.49.0</string></dict></plist>\n')
            const seen = join(box.root, 'probe-args.txt')
            writeFileSync(join(app, 'MacOS', product), `#!/bin/sh\nprintf '%s\\n' "$ELECTRON_RUN_AS_NODE" "$@" > ${shQuote(seen)}\ncat >/dev/null\necho no-daemon\necho second-line\n`)
            chmodSync(join(app, 'MacOS', product), 0o755)
            const found = await checkRemoteHost('fakehost', { sshBinary: join(box.bin, 'ssh'), productName: product })
            expect(found).toMatchObject({ connected: true, cliManager: '1.49.0', cliManagerSessions: 'no-daemon' })
            const args = readFileSync(seen, 'utf8').trim().split('\n')
            expect(args[0]).toBe('1')
            expect(args[1]).toMatch(/T276 Product\.app\/Contents\/Resources\/app\.asar\/out\/main\/ptyDaemonBridge\.js$/)
            expect(args.slice(2)).toEqual(['--app-name', product, '--probe'])
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })
})

test.describe('T276 remote hosts — Check timeout', () => {
    test('a timed-out Check ends ssh and what ssh started (a ProxyCommand helper), not ssh alone', async () => {
        const box = sandbox({ tmux: false })
        try {
            const helperPid = join(box.root, 'helper.pid')
            const slowSsh = join(box.root, 'slow-ssh')
            // an ssh whose proxy helper never answers: the helper is its child, as ssh's ProxyCommand is
            writeFileSync(slowSsh, `#!/bin/sh\n[ "$1" = --ready ] && exit 0\nsleep 60 &\necho $! > ${shQuote(helperPid)}\nsleep 60\n`)
            chmodSync(slowSsh, 0o755)
            // macOS checks a new program the first time it runs (330-630 ms here, 7 ms after that)
            execFileSync(slowSsh, ['--ready'])
            const result = await checkRemoteHost('slowhost', { sshBinary: slowSsh, timeoutMs: 800 })
            expect(result).toMatchObject({ connected: false, error: 'No answer within 1 s.' })
            const pid = Number(readFileSync(helperPid, 'utf8').trim())
            expect(pid).toBeGreaterThan(0)
            const alive = (): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
            await expect.poll(alive, { timeout: 5_000 }).toBe(false)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })
})

test.describe('T276 remote hosts — a port reaches every ssh', () => {
    test('the launcher, the tmux list and the kill all pass the ssh:// destination', async () => {
        const box = sandbox()
        try {
            const destination = remoteHostDestination('bob@fakehost:2222')!
            expect(remoteLauncherScript({ host: destination }, SESSION_ID)).toContain(`-o ServerAliveCountMax=3 ${shQuote(destination)} `)

            const dir = join(box.root, 'remote')
            const remote = new RemoteSessions({ dir, sshBinary: join(box.bin, 'ssh'), sshConfigPath: join(box.root, 'none') })
            const line = remote.launchCommand(SESSION_ID, { host: destination, command: 'claude' })
            expect(line).toContain(`${SESSION_ID}.sh`)
            expect(readFileSync(join(dir, `${SESSION_ID}.sh`), 'utf8')).toContain(shQuote(destination))

            await remote.listTmuxSessions(destination, [])
            expect(readFileSync(box.log, 'utf8')).toContain(`ssh ${destination}`)

            writeFileSync(box.log, '')
            remote.end(SESSION_ID, { host: destination })
            await expect.poll(() => readFileSync(box.log, 'utf8'), { timeout: 5_000 }).toContain(`killed ${remoteTmuxSessionName(SESSION_ID)}`)
            expect(readFileSync(box.log, 'utf8')).toContain(`ssh ${destination}`)
            expect(existsSync(join(dir, `${SESSION_ID}.sh`))).toBe(false)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })
})

/**
 * Opt-in: `REAL_REMOTE_HOST=<ssh alias>` (and `REAL_REMOTE_URI=ssh://user@host:22` for the port form) runs the
 * Check against a real machine with this Mac's ssh (passed against the Mac mini, 2026-12-03).
 */
test.describe('T276 remote hosts — the Control API names the right reason', () => {
    // merge-145 review (17ddf512): an entry that is on but whose target no longer reads as an ssh destination
    // (a hand-edited config.json) was answered «turned off in Settings», which is the wrong fix to send a caller to
    const service = (hosts: RemoteHost[]): ControlApiService => {
        const data: Record<string, unknown> = { workspaces: [] }
        const quiet = new Proxy({}, { get: () => () => false })
        return new ControlApiService({
            store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) },
            terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
            mirror: quiet,
            broadcast: () => {},
            hookStatus: () => null,
            relations: quiet,
            sessionFolders: { list: () => [] },
            inbox: quiet,
            checklists: quiet,
            remoteHosts: () => hosts
        } as unknown as ControlApiDeps)
    }
    const entry = (target: string, enabled: boolean): RemoteHost => ({ id: 'h1', name: 'Mini', target, enabled, createdAt: 0 })
    const refusal = async (svc: ControlApiService, host: string): Promise<{ status: number; code: string; message: string }> => {
        try {
            await svc.openSession({ path: '/tmp', host } as never)
        } catch (error) {
            const e = error as { status: number; code: string; message: string }
            return { status: e.status, code: e.code, message: e.message }
        }
        throw new Error('openSession did not refuse')
    }

    test('an entry that is on with a broken target is 400 bad_remote, not «turned off»', async () => {
        const broken = await refusal(service([entry('-oProxyCommand=x', true)]), 'Mini')
        expect(broken.status).toBe(400)
        expect(broken.code).toBe('bad_remote')
        expect(broken.message).toContain('not an ssh destination')
        expect(broken.message).not.toContain('turned off')
    })

    test('an entry that is off is still 409 host_disabled', async () => {
        const off = await refusal(service([entry('fakehost', false)]), 'Mini')
        expect(off.status).toBe(409)
        expect(off.code).toBe('host_disabled')
    })
})

test.describe('T276 remote hosts — a real host', () => {
    test.skip(!process.env.REAL_REMOTE_HOST, 'set REAL_REMOTE_HOST=<ssh alias>')
    test('Check reaches the host and reports tmux, claude and the login', async () => {
        test.setTimeout(90_000)
        for (const destination of [process.env.REAL_REMOTE_HOST!, ...(process.env.REAL_REMOTE_URI ? [process.env.REAL_REMOTE_URI] : [])]) {
            const result = await checkRemoteHost(destination)
            console.log(`[T276 real] ${destination.replace(/^.*@/, '…@')}`, JSON.stringify(result))
            expect(result.connected, destination).toBe(true)
            expect(result.tmux).toMatch(/^tmux /)
            expect(['logged-in', 'logged-out', 'unknown']).toContain(result.claudeLogin)
            expect(JSON.stringify(result)).not.toMatch(/"email"|@[a-z0-9-]+\.[a-z]{2,}/i)
        }
    })
})
