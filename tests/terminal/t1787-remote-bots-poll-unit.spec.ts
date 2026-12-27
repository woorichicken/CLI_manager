import { expect, test } from '@playwright/test'
import { RemoteBots, REMOTE_BOTS_RETRY_MS } from '../../src/main/RemoteBots'
import { REMOTE_BOTS_REFRESH_MS } from '../../src/renderer/src/hooks/useRemoteBots'

const mini = { name: 'Mini', hostId: 'h1', target: 'mini' }
const desk = { name: 'Desk', hostId: 'h2', target: 'desk' }
const reply = { status: 200, body: Buffer.from(JSON.stringify({ bots: [{ name: 'guide', sessionId: 'trip' }] })) }

test('T1787 early sidebar ticks and focus each refresh, two phones add no reads', async () => {
    let now = 0
    const reads: number[] = []
    const remote = new RemoteBots({
        hosts: () => [mini], apiOn: () => true, show: async () => false, now: () => now,
        call: async () => {
            reads.push(now)
            return reply
        }
    })
    for (now of [0, 19_990, 39_980]) await remote.list()
    expect(reads, 'a slightly early timer must still read').toEqual([0, 19_990, 39_980])
    now = 40_100
    await remote.list()
    expect(reads, 'focus reads immediately after a timer').toEqual([0, 19_990, 39_980, 40_100])
    for (const tick of [60_090, 80_080]) {
        const before = reads.length
        for (now += 3000; now < tick; now += 3000) {
            remote.phoneList()
            remote.phoneList()
        }
        expect(reads.length, 'neither phone adds a call').toBe(before)
        now = tick
        await remote.list()
    }
    expect(reads).toEqual([0, 19_990, 39_980, 40_100, 60_090, 80_080])
})

test('T1787 phones reuse the sidebar read for 20 seconds and share refreshes and retries', async () => {
    let now = 0
    let enabled = true
    let failing = false
    let hosts = [mini]
    const calls: string[] = []
    const remote = new RemoteBots({
        hosts: () => hosts,
        apiOn: () => enabled,
        show: async () => false,
        now: () => now,
        call: async (host, request) => {
            calls.push([host.target, request.method, request.path].join(' '))
            if (failing) throw new Error('unavailable')
            return reply
        }
    })
    expect(REMOTE_BOTS_REFRESH_MS).toBe(20_000)
    expect(calls).toHaveLength(0)
    await remote.list()
    expect(remote.phoneList()[0].bots[0].name).toBe('guide')
    for (now = 1; now < 20_000; now += 1000) {
        remote.phoneList()
        remote.phoneList()
    }
    expect(calls).toEqual(['mini GET /v1/bots'])
    now = 20_000
    hosts = [mini, desk]
    remote.phoneList()
    await remote.list()
    remote.phoneList()
    expect(calls).toEqual(['mini GET /v1/bots', 'mini GET /v1/bots', 'desk GET /v1/bots'])
    hosts = [desk]
    expect(remote.phoneList().map((entry) => entry.hostId)).toEqual(['h2'])
    await remote.list()
    expect(calls).toHaveLength(4)
    now += 20_000
    failing = true
    remote.phoneList()
    await new Promise<void>((done) => setImmediate(done))
    expect(remote.phoneList()[0]).toMatchObject({ problem: 'unavailable', bots: [{ name: 'guide' }] })
    now += REMOTE_BOTS_RETRY_MS - 1
    remote.phoneList()
    expect(calls).toHaveLength(5)
    now++
    remote.phoneList()
    expect(calls).toHaveLength(6)
    enabled = false
    now += 100_000
    expect(remote.phoneList()[0]).toMatchObject({ apiOff: true, bots: [] })
    expect(calls).toHaveLength(6)
})

test('T1787 a pending read never blocks the sessions response or starts another read', async () => {
    let release!: () => void
    let now = 0
    let reads = 0
    const remote = new RemoteBots({
        hosts: () => [mini], apiOn: () => true, show: async () => false, now: () => now,
        call: async () => {
            reads++
            await new Promise<void>((done) => { release = done })
            return reply
        }
    })
    expect(remote.phoneList()[0].bots).toEqual([])
    now += 21_000
    expect(remote.phoneList()[0].bots).toEqual([])
    const sidebar = remote.list()
    expect(reads).toBe(1)
    release()
    expect((await sidebar)[0].bots[0].sessionId).toBe('trip')
})

test('T1787 an empty list stays empty through a failure, an unknown host reports the failure', async () => {
    let now = 0
    const remote = new RemoteBots({
        hosts: () => [mini, desk], apiOn: () => true, show: async () => false, now: () => now,
        call: async (host) => {
            if (now > 0 || host.target === desk.target) throw new Error('unavailable')
            return { status: 200, body: Buffer.from('{"bots":[]}') }
        }
    })
    await remote.list()
    now += REMOTE_BOTS_RETRY_MS
    await remote.list()
    expect(remote.phoneList()).toEqual([expect.objectContaining({ hostId: desk.hostId, problem: 'unavailable' })])
})
