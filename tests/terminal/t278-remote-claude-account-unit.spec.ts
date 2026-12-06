import { test, expect } from '@playwright/test'
import { spawn, spawnSync } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { checkRemoteHostInput, readRemoteHosts, resolveNewSessionHost, type RemoteHost } from '../../src/shared/remoteHosts'
import {
    REMOTE_CLAUDE_TOKEN_DIR,
    normalizeRemoteTarget,
    remoteClaudeAccountLines,
    remoteInnerScript,
    shQuote,
    type RemoteTarget
} from '../../src/shared/remoteSession'
import { CHECK_MAX_TOKENS, CHECK_SENTINEL, checkRemoteHost, parseRemoteHostCheck } from '../../src/main/RemoteHostCheck'
import { RemoteSessions } from '../../src/main/RemoteSessions'
import { aswapActiveAlias, chooseRemoteClaudeAccount } from '../../src/main/remoteClaudeAccount'
import { runAgentSwapInLoginShell } from '../../src/main/phone/phoneUsage'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/**
 * T278 — a remote host's Claude account (decision 0021), without Electron: the entry's choice (none · follow
 * aswap · one name) and its checks, `aswap status --json` read for the active alias only, the account decided
 * once per new session, and on a fake host that the token is read inside the pane — it reaches the agent's
 * environment (a compound command and the shell after it too) and is in no launcher, argv or log. The Check
 * lists the host's tokens by name with each one's login. `REAL_REMOTE_HOST=<alias>` runs the token lines
 * against a real host (Mac mini, 2026-12-03).
 */

const SESSION_ID = 'a1b2c3d4-0000-4000-8000-000000000275'
/** A made-up token, put together at run time (the secret scan reads test files too). */
const fakeToken = (): string => ['sk', 'ant', 'oat01', 'T278', randomBytes(16).toString('hex')].join('-')
const sha = (value: string): string => createHash('sha256').update(value).digest('hex')

const entry = (over: Partial<RemoteHost> & Pick<RemoteHost, 'id' | 'name' | 'target'>): RemoteHost => ({ enabled: true, createdAt: 1, ...over })

/** `aswap status --json` as agent-swap 0.x prints it (schema 1), with a made-up account. */
const statusJson = (alias: unknown): string => JSON.stringify({
    schemaVersion: 1,
    active: { number: 3, alias, email: 'someone@example.com', managed: true, usage: { fiveHour: { usedPercent: 12 } } },
    totalManagedAccounts: 3
})

test.describe('T278 Claude account — the host entry', () => {
    test('none · follow aswap · one name; a bad name is refused; an edit keeps it unless changed', () => {
        const ok = (input: object) => checkRemoteHostInput({ name: 'Mini', target: 'macmini', ...input }, [])
        expect(ok({})).toMatchObject({ ok: true, fields: { name: 'Mini' } })
        expect((ok({}) as { fields: object }).fields).not.toHaveProperty('claudeAccount')
        expect((ok({ claudeAccount: { mode: 'none' } }) as { fields: object }).fields).not.toHaveProperty('claudeAccount')
        expect(ok({ claudeAccount: { mode: 'aswap' } })).toMatchObject({ ok: true, fields: { claudeAccount: { mode: 'aswap' } } })
        expect(ok({ claudeAccount: { mode: 'fixed', name: 'work_2-b' } })).toMatchObject({ ok: true, fields: { claudeAccount: { mode: 'fixed', name: 'work_2-b' } } })
        for (const bad of [{ mode: 'fixed', name: 'a;b' }, { mode: 'fixed', name: '$(id)' }, { mode: 'fixed', name: '' }, { mode: 'fixed', name: 'a'.repeat(65) },
            { mode: 'fixed', name: '../x' }, { mode: 'other' }, 'aswap', 3]) {
            expect(ok({ claudeAccount: bad }), JSON.stringify(bad)).toEqual({ ok: false, error: 'bad_account' })
        }
        const current = entry({ id: 'h1', name: 'Mini', target: 'macmini', claudeAccount: { mode: 'fixed', name: 'work' } })
        expect(checkRemoteHostInput({ enabled: false }, [current], current)).toMatchObject({ ok: true, fields: { claudeAccount: { mode: 'fixed', name: 'work' } } })
        expect((checkRemoteHostInput({ claudeAccount: { mode: 'none' } }, [current], current) as { fields: object }).fields).not.toHaveProperty('claudeAccount')
    })

    test('the stored list reads the choice defensively; the new-session lookup hands it on', () => {
        const hosts = readRemoteHosts([
            { id: 'a', name: 'A', target: 'macmini', claudeAccount: { mode: 'aswap' } },
            { id: 'b', name: 'B', target: 'b', claudeAccount: { mode: 'fixed', name: 'x;rm' } },
            { id: 'c', name: 'C', target: 'c', claudeAccount: { mode: 'fixed', name: 'work' } }
        ])
        expect(hosts.map((host) => host.claudeAccount)).toEqual([{ mode: 'aswap' }, undefined, { mode: 'fixed', name: 'work' }])
        expect(resolveNewSessionHost(hosts, { hostId: 'a' })).toMatchObject({ ok: true, claudeAccount: { mode: 'aswap' } })
        expect(resolveNewSessionHost(hosts, { host: 'C' })).toMatchObject({ ok: true, claudeAccount: { mode: 'fixed', name: 'work' } })
        // an unlisted destination has no entry, so no account
        expect(resolveNewSessionHost(hosts, { host: 'elsewhere' })).toEqual({ ok: true, host: 'elsewhere' })
    })

    test("a session's stored account is read defensively; attaching drops it", () => {
        expect(normalizeRemoteTarget({ host: 'macmini', claudeAccount: { via: 'aswap', name: 'solhun' } })?.claudeAccount).toEqual({ via: 'aswap', name: 'solhun' })
        expect(normalizeRemoteTarget({ host: 'macmini', claudeAccount: { via: 'fixed', name: 'a"; touch /tmp/x; "' } })?.claudeAccount).toEqual({ via: 'fixed' })
        expect(normalizeRemoteTarget({ host: 'macmini', claudeAccount: { via: 'aswap', note: 'aswap_missing' } })?.claudeAccount).toEqual({ via: 'aswap', note: 'aswap_missing' })
        expect(normalizeRemoteTarget({ host: 'macmini', claudeAccount: { via: 'aswap', note: 'made up' } })?.claudeAccount).toEqual({ via: 'aswap' })
        expect(normalizeRemoteTarget({ host: 'macmini', claudeAccount: { via: 'other', name: 'work' } })).not.toHaveProperty('claudeAccount')
        expect(normalizeRemoteTarget({ host: 'macmini', tmux: { socket: 'default', name: 'main' }, claudeAccount: { via: 'fixed', name: 'work' } })).not.toHaveProperty('claudeAccount')
    })
})

test.describe('T278 Claude account — follow aswap', () => {
    test("only the active alias is read from `aswap status --json`; the list's shape and odd answers give none", () => {
        expect(aswapActiveAlias(statusJson('solhun'))).toBe('solhun')
        expect(aswapActiveAlias(statusJson('a b'))).toBeNull()
        expect(aswapActiveAlias(statusJson(null))).toBeNull()
        expect(aswapActiveAlias(JSON.stringify({ schemaVersion: 2, active: { alias: 'solhun' } }))).toBeNull()
        // `aswap list --json` (what the phone reads) has no `active` — a fake that answers list to status gives none
        expect(aswapActiveAlias(JSON.stringify({ schemaVersion: 1, activeAccountNumber: 3, accounts: [{ alias: 'solhun', active: true }] }))).toBeNull()
        expect(aswapActiveAlias('aswap: command not found')).toBeNull()
    })

    test('decided once: a fixed name as is; aswap active alias; missing, failing or nameless aswap starts without one', async () => {
        const never = () => Promise.reject(new Error('not asked'))
        expect(await chooseRemoteClaudeAccount(undefined, never)).toBeUndefined()
        expect(await chooseRemoteClaudeAccount({ mode: 'fixed', name: 'work' }, never)).toEqual({ via: 'fixed', name: 'work' })
        expect(await chooseRemoteClaudeAccount({ mode: 'aswap' }, async () => statusJson('personal'))).toEqual({ via: 'aswap', name: 'personal' })
        const missing = Object.assign(new Error('exit 127'), { code: 127 })
        expect(await chooseRemoteClaudeAccount({ mode: 'aswap' }, () => Promise.reject(missing))).toEqual({ via: 'aswap', note: 'aswap_missing' })
        const killed = Object.assign(new Error('timed out'), { killed: true, signal: 'SIGKILL' })
        expect(await chooseRemoteClaudeAccount({ mode: 'aswap' }, () => Promise.reject(killed))).toEqual({ via: 'aswap', note: 'aswap_failed' })
        expect(await chooseRemoteClaudeAccount({ mode: 'aswap' }, async () => '{}')).toEqual({ via: 'aswap', note: 'no_active_alias' })
    })

    test('the real command line in a real login sh: `aswap status --json`; none on PATH is exit 127', async () => {
        const home = mkdtempSync(join(tmpdir(), 't278-home-'))
        const bin = join(home, 'bin')
        mkdirSync(bin)
        const saved = { PATH: process.env.PATH, HOME: process.env.HOME, ENV: process.env.ENV }
        try {
            process.env.HOME = home
            delete process.env.ENV
            process.env.PATH = `/usr/bin:/bin:${bin}`
            const run = runAgentSwapInLoginShell('/bin/sh', undefined, 'status')
            await expect(run()).rejects.toMatchObject({ code: 127 })
            writeFileSync(join(bin, 'aswap'), `#!/bin/sh\n[ "$1 $2" = "status --json" ] || exit 3\ncat <<'JSON'\n${statusJson('work')}\nJSON\n`, { mode: 0o755 })
            expect(await chooseRemoteClaudeAccount({ mode: 'aswap' }, run)).toEqual({ via: 'aswap', name: 'work' })
            // the phone's call is unchanged
            await expect(runAgentSwapInLoginShell('/bin/sh')()).rejects.toMatchObject({ code: 3 })
        } finally {
            process.env.PATH = saved.PATH
            process.env.HOME = saved.HOME
            if (saved.ENV !== undefined) process.env.ENV = saved.ENV
            rmSync(home, { recursive: true, force: true })
        }
    })
})

/** Puts a token file on the fake host, mode 600, as `claude setup-token` and the guide say. */
function putToken(box: Sandbox, name: string, value: string): void {
    const dir = join(box.home, REMOTE_CLAUDE_TOKEN_DIR)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, `token-${name}`), `${value}\n`, { mode: 0o600 })
}

/**
 * Starts a session's launcher on the fake host the way the terminal does (`exec /bin/sh <launcher>`), types
 * `lines` into the shell left after the command, and waits for it to end.
 */
async function runLauncher(box: Sandbox, target: RemoteTarget, lines: string[]): Promise<{ launcher: string; output: string }> {
    const dir = join(box.root, 'remote')
    const remote = new RemoteSessions({ dir, sshBinary: join(box.bin, 'ssh'), sshConfigPath: join(box.root, 'none') })
    remote.launchCommand(SESSION_ID, target)
    const launcherPath = join(dir, `${SESSION_ID}.sh`)
    const env = { ...process.env }
    delete env.CLAUDE_CODE_OAUTH_TOKEN
    const child = spawn('/bin/sh', [launcherPath], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString('utf8') })
    child.stdin.end(lines.map((line) => `${line}\n`).join('') + 'exit\n')
    const code = await new Promise<number | null>((resolve) => {
        const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(null) }, 15_000)
        child.on('close', (exit) => { clearTimeout(timer); resolve(exit) })
    })
    expect(code, output).toBe(0)
    return { launcher: readFileSync(launcherPath, 'utf8'), output }
}

test.describe('T278 Claude account — the token is read on the host, inside the pane', () => {
    test('it reaches the agent (a compound command and the shell after it too) and is in no launcher, argv or log', async () => {
        const box = sandbox()
        try {
            const token = fakeToken()
            putToken(box, 'work', token)
            putToken(box, 'personal', fakeToken())
            const seen = join(box.home, 'seen')
            // what the agent would see: a hash of the variable, in the command and in a child after `&&`
            const record = (file: string): string => `printf '%s' "$CLAUDE_CODE_OAUTH_TOKEN" | shasum -a 256 | cut -c1-64 > ${shQuote(file)}`
            const target: RemoteTarget = { host: 'fakehost', command: `true && sh -c ${shQuote(record(seen))}`, claudeAccount: { via: 'aswap', name: 'work' } }
            const { launcher, output } = await runLauncher(box, target, [record(join(box.home, 'after'))])
            expect(readFileSync(seen, 'utf8').trim()).toBe(sha(token))
            expect(readFileSync(join(box.home, 'after'), 'utf8').trim()).toBe(sha(token))
            const log = readFileSync(box.log, 'utf8')
            // the pane's command is tmux's own argument: the file is named there, its value never is
            expect(log).toContain('tmux-arg new-session')
            expect(log).toContain(`token-work`)
            for (const where of [launcher, log, output, JSON.stringify(target)]) expect(where).not.toContain(token)
            expect(launcher).not.toContain('personal')
            // the outer script (before tmux) never reads it: tmux's server environment stays clean for later sessions
            const inner = remoteInnerScript(target, SESSION_ID)
            const beforeTmux = inner.slice(0, inner.indexOf('exec tmux'))
            expect(beforeTmux).not.toContain('CLAUDE_CODE_OAUTH_TOKEN')
            expect(remoteClaudeAccountLines(target.claudeAccount).join('\n')).toContain('export CLAUDE_CODE_OAUTH_TOKEN="$(cat "$HOME"/.config/climanager-tokens/token-work)"')
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('no file on the host, or no account chosen: a line in the pane, the session starts without one', async () => {
        const box = sandbox()
        try {
            const probe = (file: string): string => `printf '%s' "\${CLAUDE_CODE_OAUTH_TOKEN-unset}" > ${shQuote(file)}`
            const missing = await runLauncher(box, { host: 'fakehost', command: probe(join(box.home, 'm')), claudeAccount: { via: 'fixed', name: 'nofile' } }, [])
            expect(readFileSync(join(box.home, 'm'), 'utf8')).toBe('unset')
            expect(missing.output).toContain('[CLI Manager] Claude account: no ~/.config/climanager-tokens/token-nofile on this host — this session has none.')
            const none = await runLauncher(box, { host: 'fakehost', command: probe(join(box.home, 'n')), claudeAccount: { via: 'aswap', note: 'aswap_missing' } }, [])
            expect(readFileSync(join(box.home, 'n'), 'utf8')).toBe('unset')
            expect(none.output).toContain('[CLI Manager] Claude account: agent-swap (aswap) is not installed on this Mac — this session has none.')
            // a session with no account: only its session id before its command, no token line
            const inner = remoteInnerScript({ host: 'fakehost', command: 'claude' }, SESSION_ID)
            expect(inner).toContain(shQuote(`export CLIMANAGER_SESSION_ID=${shQuote(SESSION_ID)}; claude; exec "$SHELL" -l`))
            expect(inner).not.toContain('CLAUDE_CODE_OAUTH_TOKEN')
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('without tmux the same lines run before the command', async () => {
        const box = sandbox({ tmux: false })
        try {
            const token = fakeToken()
            putToken(box, 'solo', token)
            const seen = join(box.home, 'seen')
            const { launcher, output } = await runLauncher(box, {
                host: 'fakehost',
                command: `printf '%s' "$CLAUDE_CODE_OAUTH_TOKEN" | shasum -a 256 | cut -c1-64 > ${shQuote(seen)}`,
                claudeAccount: { via: 'fixed', name: 'solo' }
            }, [])
            expect(output).toContain('tmux is not installed here')
            expect(readFileSync(seen, 'utf8').trim()).toBe(sha(token))
            expect(launcher + readFileSync(box.log, 'utf8') + output).not.toContain(token)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })
})

test.describe('T278 Claude account — Check lists the tokens', () => {
    test('names re-checked, at most 12, each one\'s login; nothing of a token or the account leaves the host', async () => {
        expect(parseRemoteHostCheck([CHECK_SENTINEL, 'tmux=-', 'token.work=true', 'token.old=false', 'token.odd=', 'token.a;b=true', 'token.work=false',
            ...Array.from({ length: 20 }, (_, i) => `token.t${i}=true`)].join('\n'))?.claudeTokens).toEqual([
            { name: 'work', loggedIn: true }, { name: 'old', loggedIn: false }, { name: 'odd', loggedIn: null },
            ...Array.from({ length: CHECK_MAX_TOKENS - 3 }, (_, i) => ({ name: `t${i}`, loggedIn: true }))
        ])
        expect(parseRemoteHostCheck(`${CHECK_SENTINEL}\ntmux=-`)).not.toHaveProperty('claudeTokens')

        const box = sandbox({ tmux: false })
        try {
            const good = fakeToken()
            putToken(box, 'work', good)
            putToken(box, 'old', fakeToken())
            putToken(box, 'a b', fakeToken())
            writeFileSync(join(box.home, 'expected'), good)
            // a fake claude: logged in only with the token it expects; its answer carries an email that must stay there
            writeFileSync(join(box.bin, 'claude'), [
                '#!/bin/sh',
                'case "$1" in',
                '  --version) echo "2.1.999 (Claude Code)" ;;',
                `  auth) if [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ] && [ "$CLAUDE_CODE_OAUTH_TOKEN" = "$(cat "$HOME/expected")" ]; then printf '{"loggedIn": true, "authMethod": "oauth_token", "email": "w@example.com"}\\n'; else printf '{"loggedIn": false, "authMethod": "none"}\\n'; fi ;;`,
                'esac'
            ].join('\n'))
            chmodSync(join(box.bin, 'claude'), 0o755)
            const result = await checkRemoteHost('fakehost', { sshBinary: join(box.bin, 'ssh') })
            expect(result).toMatchObject({ connected: true, claudeLogin: 'logged-out' })
            expect(result.claudeTokens).toEqual([{ name: 'old', loggedIn: false }, { name: 'work', loggedIn: true }])
            const text = JSON.stringify(result)
            expect(text).not.toContain(good)
            expect(text).not.toContain('example.com')
            expect(text).not.toContain('sk-ant')
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })
})

/**
 * Opt-in: `REAL_REMOTE_HOST=<ssh alias>` with tokens under ~/.config/climanager-tokens there. The token lines the
 * launcher uses log Claude in (read on the host) — plain and inside a real tmux, whose server environment keeps
 * no token — and the Check lists each token's login. Only `loggedIn` is read; no value is printed.
 */
test.describe('T278 Claude account — a real host', () => {
    test.skip(!process.env.REAL_REMOTE_HOST, 'set REAL_REMOTE_HOST=<ssh alias>')
    test('each token logs in, read on the host; the tmux server keeps none; Check lists them', async () => {
        test.setTimeout(120_000)
        const host = process.env.REAL_REMOTE_HOST!
        const check = await checkRemoteHost(host)
        console.log('[T278 real] tokens', JSON.stringify(check.claudeTokens))
        expect(check.connected).toBe(true)
        expect(check.claudeTokens?.length).toBeGreaterThan(0)
        expect(JSON.stringify(check)).not.toMatch(/sk-ant|@[a-z0-9-]+\.[a-z]{2,}/i)
        const name = check.claudeTokens![0].name
        const status = `claude auth status --json 2>/dev/null | grep -o '"loggedIn": *[a-z]*'`
        const lines = remoteClaudeAccountLines({ via: 'fixed', name }).join('\n')
        const socket = 'climanager-t278'
        const out = `/tmp/climanager-t278-${process.pid}`
        const script = [
            // plain, as the launcher's no-tmux path
            `(${lines}\n${status})`,
            // in a real tmux, as a new session's pane; the server's own environment must not hold the token
            `tmux -L ${socket} -f /dev/null new-session -d -s t278 ${shQuote(`${lines}; ${status} > ${out}`)}`,
            'sleep 6',
            `cat ${out}; rm -f ${out}`,
            `tmux -L ${socket} show-environment -g 2>/dev/null | grep -c CLAUDE_CODE_OAUTH_TOKEN`,
            `tmux -L ${socket} kill-server 2>/dev/null; true`
        ].join('\n')
        const result = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, `exec "$SHELL" -lc ${shQuote(script)}`], { encoding: 'utf8', timeout: 60_000 })
        const answer = result.stdout.trim().split('\n')
        console.log('[T278 real]', name, answer)
        expect(answer.slice(0, 2)).toEqual(['"loggedIn": true', '"loggedIn": true'])
        expect(answer[2]).toBe('0')
        expect(result.stdout + result.stderr).not.toMatch(/sk-ant/)
    })
})
