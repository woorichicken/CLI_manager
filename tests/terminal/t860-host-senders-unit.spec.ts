import { test, expect } from '@playwright/test'
import { ApiInputLog, readApiInputEntries, type ApiInputEntry } from '../../src/main/ApiInputLog'
import { HostApiInputs, HOST_READ_AFTER_MS, HOST_RETRY_MS } from '../../src/main/HostApiInputs'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { apiReplyTurns, turnShown } from '../../src/renderer/src/components/ChatView/chatLib'
import type { ConversationTurn } from '../../src/shared/conversation'

/**
 * T860 — no Electron. A session that runs on another Mac: who sent its messages is read from that Mac, while its Chat
 * is being read. «Mine» is what the person sent — not the lines the agent's program writes in their seat.
 */

const T0 = Date.parse('2026-12-23T02:00:00Z')
const user = (text: string, ms: number): ConversationTurn => ({ role: 'user', ts: new Date(ms).toISOString(), parts: [{ kind: 'text', text }] })
const mineOf = (turns: ConversationTurn[]): ConversationTurn[] =>
    turns.filter((turn, index) => turnShown(turn, index, { onlyMine: true, hideAgents: false, hideBySettings: false, apiReplies: apiReplyTurns(turns) }))

function hostLog(): ApiInputLog {
    const log = new ApiInputLog(null)
    log.note('s1', '[lead] merge it', { callerId: 'lead', callerName: 'Lead', client: 'clim' }, T0)
    return log
}

test('T860 the host\'s entries mark a message this Mac knows nothing of', () => {
    const here = new ApiInputLog(null)
    const turns = [user('[lead] merge it', T0 + 500), user('go on', T0 + 60_000)]
    expect(here.mark('s1', turns).some((turn) => turn.via)).toBe(false)
    const marked = here.mark('s1', turns, undefined, 'claude', hostLog().entries('s1'))
    expect(marked.map((turn) => turn.via?.from ?? null)).toEqual(['Lead', null])
    here.note('s1', 'go on', { client: 'clim' }, T0 + 59_500)
    expect(here.mark('s1', turns, undefined, 'claude', hostLog().entries('s1')).every((turn) => turn.via), 'and what this Mac sent').toBe(true)
})

test('T860 what the host answers is checked field by field, and holds no words', () => {
    const [entry] = hostLog().entries('s1')
    expect(JSON.stringify(entry)).not.toContain('merge it')
    expect(readApiInputEntries([entry, { h: 1, at: T0 }, { h: 'x', at: 'now' }, { h: 'x', at: T0, fromName: {} }, null, 'x'])).toEqual([entry])
    expect(readApiInputEntries({ entries: [entry] })).toEqual([])
})

test.describe('T860 when the host is asked', () => {
    const realTimers = { setTimeout: global.setTimeout, clearTimeout: global.clearTimeout }
    let now = 0
    let queue: Array<{ at: number; run: () => void; id: number }> = []
    let ids = 0
    test.beforeEach(() => {
        now = 0; queue = []; ids = 0
        global.setTimeout = ((run: () => void, wait = 0) => { const id = ++ids; queue.push({ at: now + wait, run, id }); return { id, unref() {} } }) as unknown as typeof setTimeout
        global.clearTimeout = ((timer: { id: number } | null) => { queue = queue.filter((item) => item.id !== timer?.id) }) as unknown as typeof clearTimeout
    })
    test.afterEach(() => { Object.assign(global, realTimers) })
    const advance = async (ms: number): Promise<void> => {
        const end = now + ms
        for (;;) {
            const next = queue.filter((item) => item.at <= end).sort((a, b) => a.at - b.at)[0]
            if (!next) break
            queue = queue.filter((item) => item !== next)
            now = next.at
            next.run()
            for (let i = 0; i < 6; i++) await Promise.resolve()
        }
        now = end
    }
    const last = HOST_READ_AFTER_MS[HOST_READ_AFTER_MS.length - 1]

    test('on opening and after each new message, then no more; a change is told once', async () => {
        const asked: number[] = []
        const told: string[] = []
        let answer: ApiInputEntry[] | null = []
        const senders = new HostApiInputs({ hostOf: (id) => (id === 's1' ? 'mini' : undefined), read: async () => { asked.push(now); return answer }, onChange: (id) => told.push(id), now: () => now })
        expect(senders.entriesFor('here', [user('a', T0)])).toEqual([])
        expect(senders.entriesFor('s1', [user('a', T0)])).toEqual([])
        await advance(last + 60_000)
        expect(asked).toEqual([...HOST_READ_AFTER_MS])
        senders.entriesFor('s1', [user('a', T0)])
        await advance(60_000)
        expect(asked, 'nothing new was said').toHaveLength(HOST_READ_AFTER_MS.length)

        const turns = [user('a', T0), user('[lead] merge it', T0 + 5)]
        senders.entriesFor('s1', turns)
        await advance(1_000)
        expect(told, 'the host notes the sender a moment after the message').toEqual([])
        answer = [...hostLog().entries('s1')]
        await advance(last)
        expect(told).toEqual(['s1'])
        expect(senders.entriesFor('s1', turns)).toEqual(answer)
    })

    test('a host that does not answer keeps what it said last, and is asked again later', async () => {
        let answer: ApiInputEntry[] | null = [...hostLog().entries('s1')]
        let asked = 0
        const senders = new HostApiInputs({ hostOf: () => 'mini', read: async () => { asked++; return answer }, onChange: () => undefined, now: () => now })
        const turns = [user('a', T0)]
        senders.entriesFor('s1', turns)
        await advance(last)
        const before = asked
        answer = null
        const next = [...turns, user('b', T0 + 1)]
        senders.entriesFor('s1', next)
        await advance(last)
        expect(asked).toBe(before + HOST_READ_AFTER_MS.length)
        expect(senders.entriesFor('s1', next)).toHaveLength(1)
        await advance(HOST_RETRY_MS)
        senders.entriesFor('s1', next)
        await advance(0)
        expect(asked).toBe(before + HOST_READ_AFTER_MS.length + 1)
    })

    test('a closed session, or one that moved to another Mac, is forgotten', async () => {
        let host: string | undefined = 'mini'
        const asked: string[] = []
        const senders = new HostApiInputs({ hostOf: () => host, read: async (target) => { asked.push(target); return [...hostLog().entries('s1')] }, onChange: () => undefined, now: () => now })
        senders.entriesFor('s1', [user('a', T0)])
        await advance(0)
        expect(senders.entriesFor('s1', [user('a', T0)])).toHaveLength(1)
        host = 'other'
        expect(senders.entriesFor('s1', [user('a', T0)])).toEqual([])
        await advance(0)
        expect(asked).toEqual(['mini', 'other'])
        senders.forget('s1')
        await advance(60_000)
        expect(asked).toHaveLength(2)
    })
})

test('T860 «Mine» leaves out a compaction, a notice and a task result; the person\'s words, pictures and ! commands stay', () => {
    const turn = (parts: ConversationTurn['parts']): ConversationTurn => ({ role: 'user', ts: null, parts })
    const mine = [turn([{ kind: 'text', text: 'hello' }]), turn([{ kind: 'image', media_type: 'image/png', ref: 'x' }]), turn([{ kind: 'shell', command: 'ls' }]), turn([{ kind: 'notice', text: 'n' }, { kind: 'text', text: 'and my words' }])]
    const notMine = [turn([{ kind: 'compact', text: 'summary' }]), turn([{ kind: 'notice', text: 'Compacted while idle' }]), turn([{ kind: 'task_result', tasks: [] }])]
    expect(mineOf([...mine, ...notMine])).toEqual(mine)
})

test('T860 the same from Claude\'s own record lines', () => {
    const line = (extra: object, content: string): string => JSON.stringify({ type: 'user', uuid: content.slice(0, 8), timestamp: new Date(T0).toISOString(), message: { role: 'user', content }, ...extra })
    const turns = parseClaudeTranscript([line({}, 'my question'), line({ isCompactSummary: true }, 'This session is being continued from a previous conversation that ran out of context.')].join('\n'))
    expect(turns.length).toBe(2)
    expect(mineOf(turns).map((turn) => turn.parts.map((part) => ('text' in part ? part.text : '')).join())).toEqual(['my question'])
})
