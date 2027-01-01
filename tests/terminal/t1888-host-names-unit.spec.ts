import { spawnSync } from 'child_process'
import { existsSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { nameRemoteHosts } from '../../src/shared/remoteHosts'
import { onRemoteHostNames, remoteHostInFull, remoteHostLabel, remoteLauncherScript } from '../../src/shared/remoteSession'
import { sandbox } from './fixtures/fake-ssh-host'
import { phoneWorkModel } from '../../src/renderer/src/phone/phoneWork'
import type { PhoneSession, PhoneSessionsResponse } from '../../src/shared/phone'

/**
 * T1888 (unit) — a session on another machine is called by the name given in Settings › Remote hosts (report 22c8685d), not
 * by its ssh alias; the tooltip has both. The same name is written into the script that reconnects, so no name may run there.
 */

const entry = (target: string, name: string, lists = false, enabled = true) => ({ target, name, enabled, runsCliManager: lists })

test.afterEach(() => nameRemoteHosts([]))

test('T1888 the name given in Settings, whatever the address looks like, and the alias again without one', () => {
    nameRemoteHosts([entry('build-box', 'Studio'), entry('kim@10.0.0.7', 'Office'), entry('kim@build-box:2222', 'Lab'), entry('climanager-1234abcd', 'Laptop'), entry('same', 'same')])
    const shown = (host: string): [string, string] => [remoteHostLabel(host), remoteHostInFull(host)]
    expect(shown('build-box')).toEqual(['Studio', 'Studio (build-box)'])
    expect(shown('kim@10.0.0.7')).toEqual(['Office', 'Office (kim@10.0.0.7)'])
    expect(shown('ssh://kim@build-box:2222')).toEqual(['Lab', 'Lab (ssh://kim@build-box:2222)'])
    expect(shown('climanager-1234abcd')).toEqual(['Laptop', 'Laptop'])
    expect(shown('same')).toEqual(['same', 'same'])

    nameRemoteHosts([])
    expect(shown('build-box')).toEqual(['build-box', 'build-box'])
    expect(shown('kim@10.0.0.7')).toEqual(['10.0.0.7', 'kim@10.0.0.7'])
    expect(shown('ssh://kim@build-box:2222')).toEqual(['build-box', 'ssh://kim@build-box:2222'])
    expect(shown('climanager-1234abcd')).toEqual(['another Mac', 'another Mac'])
})

test('T1888 of two names for one Mac, the one its sessions are listed under; else the first that is on', () => {
    nameRemoteHosts([entry('build-box', 'For builds'), entry('build-box', 'Studio', true), entry('spark', 'One'), entry('spark', 'Two'), entry('lab', 'Put away', true, false), entry('lab', 'Lab')])
    expect(['build-box', 'spark', 'lab'].map(remoteHostLabel)).toEqual(['Studio', 'One', 'Lab'])
})

test('T1888 what is on screen hears that a name changed', () => {
    let heard = 0
    const stop = onRemoteHostNames(() => heard++)
    nameRemoteHosts([entry('build-box', 'Studio')])
    stop()
    nameRemoteHosts([])
    expect(heard).toBe(1)
})

test('T1888 what the phone folded in Work stays folded under another name, and one name for two hosts is two branches', () => {
    const sessions = (names: string[]): PhoneSession[] => names.map((host, i) => ({
        id: `s-${i}`, name: 'ops', workspaceId: 'w', workspaceName: 'W', agent: 'claude', state: 'idle', bot: { name: 'ops' }, hostOwned: true, host, hostAlias: `box-${i}`
    }))
    const keys = (...names: string[]): string[] => {
        const list = { worksHere: true, sessionFolders: [], sessions: sessions(names), work: { turns: [], finished: [], checking: 0, otherBots: names.map((_, i) => `s-${i}`) }, tree: { rows: [], unlinked: names.map((_, i) => `s-${i}`) } }
        return phoneWorkModel(list as unknown as PhoneSessionsResponse, { view: 'tree', scope: null, query: '' }).forest.map((row) => row.key).sort()
    }
    expect(keys('Studio', 'Studio')).toEqual(['bot:box-0/ops', 'bot:box-1/ops'])
    expect(keys('Render farm', 'Lab')).toEqual(keys('Studio', 'Studio'))
})

test('T1888 no name runs in the script that reconnects', () => {
    const box = sandbox({ sshFailures: 1 })
    const ran = join(box.root, 'ran')
    try {
        for (const name of [`it's $(touch ${ran})`, `\`touch ${ran}\``, `'; touch ${ran}; '`, `"; touch ${ran}; "`, '100% \\n %s', `a\rb\u001b[2J`]) {
            nameRemoteHosts([entry('build-box', name)])
            const script = join(box.root, 'launcher.sh')
            rmSync(join(box.root, 'ssh-count'), { force: true })
            writeFileSync(script, remoteLauncherScript({ host: 'build-box', command: 'exit 0' }, '9bfe93a8-99fa-4d88-8c81-99fdb96f322b'), { mode: 0o700 })
            const { stdout } = spawnSync('/bin/sh', [script], { env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home }, encoding: 'utf8', timeout: 20_000 })
            expect(stdout).toContain(`Connection to ${name.replace(/[%\\\r\u001b]/g, '')} lost. Reconnecting in 1s`)
            expect(existsSync(ran), name).toBe(false)
        }
    } finally {
        rmSync(box.root, { recursive: true, force: true })
    }
})
