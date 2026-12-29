import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mock } from 'node:test'
import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { RemoteSessions } from '../../src/main/RemoteSessions'
import { alive } from './fixtures/quit-app'
import { sandbox } from './fixtures/fake-ssh-host'

const connecting = '\x1b]6973;climanager-remote;connecting\x07'
const failed = '\x1b]6973;climanager-remote;waiting:2\x07'
const connected = '\x1b]6973;climanager-remote;connected\x07'

/** Hold each diagnostic until its numbered file appears. The real launcher is exercised separately. */
function fixture() {
    const box = sandbox()
    const ssh = join(box.bin, 'ssh')
    const log = ssh + '.calls'
    writeFileSync(log, '')
    writeFileSync(ssh, `#!/bin/sh
echo "$@" >> "$0.calls"
n=$(wc -l < "$0.calls" | tr -d ' ')
for i in $(seq 1 200); do
  [ -e "$0.$n" ] && break
  sleep 0.02
done
cat "$0.$n" >&2
touch "$0.$n.sent"
exit 255
`)
    const remote = new RemoteSessions({ dir: box.root, sshBinary: ssh, hostOf: () => 'worker' })
    const start = (id: string) => {
        remote.launchCommand(id, { host: 'worker' })
        remote.noteOutput(id, connecting + failed)
    }
    const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
    const reply = async (n: number, line: string) => {
        writeFileSync(ssh + '.' + n, line)
        await expect.poll(() => existsSync(ssh + '.' + n + '.sent')).toBe(true)
    }
    const close = () => {
        for (const id of Object.keys(remote.states())) remote.noteExited(id)
        rmSync(box.root, { recursive: true, force: true })
    }
    return { remote, start, calls, reply, close, ssh }
}

test('T2054 one BatchMode probe serves simultaneous failures on a host, even across automatic retries', async () => {
    const { remote, start, calls, reply, close } = fixture()
    try {
        for (const id of ['one', 'two', 'three']) start(id)
        remote.noteOutput('one', connecting + failed)
        await expect.poll(calls).toHaveLength(1)
        expect(calls()[0]).toBe('-o BatchMode=yes worker true')
        remote.noteOutput('two', connected)
        remote.noteExited('three')
        await reply(1, 'Permission denied (publickey).')
        await expect.poll(() => remote.infos().one.failure).toBe('permission-denied')
        expect(remote.infos().two).not.toHaveProperty('failure')
        expect(remote.infos().three).toBeUndefined()
        expect(remote.retryNow('one', undefined, 'wake')).toBe(true)
        remote.noteOutput('one', connecting + failed)
        expect(remote.infos().one).toMatchObject({ state: 'failing', failure: 'permission-denied', retryAt: expect.any(Number) })
        remote.noteOutput('one', connecting + connected)
        expect(remote.infos().one).not.toHaveProperty('failure')
        expect(remote.inputRefusal('one')).toBeNull()
        remote.noteOutput('one', failed)
        expect(remote.state('one')).toBe('waiting')
        expect(calls()).toHaveLength(1)
    } finally { close() }
})

test('T2054 the first failure held by the daemon gets advice without changing the retry timer', async () => {
    const { remote, calls, reply, close } = fixture()
    try {
        const held = { state: 'waiting' as const, everConnected: false, at: Date.now(), retryIn: 10 }
        remote.adopt('kept', undefined, held)
        await reply(1, 'Host key verification failed.')
        await expect.poll(() => remote.infos().kept.failure).toBe('unknown-host-key')
        remote.adopt('kept', undefined, held)
        expect(remote.infos().kept).toMatchObject({ failure: 'unknown-host-key', retryAt: held.at + 10_000 })
        expect(calls()).toHaveLength(1)
    } finally { close() }
})

/** Keep Playwright on its real clock outside the test. Each fake child answers only when told. */
function timedFixture() {
    const f = fixture()
    const children: Array<EventEmitter & { stderr: EventEmitter }> = []
    const spawn = childProcess.spawn
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    childProcess.spawn = (() => {
        const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() })
        children.push(child)
        return child
    }) as unknown as typeof spawn
    const answer = async (n: number, message: string, code = 255) => {
        const child = children[n - 1]
        child.stderr.emit('data', Buffer.from(message))
        child.emit('close', code)
        await new Promise<void>((resolve) => setImmediate(resolve))
    }
    const close = () => {
        childProcess.spawn = spawn
        mock.timers.reset()
        f.close()
    }
    return { ...f, count: () => children.length, answer, tick: (ms: number) => mock.timers.tick(ms), close }
}

test('T2054 one host refreshes after each answer even while the terminal is at a prompt', async () => {
    const { remote, start, count, answer, tick, close } = timedFixture()
    try {
        start('one')
        start('two')
        expect(count()).toBe(1)
        tick(4_000)
        await answer(1, 'Connection refused')
        remote.noteOutput('one', connecting)
        tick(29_999)
        start('three')
        expect(remote.infos().three.failure).toBe('unreachable')
        expect(count()).toBe(1)
        tick(1)
        expect(count()).toBe(2)
        expect(remote.infos().one.failure).toBe('unreachable')
        await answer(2, 'Host key verification failed.')
        for (const info of Object.values(remote.infos())) expect(info.failure).toBe('unknown-host-key')
        tick(30_000)
        await answer(3, 'Unrecognized error')
        expect(remote.infos().one).not.toHaveProperty('failure')
        tick(30_000)
        await answer(4, 'Permission denied (publickey).')
        expect(remote.inputRefusal('one')).toContain('could not sign in with a key')
        tick(30_000)
        await answer(5, '', 0)
        expect(remote.infos().one).not.toHaveProperty('failure')
        remote.noteOutput('one', connected + failed)
        remote.noteExited('two')
        remote.noteExited('three')
        tick(90_000)
        expect(remote.state('one')).toBe('waiting')
        expect(count()).toBe(5)
    } finally { close() }
})

test('T2054 Retry now discards a late reply for that session without starting another check', async () => {
    const { remote, start, count, answer, tick, close } = timedFixture()
    try {
        start('one')
        start('two')
        expect(remote.retryNow('one', undefined, 'person')).toBe(true)
        remote.noteOutput('one', connecting + failed)
        expect(count()).toBe(1)
        await answer(1, 'Host key verification failed.')
        expect(remote.infos().one).not.toHaveProperty('failure')
        expect(remote.infos().two.failure).toBe('unknown-host-key')
        tick(30_000)
        await answer(2, 'Could not resolve hostname worker: nodename nor servname provided, or not known')
        expect(remote.inputRefusal('one')).toContain('network and host name')
        expect(remote.retryNow('one', undefined, 'person')).toBe(true)
        expect(remote.infos().one).not.toHaveProperty('failure')
        tick(29_999)
        expect(count()).toBe(2)
    } finally { close() }
})

test('T2054 a probe hears a slow TCP timeout, gives up at 90 seconds and stops with the last failing session', async () => {
    const { remote, start, count, answer, tick, close } = timedFixture()
    try {
        start('one')
        tick(75_000)
        await answer(1, 'Operation timed out')
        expect(remote.infos().one.failure).toBe('unreachable')
        tick(30_000)
        tick(89_999)
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(remote.infos().one.failure).toBe('unreachable')
        tick(1)
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(remote.infos().one).not.toHaveProperty('failure')
        remote.noteExited('one')
        tick(10_000)
        start('two')
        tick(19_999)
        expect(count()).toBe(2)
        tick(1)
        expect(count()).toBe(3)
        remote.noteOutput('two', connected)
        await answer(3, 'Permission denied (publickey).')
        expect(remote.infos().two).not.toHaveProperty('failure')
        tick(90_000)
        expect(count()).toBe(3)
    } finally { close() }
})

test('T2054 stop ends the running diagnostic and its helper', async () => {
    const { remote, start, ssh, close } = fixture()
    try {
        writeFileSync(ssh, `#!/bin/sh
sleep 15 &
echo $$ $! > "$0.pids"
wait
`)
        start('one')
        await expect.poll(() => existsSync(ssh + '.pids')).toBe(true)
        const pids = readFileSync(ssh + '.pids', 'utf8').trim().split(' ').map(Number)
        expect(pids.map(alive)).toEqual([true, true])
        remote.stop()
        await expect.poll(() => pids.map(alive)).toEqual([false, false])
    } finally { close() }
})

test('T2054 stop cancels the next diagnostic and ignores later failures', async () => {
    const { remote, start, count, answer, tick, close } = timedFixture()
    try {
        start('one')
        await answer(1, 'Connection refused')
        remote.stop()
        tick(60_000)
        start('two')
        tick(60_000)
        expect(count()).toBe(1)
    } finally { close() }
})
