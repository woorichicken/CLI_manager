import { test, expect } from '@playwright/test'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

function setup() {
    let behind = false
    const reader = new TranscriptReader({ claudeConfigDir: () => '/unused', codexHome: () => '/unused' })
    const service = new ConversationService({
        session: () => ({ cwd: '/work', cliToolName: 'claude', remoteHost: 'Studio', cliSessionId: 'chat' }),
        reader, catchingUpWith: () => behind ? 'Studio' : undefined,
        mirror: {
            screen: () => ['✻ Working… (esc to interrupt)', '─'.repeat(20), '❯ ', '─'.repeat(20)],
            flush: async () => undefined, lastOutputAt: Date.now, hasExited: () => false, showsAwaitingInput: () => false,
            inputBox: () => ({ typed: '' }), codexInput: () => ({ typed: '' })
        },
        hasTerminal: () => true, writeInput: () => {}, type: async (_, text) => text !== 'failed', onChange: () => {}
    })
    service.subscribe('s')
    return { service, reader, setBehind: (value: boolean) => { behind = value } }
}

test('T2024 only successfully submitted remote queue entries await a transcript', async () => {
    const { service } = setup()
    try {
        for (const text of ['withdrawn', 'failed', 'sent']) expect((await service.send('s', text)).status).toBe('queued')
        const [withdrawn, failed, sent] = (await service.getConversation('s')).queued
        service.discardQueued('s', withdrawn.id)
        expect((await service.sendQueuedNow('s', failed.id)).status).toBe('rejected')
        const before = Date.now()
        expect((await service.sendQueuedNow('s', sent.id)).status).toBe('sent')
        const snapshot = await service.getConversation('s')
        expect(snapshot.queued).toEqual([])
        expect(snapshot.sentFromQueue?.[0].at).toBeGreaterThanOrEqual(before - 1)
        expect(snapshot.sentFromQueue).toMatchObject([{ id: sent.id, text: sent.text }])
    } finally { service.unsubscribe('s') }
})

for (const scenario of ['host clock behind', 'rewritten attachment', 'long catch-up']) {
    test(`T2024 a queued bubble expires after a quiet minute — ${scenario}`, async () => {
        const { service, reader, setBehind } = setup()
        const clock = Date.now
        let now = clock()
        Date.now = () => now
        try {
            const delayed = scenario === 'long catch-up'
            setBehind(delayed)
            expect((await service.send('s', 'notes')).status).toBe('queued')
            const [item] = (await service.getConversation('s')).queued
            expect((await service.sendQueuedNow('s', item.id)).status).toBe('sent')
            const ts = new Date(now - (scenario === 'host clock behind' ? 30_000 : 0)).toISOString()
            reader.read = () => ({
                turns: [{ role: 'user', ts, parts: [{ kind: 'text', text: scenario === 'host clock behind' ? 'notes' : '[image]' }] }],
                truncated: false, changed: false, meta: null
            })
            const pending = async () => (await service.getConversation('s')).sentFromQueue ?? []
            if (delayed) {
                now += 90_000
                expect(await pending()).toHaveLength(1)
                setBehind(false)
                expect(await pending()).toHaveLength(1)
            }
            now += 59_999
            expect(await pending()).toHaveLength(1)
            now += 2
            expect(await pending()).toHaveLength(0)
        } finally { Date.now = clock; service.unsubscribe('s') }
    })
}

test('T2024 a queued bubble uses the wall clock at submission even after sleep', async () => {
    const { service } = setup()
    const clock = Date.now
    try {
        expect((await service.send('s', 'notes')).status).toBe('queued')
        const [item] = (await service.getConversation('s')).queued
        const wake = clock() + 600_000
        Date.now = () => wake
        expect((await service.sendQueuedNow('s', item.id)).status).toBe('sent')
        expect((await service.getConversation('s')).sentFromQueue?.[0].at).toBe(wake)
    } finally { Date.now = clock; service.unsubscribe('s') }
})
