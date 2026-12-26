import { expect, test } from '@playwright/test'
import { ApiInputLog, type ApiInputEntry } from '../../src/main/ApiInputLog'
import { HostApiInputs, HOST_FIRST_READ_WAIT_MS } from '../../src/main/HostApiInputs'
import { apiReplyTurns, turnShown } from '../../src/renderer/src/components/ChatView/chatLib'
import type { ConversationTurn } from '../../src/shared/conversation'

const sentAt = Date.parse('2026-12-26T00:00:00Z')
const report = '[Test lead → Test receiver] Queued report\nFirst paragraph.\nSecond paragraph.'
const person = '[Test lead → Test receiver] A person typed this line'

function user(text: string, ts: number): ConversationTurn {
    return { role: 'user', ts: new Date(ts).toISOString(), parts: [{ kind: 'text', text }] }
}

function shownWhileAgentsHidden(turns: ConversationTurn[]): ConversationTurn[] {
    const filters = { onlyMine: false, hideAgents: true, hideBySettings: false, apiReplies: apiReplyTurns(turns) }
    return turns.filter((turn, index) => turnShown(turn, index, filters))
}

test('T1577 simultaneous remote views wait for one attribution read, and the person stays visible', async () => {
    const log = new ApiInputLog(null)
    log.note('remote', report, { callerId: 'lead', callerName: 'Test lead' }, sentAt)
    const response = Promise.withResolvers<ApiInputEntry[]>()
    const requested = Promise.withResolvers<void>()
    let reads = 0
    const host = new HostApiInputs({
        hostOf: (id) => id === 'remote' ? 'test-host' : undefined,
        read: () => {
            reads += 1
            requested.resolve()
            return response.promise
        },
        onChange: () => undefined
    })
    const turns = [user(person, sentAt - 5000), user(report, sentAt + 30_000)]
    try {
        expect(host.entriesBeforeShowing('local', turns)).toEqual([])
        const first = host.entriesBeforeShowing('remote', turns)
        const second = host.entriesBeforeShowing('remote', turns)
        expect(first).toBeInstanceOf(Promise)
        expect(second).toBeInstanceOf(Promise)
        await requested.promise
        response.resolve([...log.entries('remote')])
        const [firstEntries, secondEntries] = await Promise.all([first, second])
        expect(reads).toBe(1)
        expect(firstEntries).toEqual(log.entries('remote'))
        expect(secondEntries).toEqual(firstEntries)
        expect(host.entriesBeforeShowing('remote', turns)).toEqual(firstEntries)
        expect(shownWhileAgentsHidden(log.mark('local', turns, undefined, 'claude', firstEntries))).toEqual([turns[0]])
    } finally {
        host.forget('remote')
    }
})

test('T1577 an unanswered host releases the view and a human prompt stays visible', async () => {
    const response = Promise.withResolvers<ApiInputEntry[] | null>()
    const host = new HostApiInputs({
        hostOf: () => 'test-host',
        read: () => response.promise,
        onChange: () => undefined
    })
    const turns = [user(person, sentAt)]
    try {
        const ready = host.entriesBeforeShowing('remote', turns)
        expect(ready).toBeInstanceOf(Promise)
        const entries = await Promise.race([
            ready,
            new Promise<never>((_, reject) => {
                setTimeout(() => reject(new Error('The Chat is still waiting for the host')), HOST_FIRST_READ_WAIT_MS * 2).unref()
            })
        ])
        expect(entries).toEqual([])
        const log = new ApiInputLog(null)
        expect(shownWhileAgentsHidden(log.mark('local', turns, undefined, 'claude', entries))).toEqual(turns)
    } finally {
        host.forget('remote')
        response.resolve(null)
    }
})

test('T1577 when views overlap, an older response does not publish a newer report unmarked', async () => {
    const log = new ApiInputLog(null)
    log.note('remote', report, { callerId: 'lead', callerName: 'Test lead' }, sentAt)
    const reads = Array.from({ length: 2 }, () => ({
        started: Promise.withResolvers<void>(),
        response: Promise.withResolvers<ApiInputEntry[]>()
    }))
    let readsStarted = 0
    const host = new HostApiInputs({
        hostOf: () => 'test-host',
        read: () => {
            const read = reads[readsStarted++]
            read.started.resolve()
            return read.response.promise
        },
        onChange: () => undefined
    })
    const firstTurns = [user(person, sentAt - 5000)]
    const nextTurns = [...firstTurns, user(report, sentAt + 30_000)]
    try {
        const first = Promise.resolve(host.entriesBeforeShowing('remote', firstTurns))
        await reads[0].started.promise
        const next = Promise.resolve(host.entriesBeforeShowing('remote', nextTurns))
        let published = false
        void Promise.race([first, next]).then(() => { published = true })
        reads[0].response.resolve([])
        await reads[1].started.promise
        expect(published).toBe(false)
        reads[1].response.resolve([...log.entries('remote')])
        const [firstEntries, nextEntries] = await Promise.all([first, next])
        expect(shownWhileAgentsHidden(log.mark('local', firstTurns, undefined, 'claude', firstEntries))).toEqual(firstTurns)
        expect(shownWhileAgentsHidden(log.mark('local', nextTurns, undefined, 'claude', nextEntries))).toEqual(firstTurns)
    } finally {
        host.forget('remote')
        for (const read of reads) read.response.resolve([])
    }
})
