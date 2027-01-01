import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import type { ConversationTurn } from '../../src/shared/conversation'
import { FinishedSessions, finishedAnswer, firstAnswerLine, type FinishedSessionsDeps } from '../../src/main/FinishedSessions'

const START = Date.UTC(2027, 0, 1, 10)
const CHANGED = 'Its conversation was changed after the work was given, and the one open now has no answer to it.'
const said = (role: 'user' | 'assistant', second: number, text: string): ConversationTurn => ({ role, ts: new Date(START + second * 1000).toISOString(), parts: [{ kind: 'text', text }] })
const OLD = [said('user', -100, 'Fix the menu'), said('assistant', -90, 'Menu fixed.')]

const index = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
const part = (from: RegExp): string => from.exec(index)?.[1] ?? 'undefined'
const wired = ts.transpile(`${part(/^(const openConversation = .*)$/m)}
const conversation = ${part(/^ {4}conversation: (openConversation),$/m)}
const lastWords = ${part(/^ {4}lastWords: (async \(id, since[^)]*\) => \{[\s\S]*?^ {4}\}),$/m)}`, { target: ts.ScriptTarget.ES2022 })

const tellers: FinishedSessions[] = []
/** `live`: what the running agent's own file names; `saved`: what the app has stored for the session, which it learns up to 10 s later. */
function world() {
    const w = {
        now: START, changedAt: START, live: null as string | null, saved: 'one' as string | undefined, told: [] as string[], leadBusy: false, unreadable: false,
        turns: { one: [...OLD], two: [] } as Record<string, ConversationTurn[]>,
        look: (ms: number) => ((w.now += ms), w.teller.tick()),
        touch: () => void (w.changedAt = w.now),
        start: () => (w.teller = new FinishedSessions({
            store: { get: (key) => store.get(key), set: (key, value) => void store.set(key, structuredClone(value)) },
            enabled: () => true, session: (name) => ({ name, agent: true, local: true }), related: (parent, child) => parent === 'lead' && child === 'worker', settle: async () => undefined,
            activity: (id) => ({ state: 'resting', changedAt: id === 'worker' ? w.changedAt : 0 }), ...deps,
            attempt: async (_to, line) => (w.leadBusy ? { status: 'waiting', reason: 'working' } : (w.told.push(line), { status: 'sent' })),
            onTyped: () => undefined, tickMs: 3_600_000, restoreGraceMs: 1, now: () => w.now
        }), tellers.push(w.teller), w.teller),
        teller: undefined as unknown as FinishedSessions
    }
    const store = new Map<string, unknown>()
    const given = {
        FINISHED_ANSWER_TURNS: 20, finishedAnswer, firstAnswerLine, listsAgyTasks: () => false, terminalMirror: { screen: () => [] },
        conversationService: { getConversation: async () => (w.unreadable ? { turns: [], conversationId: w.saved, unavailable: 'read-failed' } : { turns: w.turns[w.saved ?? ''] ?? [], conversationId: w.saved }) }, liveClaudeConversation: () => w.live,
        maskSecretLines: (lines: string[]) => ({ lines }), os: { homedir: () => '/' }, currentUsername: () => 'x', sessionById: () => ({ cliSessionId: w.saved })
    }
    const deps = new Function(...Object.keys(given), `${wired}\nreturn { conversation, lastWords }`)(...Object.values(given)) as Pick<FinishedSessionsDeps, 'conversation' | 'lastWords'>
    w.start().noteInput('worker', 'lead', START)
    return w
}
test.afterEach(() => tellers.splice(0).forEach((teller) => teller.stop()))

test.describe('T2169 an older answer of another conversation is told as the result', () => {
    test('/resume to an older conversation, or /clear: the lead hears that the conversation changed, once', async () => {
        for (const older of [OLD, []]) {
            const w = world()
            w.live = 'two'
            w.saved = 'two'
            w.turns.two = older
            expect(await w.look(5000)).toBe(1)
            expect.soft(w.told).toEqual([expect.stringContaining(CHANGED)])
            expect(await w.look(3_600_000)).toBe(0)
        }
    })

    test('the record read is not that of the open conversation, or cannot be read: nothing is said about an answer there', async () => {
        const unread = world()
        unread.live = 'two'
        unread.turns.two = [said('user', 2, 'Fix the login'), said('assistant', 4, 'Login fixed.')]
        expect(await unread.look(5000)).toBe(1)
        expect.soft(unread.told).toEqual([expect.stringContaining('Menu fixed.')])
        const failed = world()
        failed.saved = 'two'
        failed.unreadable = true
        expect(await failed.look(5000)).toBe(1)
        expect.soft(failed.told).toEqual([expect.not.stringContaining(CHANGED)])
    })

    test('a name mistyped in the new conversation does not say that the work was dropped', async () => {
        const mistyped = (second: number): ConversationTurn => ({ role: 'system', ts: new Date(START + second * 1000).toISOString(), parts: [{ kind: 'notice', source: 'informational', text: 'Unknown command: /oops' }] }) as unknown as ConversationTurn
        const w = world()
        w.saved = 'two'
        w.turns.two = [mistyped(3)]
        expect(await w.look(5000)).toBe(1)
        expect.soft(w.told).toEqual([expect.stringContaining(CHANGED)])
        const same = world()
        same.turns.one.push(mistyped(3))
        expect(await same.look(5000)).toBe(1)
        expect.soft(same.told).toEqual([expect.stringContaining('Unknown command /oops')])
        const undated = world()
        undated.turns.one.push({ ...mistyped(0), ts: undefined } as unknown as ConversationTurn)
        expect(await undated.look(5000)).toBe(1)
        expect.soft(undated.told).toEqual([expect.stringContaining('Menu fixed.')])
    })

    test('work done before the change, or in the new conversation, is told as it is', async () => {
        const before = world()
        before.turns.one.push(said('user', 1, 'Fix the login'), said('assistant', 3, 'Login fixed.'))
        before.live = 'two'
        expect(await before.look(5000)).toBe(1)
        const after = world()
        after.live = after.saved = 'two'
        after.turns.two = [...OLD, said('user', 2, 'Fix the login'), said('assistant', 4, 'Login fixed.')]
        expect(await after.look(5000)).toBe(1)
        const wholeSeconds = world()
        wholeSeconds.saved = 'two'
        wholeSeconds.turns.two = [said('assistant', -0.9, 'Login fixed.')]
        expect(await wholeSeconds.look(5000)).toBe(1)
        for (const { told } of [before, after, wholeSeconds]) expect(told).toEqual([expect.stringMatching(/\] Login fixed\. \(Sent/)])
    })

    test('the same conversation, or one first learned of after the work was given, reads as before', async () => {
        const same = world()
        expect(await same.look(5000)).toBe(1)
        expect(same.told).toEqual([expect.stringContaining('Menu fixed.')])
        const fresh = world()
        fresh.saved = undefined
        fresh.teller.noteInput('worker', 'lead', START)
        fresh.saved = 'one'
        expect(await fresh.look(5000)).toBe(1)
        expect(fresh.told).toEqual([expect.stringContaining('Menu fixed.')])
    })

    test('it changes while the lead is busy, after a restart, and with the clock moved: one line each time', async () => {
        const busy = world()
        busy.leadBusy = true
        expect(await busy.look(5000)).toBe(0)
        busy.saved = 'two'
        busy.touch()
        busy.leadBusy = false
        expect(await busy.look(5000)).toBe(1)
        expect(busy.told).toEqual([expect.stringContaining(CHANGED)])

        const again = world()
        again.teller.stop()
        again.saved = 'two'
        again.turns.two = [...OLD]
        again.start()
        expect(await again.look(61_000)).toBe(1)
        expect(await again.look(61_000)).toBe(0)
        expect(again.told).toEqual([expect.stringContaining('Idle since CLI Manager restarted.')])

        const back = world()
        back.saved = 'two'
        expect(await back.look(-3_600_000)).toBe(0)
        expect(await back.look(3_605_000)).toBe(1)
        expect(back.told).toHaveLength(1)
    })
})
