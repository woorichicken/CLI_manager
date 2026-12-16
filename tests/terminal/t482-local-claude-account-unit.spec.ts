import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync, spawnSync } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import { REMOTE_CLAUDE_TOKEN_DIR } from '../../src/shared/remoteSession'
import {
    checkLocalClaudeAccountInput,
    localClaudeAccountFor,
    localClaudeAccountShell,
    localClaudeTokenFile,
    readLocalClaudeAccount
} from '../../src/shared/localClaudeAccount'

/**
 * T482 — «Claude account on this Mac» (decision 0021, amended 2026-12-15): a new local pty's shell reads
 * `~/.config/climanager-tokens/token-<name>` and then becomes the login shell it would have been. Electron-less: the
 * name checks, the stored value read defensively, which sessions take it, and the shell line run by a real `/bin/sh`.
 */

/** A made-up token, put together at run time (the secret scan reads test files too). */
const fakeToken = (): string => ['sk', 'ant', 'oat01', 'T482', randomBytes(16).toString('hex')].join('-')
const sha = (value: string): string => createHash('sha256').update(value).digest('hex')

test.describe('T482 unit', () => {
    const dirs: string[] = []
    test.afterEach(() => {
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })
    const tempDir = (name: string): string => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t482-${name}-`))
        dirs.push(dir)
        return dir
    }
    const putToken = (home: string, name: string, value: string): void => {
        const dir = path.join(home, REMOTE_CLAUDE_TOKEN_DIR)
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        fs.writeFileSync(path.join(dir, `token-${name}`), `${value}\n`, { mode: 0o600 })
    }
    /** Runs what a pty would run, with commands on stdin; the developer's own token must not leak in. */
    const runShell = (spec: { file: string; args: string[] }, home: string, commands: string) =>
        spawnSync(spec.file, spec.args, { input: commands, env: { PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/zsh' }, encoding: 'utf8' })

    test('names: the same rule as a host entry\'s account, and a stored value read defensively', () => {
        expect(readLocalClaudeAccount({ mode: 'fixed', name: 'work' })).toEqual({ mode: 'fixed', name: 'work' })
        expect(readLocalClaudeAccount({ mode: 'fixed', name: 'A-b_9', extra: 1 })).toEqual({ mode: 'fixed', name: 'A-b_9' })
        for (const bad of [undefined, null, 'work', 3, [], {}, { mode: 'aswap' }, { mode: 'none' }, { mode: 'fixed' }, { mode: 'fixed', name: '' },
            { mode: 'fixed', name: 'a b' }, { mode: 'fixed', name: 'x;rm -rf ~' }, { mode: 'fixed', name: '../x' }, { mode: 'fixed', name: 'x'.repeat(65) },
            { mode: 'fixed', name: '$(id)' }, { mode: 'fixed', name: 7 }]) {
            expect(readLocalClaudeAccount(bad), JSON.stringify(bad)).toBeNull()
        }
        expect(readLocalClaudeAccount({ mode: 'fixed', name: 'x'.repeat(64) })).not.toBeNull()

        expect(checkLocalClaudeAccountInput(null)).toBeNull()
        expect(checkLocalClaudeAccountInput({ mode: 'none' })).toBeNull()
        expect(checkLocalClaudeAccountInput({ mode: 'fixed', name: 'work' })).toEqual({ mode: 'fixed', name: 'work' })
        for (const bad of [undefined, 'work', [], {}, { mode: 'aswap' }, { mode: 'fixed', name: 'a b' }, { mode: 'fixed' }, { name: 'work' }]) {
            expect(checkLocalClaudeAccountInput(bad), JSON.stringify(bad)).toBe('bad')
        }
        expect(localClaudeTokenFile('work')).toBe('~/.config/climanager-tokens/token-work')
    })

    test('which ptys take it: local sessions and loop terminals; not a remote session, not one another Mac runs here', () => {
        const stored = { mode: 'fixed' as const, name: 'work' }
        expect(localClaudeAccountFor({}, stored)).toBe('work')
        expect(localClaudeAccountFor(undefined, stored)).toBe('work')
        expect(localClaudeAccountFor({ remote: { host: 'mini' } }, stored)).toBeNull()
        expect(localClaudeAccountFor({ fromOtherMac: { from: 'MacBook' } }, stored)).toBeNull()
        expect(localClaudeAccountFor({}, null)).toBeNull()
    })

    test('the shell reads the token, then is the same login shell, same pid; the value is in no argv and no output', () => {
        const home = tempDir('home')
        const token = fakeToken()
        putToken(home, 'work', token)
        const spec = localClaudeAccountShell('work', '/bin/zsh', ['--login'])!
        expect(spec.file).toBe('/bin/sh')
        expect(spec.args[0]).toBe('-c')
        expect(spec.args[1].split('\n').pop()).toBe(`exec '/bin/zsh' '--login'`)
        expect(spec.args.join(' ')).not.toContain(token)

        const seen = path.join(home, 'seen')
        const args = path.join(home, 'args')
        const run = runShell(spec, home, `printf '%s' "$CLAUDE_CODE_OAUTH_TOKEN" | shasum -a 256 | cut -c1-64 > ${seen}; ps -o args= -p $$ > ${args}; [[ -o login ]] && echo LOGIN; echo "PID=$$"\n`)
        expect(run.status, run.stderr).toBe(0)
        expect(fs.readFileSync(seen, 'utf8').trim()).toBe(sha(token))
        expect(run.stdout).toContain('LOGIN')
        // exec kept the pid: the process that answered is the one spawned
        expect(Number(/PID=(\d+)/.exec(run.stdout)![1])).toBe(run.pid)
        const argv = fs.readFileSync(args, 'utf8')
        expect(argv).toMatch(/zsh --login/)
        expect(argv).not.toContain(token)
        expect(run.stdout + run.stderr).not.toContain(token)
    })

    test('an inherited xtrace never prints the value; a missing file drops a token the app itself inherited', () => {
        const home = tempDir('home')
        const token = fakeToken()
        putToken(home, 'work', token)
        const traced = localClaudeAccountShell('work', '/bin/zsh', ['--login'])!
        const run = spawnSync(traced.file, traced.args, {
            input: 'printf \'%s\' "$CLAUDE_CODE_OAUTH_TOKEN" | shasum -a 256 | cut -c1-64\n',
            env: { PATH: '/usr/bin:/bin', HOME: home, SHELLOPTS: 'xtrace' },
            encoding: 'utf8'
        })
        expect(run.status, run.stderr).toBe(0)
        expect(run.stdout.trim()).toBe(sha(token))
        expect(run.stdout + run.stderr).not.toContain(token)

        const inherited = fakeToken()
        const missing = localClaudeAccountShell('nofile', '/bin/zsh', ['--login'])!
        const dropped = spawnSync(missing.file, missing.args, {
            input: 'echo "V=${CLAUDE_CODE_OAUTH_TOKEN-unset} END"\n',
            env: { PATH: '/usr/bin:/bin', HOME: home, CLAUDE_CODE_OAUTH_TOKEN: inherited },
            encoding: 'utf8'
        })
        expect(dropped.status, dropped.stderr).toBe(0)
        expect(dropped.stdout).toContain('V=unset END')
    })

    test('a shell path with a space and a quote is exec\'d as one word', () => {
        const home = tempDir('home')
        const token = fakeToken()
        putToken(home, 'work', token)
        const odd = path.join(tempDir('odd'), "it's a shell")
        fs.symlinkSync('/bin/sh', odd)
        const spec = localClaudeAccountShell('work', odd, ['-l'])!
        const run = runShell(spec, home, `printf '%s' "$CLAUDE_CODE_OAUTH_TOKEN" | shasum -a 256 | cut -c1-64\n`)
        expect(run.status, run.stderr).toBe(0)
        expect(run.stdout.trim()).toBe(sha(token))
    })

    test('no file: one line in the terminal and the variable unset; none or a bad name: nothing is added', () => {
        const home = tempDir('home')
        const spec = localClaudeAccountShell('nofile', '/bin/zsh', ['--login'])!
        const run = runShell(spec, home, 'echo "V=${CLAUDE_CODE_OAUTH_TOKEN-unset} END"\n')
        expect(run.status, run.stderr).toBe(0)
        expect(run.stdout.replace(/\r/g, '')).toContain(`[CLI Manager] Claude account: no ~/${REMOTE_CLAUDE_TOKEN_DIR}/token-nofile on this Mac — this session has none.`)
        expect(run.stdout).toContain('V=unset END')

        expect(localClaudeAccountShell(null, '/bin/zsh', ['--login'])).toBeNull()
        expect(localClaudeAccountShell('a b', '/bin/zsh', ['--login'])).toBeNull()
        expect(localClaudeAccountShell('$(id)', '/bin/zsh', ['--login'])).toBeNull()
        // control: the same commands without the wrapper see no variable either (the env above carries none)
        expect(execFileSync('/bin/zsh', ['--login'], { input: 'echo "V=${CLAUDE_CODE_OAUTH_TOKEN-unset}"\n', env: { PATH: '/usr/bin:/bin', HOME: home }, encoding: 'utf8' })).toContain('V=unset')
    })
})
