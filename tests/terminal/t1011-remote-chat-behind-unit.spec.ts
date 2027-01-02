import { test, expect } from '@playwright/test'
import { appendFileSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { REMOTE_BEHIND_AFTER_MS, REMOTE_SILENT_AFTER_MS, type RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { ConversationService } from '../../src/main/ConversationService'
import { line, slowHost } from './fixtures/slow-host'

/**
 * T1011 — when a remote Chat's copy counts as behind its host (decision 0028, «Catching up with <Mac>…»): bytes left for
 * some seconds, or a host that answers nothing (2026-12-24: every request was thrown away for an hour, and the Chat
 * said nothing). Not while it is not known. Electron-less, real time, the ssh of T1010.
 */

const MB = 1024 * 1024
const FAST = { bytesPerSecond: 100 * MB }
const SILENT = { bytesPerSecond: 1, silent: true }
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

/** When `behind` first said yes, in ms from now; null when it did not within `ms`. */
async function saysBehind(remote: RemoteTranscripts, id: string, ms: number): Promise<number | null> {
    const from = Date.now()
    while (Date.now() - from < ms) {
        if (remote.behind(id)) return Date.now() - from
        await pause(50)
    }
    return null
}

test('T1011 a long backlog counts after some seconds and stops counting once it is brought', async () => {
    test.setTimeout(60_000)
    const host = slowHost(1, 15 * MB, true)
    const remote = host.start(host.ids[0])
    try {
        host.speed({ bytesPerSecond: MB })
        remote.start()
        const after = await saysBehind(remote, 's0', 15_000)
        expect(after).toBeGreaterThanOrEqual(REMOTE_BEHIND_AFTER_MS)
        expect(host.same(remote, 0)).toBe(false)
        host.speed(FAST)
        await expect.poll(() => host.same(remote, 0), { timeout: 20_000 }).toBe(true)
        await expect.poll(() => remote.behind('s0'), { timeout: 1_000 }).toBe(false)
    } finally {
        remote.stop()
        await host.remove()
    }
})

test('T1011 a copy that keeps up never counts, also over a slow line that is busy with the others', async () => {
    test.setTimeout(60_000)
    const host = slowHost(12, MB, true)
    writeFileSync(host.transcript(0), line(0, 0, 100))
    const remote = host.start('s0')
    const talk = setInterval(() => appendFileSync(host.transcript(0), line(0, 1, 300)), 500)
    try {
        host.speed({ bytesPerSecond: MB / 2 })
        remote.start()
        expect(await saysBehind(remote, 's0', 14_000)).toBeNull()
        expect(host.same(remote, 11), 'the line was busy all along').toBe(false)
    } finally {
        clearInterval(talk)
        remote.stop()
        await host.remove()
    }
})

test('T1011 a host that answers nothing counts: from the first request on, and after it had answered', async () => {
    test.setTimeout(90_000)
    const [never, once] = [slowHost(1, 1000, true), slowHost(1, 1000, true)]
    const remotes = [never.start('s0'), once.start('s0')]
    try {
        never.speed(SILENT)
        remotes[0].start()
        const fromTheStart = saysBehind(remotes[0], 's0', 15_000)
        once.speed(FAST)
        remotes[1].start()
        await expect.poll(() => once.same(remotes[1], 0)).toBe(true)
        once.speed(SILENT)
        const later = saysBehind(remotes[1], 's0', 15_000)
        expect(await fromTheStart, 'the first seconds are «not known yet»').toBeGreaterThanOrEqual(REMOTE_SILENT_AFTER_MS - 100)
        expect(await later).toBeGreaterThanOrEqual(REMOTE_SILENT_AFTER_MS - 1_000)
        // the ssh that hangs is given up after 20 s; the next one gets through
        never.speed(FAST)
        once.speed(FAST)
        await expect.poll(() => remotes.map((remote) => remote.behind('s0')), { timeout: 30_000 }).toEqual([false, false])
        expect(never.same(remotes[0], 0)).toBe(true)
    } finally {
        remotes.forEach((remote) => remote.stop())
        await never.remove()
        await once.remove()
    }
})

test('T1011 a request that is cut before this session’s part counts too', async () => {
    test.setTimeout(60_000)
    const host = slowHost(2, MB / 4, true)
    const remote = host.start('s0')
    try {
        host.speed({ ...FAST, cutAfter: 100 * 1024 })
        remote.start()
        expect(await saysBehind(remote, 's1', 15_000)).toBeGreaterThanOrEqual(REMOTE_SILENT_AFTER_MS - 100)
    } finally {
        remote.stop()
        await host.remove()
    }
})

test('T1011 a dropped connection does not count, and the count starts over when it is back; nor does this Mac’s own sleep', async () => {
    test.setTimeout(60_000)
    const host = slowHost(1, 1000, true)
    let connected = true
    const remote = host.start('s0', () => (connected ? host.sessions('s0') : []))
    const clock = Date.now
    try {
        host.speed(SILENT)
        remote.start()
        expect(await saysBehind(remote, 's0', 15_000)).not.toBeNull()
        connected = false
        await expect.poll(() => remote.behind('s0'), { timeout: 1_000 }).toBe(false)
        connected = true
        expect(await saysBehind(remote, 's0', REMOTE_SILENT_AFTER_MS - 1_000)).toBeNull()
        expect(await saysBehind(remote, 's0', 5_000)).not.toBeNull()

        Date.now = () => clock() + 3_600_000
        expect(remote.behind('s0'), 'before the first tick after it woke').toBe(false)
        await remote.tick()
        expect(remote.behind('s0'), 'after it').toBe(false)
    } finally {
        Date.now = clock
        remote.stop()
        await host.remove()
    }
})

test('T1011 a host that answers but cannot tell of a session (no lsof for Codex) does not count', async () => {
    test.setTimeout(60_000)
    const host = slowHost(2, 1000, true)
    const ps = join(host.box.bin, 'ps')
    writeFileSync(ps, readFileSync(ps, 'utf8').replace('1001 1 1001 1001 claude', '1001 1 1001 1001 codex'), { mode: 0o755 })
    writeFileSync(join(host.box.bin, 'lsof'), '#!/bin/sh\nexit 127\n', { mode: 0o755 })
    const remote = host.start('s0')
    try {
        host.speed(FAST)
        remote.start()
        expect(await saysBehind(remote, 's1', REMOTE_SILENT_AFTER_MS + 2_000)).toBeNull()
        expect(host.same(remote, 0)).toBe(true)
        expect(host.same(remote, 1)).toBe(false)
    } finally {
        remote.stop()
        await host.remove()
    }
})

test('T1011 the snapshot names the Mac while its copy is behind, and an open Chat is told of both changes', async () => {
    let behind: string | undefined
    const told: number[] = []
    const service = new ConversationService({
        session: () => ({ remoteHost: 'fakehost', name: 'S' }),
        reader: { forget: () => undefined },
        mirror: new Proxy({ flush: async () => undefined, screen: () => [], lastOutputAt: () => 0 }, { get: (target, key) => (key in target ? target[key as 'screen'] : () => null) }),
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: async () => true,
        catchingUpWith: () => behind,
        onChange: (_id: string, revision: number) => told.push(revision)
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    service.subscribe('s1')
    try {
        await expect.poll(() => told.length).toBe(1)
        expect((await service.getConversation('s1')).catchingUpWith).toBeUndefined()
        behind = 'June'
        await expect.poll(() => told.length).toBe(2)
        expect((await service.getConversation('s1')).catchingUpWith).toBe('June')
        behind = undefined
        await expect.poll(() => told.length).toBe(3)
        expect((await service.getConversation('s1')).catchingUpWith).toBeUndefined()
    } finally {
        service.forget('s1')
    }
})
