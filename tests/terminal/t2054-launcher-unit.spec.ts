import { expect, test } from '@playwright/test'
import { spawnSync } from 'child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { RemoteSessions } from '../../src/main/RemoteSessions'
import { RemoteStateScanner, remoteTmuxSessionName } from '../../src/shared/remoteSession'
import { sandbox } from './fixtures/fake-ssh-host'
import { closeBoxes, ownLogin, sshBox } from './fixtures/ssh-box'

const id = 'launcher-2054'
const connected = "printf '\\033]6973;climanager-remote;connected\\007'"

function runLauncher(command: string, home: string, bin: string) {
    return spawnSync('/bin/sh', ['-c', command], {
        encoding: 'utf8', timeout: 5_000, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` }
    })
}

function fakeAttempts(...tries: string[]) {
    const box = sandbox()
    try {
        const remote = new RemoteSessions({ dir: box.root })
        writeFileSync(join(box.bin, 'ssh'), [
            '#!/bin/sh',
            'echo try >> "$HOME/tries"',
            'case $(grep -c try "$HOME/tries") in',
            ...tries.map((body, i) => `${i + 1}) ${body} ;;`),
            '*) exit 1 ;;',
            'esac'
        ].join('\n'))
        writeFileSync(join(box.bin, 'sleep'), '#!/bin/sh\nexec /bin/sleep 0.05\n', { mode: 0o755 })
        const result = runLauncher(remote.launchCommand(id, { host: 'worker' }), box.home, box.bin)
        return { states: new RemoteStateScanner().feed(result.stdout), stderr: result.stderr }
    } finally {
        rmSync(box.root, { recursive: true, force: true })
    }
}

test('T2054 a temporary macOS name lookup failure after a drop recovers on its own', () => {
    const { states } = fakeAttempts(
        `${connected}; exit 255`,
        'echo "ssh: Could not resolve hostname worker: nodename nor servname provided, or not known" >&2; exit 255',
        connected
    )
    expect(states).toEqual(['connecting', 'connected', 'waiting', 'connecting', 'waiting', 'connecting', 'connected'])
})

test('T2054 a failed login attempt before a successful login does not stop a later reconnect', () => {
    const { states } = fakeAttempts(
        `echo "Permission denied, please try again." >&2; ${connected}; echo "Connection to worker closed." >&2; exit 255`,
        connected
    )
    expect(states).toEqual(['connecting', 'connected', 'waiting', 'connecting', 'connected'])
})

test('T2054 ssh banners and unclassified errors reach the terminal', () => {
    const banner = 'Sign in to continue'
    const error = 'Unable to negotiate: no matching host key type found'
    const { stderr } = fakeAttempts(`echo "${banner}" >&2; ${connected}; exit 255`, `echo "${error}" >&2; exit 255`, connected)
    expect(stderr).toContain(banner)
    expect(stderr).toContain(error)
})

test('T2054 a disposable host with no saved keys accepts both launch and end', async () => {
    const box = await sshBox('disposable')
    try {
        ownLogin(box, box, { known: false })
        const config = join(box.root, 'ssh_config')
        writeFileSync(config, readFileSync(config, 'utf8').replace(/UserKnownHostsFile .*/, 'UserKnownHostsFile /dev/null\n  StrictHostKeyChecking no'))
        const bin = join(box.home, 'bin')
        mkdirSync(bin)
        writeFileSync(join(box.home, '.profile'), 'export PATH="$HOME/bin:/usr/bin:/bin"\n')
        writeFileSync(join(bin, 'tmux'), '#!/bin/sh\necho "$@" >> "$HOME/calls"\n', { mode: 0o755 })
        const target = { host: box.name }
        const remote = new RemoteSessions({ dir: join(box.root, 'remote'), sshBinary: box.ssh })
        const result = runLauncher(remote.launchCommand(id, target), box.home, bin)
        await remote.end(id, target)
        const log = join(box.home, 'calls')
        const calls = existsSync(log) ? readFileSync(log, 'utf8') : ''
        expect.soft(new RemoteStateScanner().feed(result.stdout)).toContain('connected')
        expect.soft(calls).toContain(`new-session -A -s ${remoteTmuxSessionName(id)}`)
        expect(calls).toContain(`kill-session -t =${remoteTmuxSessionName(id)}`)
    } finally {
        closeBoxes([box])
    }
})
