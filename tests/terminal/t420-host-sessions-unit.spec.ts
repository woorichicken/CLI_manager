import { test, expect } from '@playwright/test'
import { spawnSync } from 'child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
    HOST_SESSION_LABEL_VERSION,
    adoptedSessionName,
    hostAttachCommand,
    hostSessionLabelLines,
    macLabelName,
    parseHostSessionLabel,
    parseHostTmuxList,
    planHostSessions,
    readHostSessionsSettings,
    type HostSessionLabel
} from '../../src/shared/hostSessions'
import { remoteKillCommand, remoteLauncherScript, remoteTmuxSessionName, type RemoteTarget } from '../../src/shared/remoteSession'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/**
 * T420 — sessions other Macs started here (decision 0024), Electron-free. The label goes through the same four shells as
 * the launcher (sh → ssh → the host's login shell → tmux), so it is checked by running it on the fake host of T236.
 */

const SESSION_ID = '4a7a0f51-1c2d-4e5f-8a9b-0c1d2e3f4a5b'

function runLauncher(box: Sandbox, target: RemoteTarget, prelude: string[]): number | null {
    const script = join(box.root, 'launcher.sh')
    writeFileSync(script, remoteLauncherScript(target, SESSION_ID, 'ssh', prelude), { mode: 0o700 })
    return spawnSync('/bin/sh', [script], { env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home }, encoding: 'utf8', timeout: 20_000 }).status
}

function labelFile(box: Sandbox): string {
    return join(box.home, '.climanager', 'host-sessions', `${remoteTmuxSessionName(SESSION_ID)}.json`)
}

test.describe('T420 host sessions — the label on the host', () => {
    test('a name full of quotes, $( ), Korean and a newline reaches the host file as one line; folder 0700, file 0600', () => {
        const box = sandbox()
        try {
            const name = `리뷰 "it's" $(touch pwned) \`id\`\nsecond`
            const at = 1_765_000_000_000
            mkdirSync(join(box.home, 'work'))
            const status = runLauncher(box, { host: 'macmini', cwd: '~/work', command: 'exit 0' }, hostSessionLabelLines(SESSION_ID, { name, from: 'MacBook', cwd: '~/work', command: 'claude' }, at))
            expect(status).toBe(0)
            const file = labelFile(box)
            expect(existsSync(file)).toBe(true)
            const label = parseHostSessionLabel(readFileSync(file, 'utf8'))
            const expected: HostSessionLabel = { v: HOST_SESSION_LABEL_VERSION, sessionId: SESSION_ID, name: name.replace(/\n/g, ' '), from: 'MacBook', cwd: '~/work', command: 'claude', at }
            expect(label).toEqual(expected)
            expect(statSync(file).mode & 0o777).toBe(0o600)
            expect(statSync(join(box.home, '.climanager', 'host-sessions')).mode & 0o777).toBe(0o700)
            expect(existsSync(join(box.home, 'pwned'))).toBe(false)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('CLIMANAGER_HOME on the host moves the label with it', () => {
        const box = sandbox()
        try {
            const other = join(box.root, 'clim-home')
            const lines = hostSessionLabelLines(SESSION_ID, { name: 'n', from: 'm' }, 1)
            const script = `CLIMANAGER_HOME=${other}; export CLIMANAGER_HOME\n${lines.join('\n')}`
            expect(spawnSync('/bin/sh', ['-c', script], { env: { HOME: box.home, PATH: '/usr/bin:/bin' } }).status).toBe(0)
            expect(existsSync(join(other, 'host-sessions', `${remoteTmuxSessionName(SESSION_ID)}.json`))).toBe(true)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('a label that cannot be written never stops the session from starting', () => {
        const box = sandbox()
        try {
            writeFileSync(join(box.home, '.climanager'), 'a file where the folder should be')
            const status = runLauncher(box, { host: 'macmini', command: 'exit 0' }, hostSessionLabelLines(SESSION_ID, { name: 'n', from: 'm' }, 1))
            expect(status).toBe(0)
            expect(readFileSync(box.log, 'utf8')).toContain(`tmux-arg ${remoteTmuxSessionName(SESSION_ID)}`)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('the end kill removes the label too; an attach (④) kill never touches labels', () => {
        const box = sandbox()
        try {
            mkdirSync(join(box.home, '.climanager', 'host-sessions'), { recursive: true })
            writeFileSync(labelFile(box), '{}')
            const result = spawnSync(join(box.bin, 'ssh'), ['macmini', remoteKillCommand(SESSION_ID)!], { env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home } })
            expect(result.status).toBe(0)
            expect(existsSync(labelFile(box))).toBe(false)
            expect(remoteKillCommand(SESSION_ID, { host: 'macmini', tmux: { socket: 'climanager', name: 'clim-other' } })).not.toContain('host-sessions')
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('an id that is not ours writes no label', () => {
        expect(hostSessionLabelLines('a;rm -rf ~', { name: 'n', from: 'm' }, 1)).toEqual([])
    })
})

test.describe('T420 host sessions — reading and planning', () => {
    test('labels: another version, a missing name or a bad id read as none', () => {
        const good = { v: HOST_SESSION_LABEL_VERSION, sessionId: SESSION_ID, name: 'a', from: 'b', at: 3 }
        expect(parseHostSessionLabel(JSON.stringify(good))).toEqual(good)
        expect(parseHostSessionLabel(JSON.stringify({ ...good, v: 2 }))).toBeNull()
        expect(parseHostSessionLabel(JSON.stringify({ ...good, name: 7 }))).toBeNull()
        expect(parseHostSessionLabel(JSON.stringify({ ...good, sessionId: '../x' }))).toBeNull()
        expect(parseHostSessionLabel('{"v":1,')).toBeNull()
    })

    test('tmux ls: only our clim- sessions with plain names', () => {
        const text = ['clim-4a7a0f51\t1\t1765000000', 'main\t0\t1', 'clim-x;y\t0\t2', 'clim-9bfe93a8\t0\t1765000100', ''].join('\n')
        expect(parseHostTmuxList(text)).toEqual([
            { name: 'clim-4a7a0f51', attached: 1, created: 1765000000 },
            { name: 'clim-9bfe93a8', attached: 0, created: 1765000100 }
        ])
    })

    test('plan: adopt new ones oldest first; skip adopted, dismissed and this app\'s own; close and forget what is gone', () => {
        const live = [
            { name: 'clim-cccccccc', attached: 1, created: 30 },
            { name: 'clim-aaaaaaaa', attached: 1, created: 10 },
            { name: 'clim-bbbbbbbb', attached: 0, created: 20 },
            { name: 'clim-dddddddd', attached: 0, created: 5 },
            { name: 'clim-eeeeeeee', attached: 0, created: 1 }
        ]
        const label: HostSessionLabel = { v: 1, sessionId: SESSION_ID, name: 'Review', from: 'MacBook', at: 1 }
        const plan = planHostSessions({
            live,
            labels: new Map([['clim-aaaaaaaa', label]]),
            adopted: new Map([['s-1', 'clim-bbbbbbbb'], ['s-gone', 'clim-zzzzzzzz']]),
            dismissed: ['clim-cccccccc', 'clim-yyyyyyyy'],
            own: new Set(['clim-eeeeeeee'])
        })
        expect(plan.adopt).toEqual([{ name: 'clim-dddddddd', label: null }, { name: 'clim-aaaaaaaa', label }])
        expect(plan.drop).toEqual(['s-gone'])
        expect(plan.forget).toEqual(['clim-yyyyyyyy'])
        expect(adoptedSessionName('clim-dddddddd', null)).toBe('clim-dddddddd')
        expect(adoptedSessionName('clim-aaaaaaaa', label)).toBe('Review')
    })

    test('the attach never resizes: -f ignore-size, our socket, an exact target; a bad name is refused', () => {
        expect(hostAttachCommand('clim-4a7a0f51')).toBe("exec tmux -L climanager attach-session -f ignore-size -t '=clim-4a7a0f51'")
        expect(hostAttachCommand('clim-4a7a0f51', '/opt/homebrew/bin/tmux')).toBe("exec '/opt/homebrew/bin/tmux' -L climanager attach-session -f ignore-size -t '=clim-4a7a0f51'")
        expect(() => hostAttachCommand('clim-x; rm')).toThrow()
    })

    test('settings and the Mac\'s name', () => {
        expect(readHostSessionsSettings(undefined)).toEqual({ enabled: false, dismissed: [] })
        expect(readHostSessionsSettings({ enabled: 'yes', dismissed: ['clim-a', 'clim-a', 'bad name', 3] })).toEqual({ enabled: false, dismissed: ['clim-a'] })
        expect(macLabelName('Jeong-MacBook-Pro.local')).toBe('Jeong-MacBook-Pro')
        expect(macLabelName('')).toBe('Mac')
    })
})
