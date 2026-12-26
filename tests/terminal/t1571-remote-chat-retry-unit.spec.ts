import { expect, test } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { appLog } from '../../src/main/appLog'
import { groupSshArgs } from '../../src/main/group/groupFiles'
import { RemoteTranscripts, REMOTE_SYNC_TICK_MS } from '../../src/main/RemoteTranscripts'
import { groupAlias } from '../../src/shared/macGroup'

const host = groupAlias('privateHost')
const sessionId = 'afcd1234'
const marker = 'PrivateMarker'
const realNow = Date.now
let root: string
let now: number
let log: string[]

test.beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 't1571-'))
    now = realNow()
    Date.now = () => now
    log = []
    appLog.start({ dir: join(root, 'log'), enabled: true, freeBytes: () => Infinity, append: (_, line) => log.push(line) })
})

test.afterEach(() => {
    appLog.setEnabled(false)
    Date.now = realNow
    rmSync(root, { recursive: true, force: true })
})

function fakeHost() {
    const ssh = join(root, 'ssh')
    const calls = join(root, 'calls')
    const mode = (name: string) => writeFileSync(join(root, 'mode'), name)
    mode('broken')
    writeFileSync(ssh, `#!/usr/bin/env node
const fs = require('fs')
process.chdir(__dirname)
const args = process.argv.slice(2)
const command = args.pop()
fs.appendFileSync('calls', JSON.stringify(args) + '\\n')
const fresh = args.includes('ControlPath=none')
const mark = command.match(/__CLIM_SYNC_\\w+__/)
if (!mark) process.exit(255)
const mode = fs.readFileSync('mode', 'utf8')
const answer = mark[0] + '\\n@@ ${sessionId} claude 00000000-1111-2222-3333-444444444444 2 0 2\\nok'
if (mode === 'partial') process.stdout.write(answer + '@@ unfinished')
if (mode === 'healthy' || (mode === 'broken' && fresh)) {
    process.stdout.write(answer)
} else {
    const error = fresh ? 'ssh: connect to host ${host} port 22: Connection refused' : 'mux_client_request_session: read from master failed: Broken pipe'
    process.stderr.write((mode === 'unknown' ? '${marker}'.repeat(10000) : '') + error + ' /tmp/${marker} ${host} ' + command)
    process.exitCode = 255
}
`, { mode: 0o755 })
    const remote = new RemoteTranscripts({
        sessions: () => [{ sessionId, target: { host } }],
        onConversation: () => undefined,
        dir: join(root, 'copies'), controlDir: join(root, 'cm'), sshBinary: ssh
    })
    const tick = async (count = 1) => {
        for (let i = 0; i < count; i++) {
            await remote.tick()
            now += REMOTE_SYNC_TICK_MS
        }
    }
    const args = (): string[][] => readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const routes = () => args().map(call => call.includes('ControlPath=none') ? 'fresh' : 'kept')
    return { remote, mode, tick, args, routes, copy: remote.copyPath(sessionId) }
}

test('T1571 the third poll gets the answer, keeping the group login, then goes back to the master', async () => {
    const { tick, mode, copy, args, routes } = fakeHost()
    await tick(2)
    expect(existsSync(copy)).toBe(false)
    await tick()
    expect(routes()).toEqual(['kept', 'kept', 'fresh'])
    expect(readFileSync(copy, 'utf8')).toBe('ok')
    mode('healthy')
    await tick(3)
    expect(routes().slice(3)).toEqual(['kept', 'kept', 'kept'])
    for (const call of args()) {
        expect(call.slice(0, 2)).toEqual(groupSshArgs(host))
        expect(call.at(-1)).toBe(host)
    }
    expect(args()[2]).toContain('ControlMaster=no')
    expect(args()[2]).not.toContain('ControlMaster=auto')
    expect(args()[3]).toContain('ControlMaster=auto')
    expect(log.map(line => JSON.parse(line))).toMatchObject([
        { event: 'remote-chat-cut', route: 'kept', reason: 'mux', tries: 2 },
        { event: 'remote-chat-answers', tries: 2 }
    ])
})

test('T1571 an offline host rests after both routes fail, then gets another chance', async () => {
    const { tick, mode, routes } = fakeHost()
    mode('offline')
    await tick(45_000 / REMOTE_SYNC_TICK_MS)
    expect(routes()).toEqual(Array(3).fill(['kept', 'kept', 'fresh']).flat())
    mode('healthy')
    await tick(10)
    expect(routes().at(-1)).toBe('kept')
    expect(log.map(line => JSON.parse(line))).toMatchObject([
        { event: 'remote-chat-cut', route: 'kept', reason: 'mux' },
        { event: 'remote-chat-cut', route: 'fresh', reason: 'refused' },
        { event: 'remote-chat-answers' }
    ])
})

test('T1571 a partial answer keeps complete frames and breaks the empty streak', async () => {
    const { tick, mode, copy, routes } = fakeHost()
    await tick()
    mode('partial')
    await tick(3)
    expect(readFileSync(copy, 'utf8')).toBe('ok')
    mode('broken')
    await tick(2)
    expect(routes()).toEqual(Array(6).fill('kept'))
    await tick()
    expect(routes().at(-1)).toBe('fresh')
})

test('T1571 only fixed words reach the log, even with a known error beyond the read limit', async () => {
    const { tick, mode } = fakeHost()
    mode('unknown')
    await tick(3)
    appLog.flush()
    for (const value of [marker, host, '/tmp/', '__CLIM_SYNC_', 'Broken pipe']) expect(log.join('')).not.toContain(value)
    expect(log.map(line => JSON.parse(line))).toMatchObject([
        { event: 'remote-chat-cut', route: 'kept', reason: 'other', why: 'ssh-exit-255' },
        { event: 'remote-chat-cut', route: 'fresh', reason: 'other', why: 'ssh-exit-255' }
    ])
})

test('T1571 a wake starts on the master and foreground checks never consume a fresh poll', async () => {
    const { tick, remote, routes } = fakeHost()
    appLog.setEnabled(false)
    await tick(2)
    now += 60_000
    await tick(2)
    expect(routes()).toEqual(Array(4).fill('kept'))
    await remote.shellInFront(host, 42)
    await remote.foregroundReader(host, { pid: 42 }, 2_000)
    await Promise.all([remote.tick(), remote.tick()])
    expect(routes().slice(4)).toEqual(['kept', 'kept', 'fresh'])
})

test('T1571 a fresh failure still in flight at wake cannot delay the next poll', async () => {
    const { remote, mode, tick, copy, routes } = fakeHost()
    mode('offline')
    await tick(2)
    const beforeSleep = remote.tick()
    now += 60_000
    await remote.tick()
    await beforeSleep
    mode('healthy')
    await tick()
    expect(routes()).toEqual(['kept', 'kept', 'fresh', 'kept'])
    expect(readFileSync(copy, 'utf8')).toBe('ok')
})
