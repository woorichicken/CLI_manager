import { test, expect } from '@playwright/test'
import type { PromptMenu } from '../../src/shared/conversation'
import type { SessionScreenState, SessionScreenStatus } from '../../src/shared/types'
import { treeFromRows } from '../../src/renderer/src/utils/board'
import { displayFromOldBoard } from '../../src/renderer/src/utils/board'
import { answersOnCard, belowCounts, botsElsewhere, byBotThenOldest, CARD_CONTEXT_LINES, idsUnderBots, passingTreeRows, pathTo, waitingOutsideBots, workScopeOf, workTreeRows, workTurns } from '../../src/renderer/src/utils/work'
import { applyYourTurn, checkYourTurn, parseYourTurn, YOUR_TURN_KEY, YOUR_TURN_MAX, yourTurnAt, type YourTurnMarks } from '../../src/renderer/src/utils/yourTurn'
import { questionDrafts, sendAnswer, wordsAreFor, writeAnswer } from '../../src/renderer/src/utils/questionDrafts'
import { noteYourTurn } from '../../src/renderer/src/hooks/useYourTurn'
import { LAST_WORDS_MAX, lastWordsOf } from '../../src/renderer/src/hooks/useLastWords'

/**
 * T1821 — the Work tab's pure parts, without Electron: which sessions a bot speaks for and the yellow number beside
 * Everything, «your turn» kept past the first look, which questions a card answers, the opened tree's rows, and an
 * agent's last words.
 */

const status = (sessionId: string, state: SessionScreenState, extra: Partial<SessionScreenStatus> = {}): SessionScreenStatus => ({ sessionId, state, ...extra } as SessionScreenStatus)

const ROOTS = treeFromRows([
    { id: 'bot', depth: 0 }, { id: 'lead', depth: 1 }, { id: 'w1', depth: 2 }, { id: 'w2', depth: 2 },
    { id: 'other', depth: 0 }, { id: 'o1', depth: 1 }, { id: 'bot2', depth: 1 }, { id: 'b2w', depth: 2 }
])
const STATES: Record<string, SessionScreenState> = { bot: 'waiting', w1: 'waiting', w2: 'done', o1: 'waiting', b2w: 'waiting', loose: 'waiting', lead: 'working' }
const stateOf = (id: string): SessionScreenState => STATES[id] ?? 'idle'
const isBot = (id: string): boolean => id === 'bot' || id === 'bot2' || id === 'solo-bot'
const ALL = ['bot', 'lead', 'w1', 'w2', 'other', 'o1', 'bot2', 'b2w', 'loose', 'solo-bot']

test.describe('T1821 work — bots', () => {
    test('bots first until Everything is picked; without a bot there is only everything', () => {
        expect(workScopeOf(null, true)).toBe('bots')
        expect(workScopeOf('all', true)).toBe('all')
        expect(workScopeOf('bots', false)).toBe('all')
        expect(workScopeOf('nonsense', true)).toBe('bots')
    })

    test('the yellow number counts the waiting sessions no bot has under it', () => {
        const under = idsUnderBots(ROOTS, isBot)
        expect([...under].sort()).toEqual(['b2w', 'bot', 'bot2', 'lead', 'w1', 'w2'])
        // o1 (under a plain lead) and loose; not the bots, nor w1 and b2w under them
        expect(waitingOutsideBots(ALL, stateOf, isBot, under)).toBe(2)
    })

    test('what is below a bot, and questions: bots first, then the longest wait', () => {
        expect(belowCounts(ROOTS[0], stateOf)).toEqual({ total: 3, waiting: 1, error: 0, done: 1, working: 1 })
        expect(belowCounts(undefined, stateOf).total).toBe(0)
        const since: Record<string, number> = { w1: 50, o1: 10, bot: 90 }
        expect(['w1', 'loose', 'o1', 'bot'].sort(byBotThenOldest(isBot, id => since[id]))).toEqual(['bot', 'o1', 'w1', 'loose'])
    })
})

test.describe('T1821 work — your turn', () => {
    const ended = applyYourTurn({}, [status('a', 'done', { unseenSince: 100 })])

    test('a turn that ended unseen stays after it was looked at, until Done', () => {
        expect(yourTurnAt(ended, 'a')).toBe(100)
        const seen = applyYourTurn(ended, [status('a', 'idle')])
        expect(yourTurnAt(seen, 'a')).toBe(100)
        const checked = checkYourTurn(seen, 'a', 100)
        expect(yourTurnAt(checked, 'a')).toBeNull()
        // the same ended turn told again does not come back, the next one does
        expect(yourTurnAt(applyYourTurn(checked, [status('a', 'done', { unseenSince: 100 })]), 'a')).toBeNull()
        expect(yourTurnAt(applyYourTurn(checked, [status('a', 'done', { unseenSince: 200 })]), 'a')).toBe(200)
    })

    test('answered (a new turn, then quiet) it goes; a silent notice turn brings it back; a question replaces it', () => {
        const working = applyYourTurn(ended, [status('a', 'working')])
        expect(yourTurnAt(working, 'a')).toBeNull()
        expect(yourTurnAt(applyYourTurn(working, [status('a', 'idle')]), 'a')).toBeNull()
        expect(yourTurnAt(applyYourTurn(working, [status('a', 'idle', { noReply: true } as Partial<SessionScreenStatus>)]), 'a')).toBe(100)
        expect(yourTurnAt(applyYourTurn(ended, [status('a', 'waiting')]), 'a')).toBeNull()
    })

    test('Done is for the turn that was on screen: one that ended since stays', () => {
        const newer = applyYourTurn(ended, [status('a', 'done', { unseenSince: 250 })])
        expect(checkYourTurn(newer, 'a', 100)).toBe(newer)
        expect(yourTurnAt(checkYourTurn(newer, 'a', 250), 'a')).toBeNull()
    })

    test("another window's late storage event does not bring back what was checked off here since", () => {
        const store = new Map<string, string>()
        const scope = globalThis as { localStorage?: unknown; window?: unknown }
        const before = { localStorage: scope.localStorage, window: scope.window }
        let onStorage: (event: { key: string; newValue: string | null }) => void = () => undefined
        const set = (name: 'localStorage' | 'window', value: unknown): void => void Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
        set('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) })
        set('window', { addEventListener: (_type: string, listener: typeof onStorage) => { onStorage = listener } })
        // what the page is drawn from, without drawing it
        const react = require('react') as { useSyncExternalStore: unknown }
        const real = react.useSyncExternalStore
        react.useSyncExternalStore = (_subscribe: unknown, read: () => unknown) => read()
        const file = require.resolve('../../src/renderer/src/hooks/useYourTurn')
        try {
            // a window of its own
            delete require.cache[file]
            const mine = require(file) as typeof import('../../src/renderer/src/hooks/useYourTurn')
            mine.noteYourTurn([status('a', 'done', { unseenSince: 100 }), status('b', 'done', { unseenSince: 110 })])
            const theirs = JSON.stringify(checkYourTurn(parseYourTurn(store.get(YOUR_TURN_KEY)!), 'b', 110))
            store.set(YOUR_TURN_KEY, theirs)
            mine.markYourTurnDone('a', 100)
            onStorage({ key: YOUR_TURN_KEY, newValue: theirs })
            expect(mine.useYourTurn()).toEqual({ a: { at: 100, checked: true }, b: { at: 110, checked: true } })
        } finally {
            delete require.cache[file]
            react.useSyncExternalStore = real
            set('localStorage', before.localStorage)
            set('window', before.window)
        }
    })

    test("another window's Done is not written over", () => {
        const store = new Map<string, string>()
        const before = (globalThis as { localStorage?: unknown }).localStorage
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) } })
        try {
            noteYourTurn([status('a', 'done', { unseenSince: 100 }), status('b', 'done', { unseenSince: 110 })])
            store.set(YOUR_TURN_KEY, JSON.stringify(checkYourTurn(parseYourTurn(store.get(YOUR_TURN_KEY)!), 'a', 100)))
            noteYourTurn([status('c', 'done', { unseenSince: 120 })])
            expect(parseYourTurn(store.get(YOUR_TURN_KEY)!)).toEqual({ a: { at: 100, checked: true }, b: { at: 110 }, c: { at: 120 } })
        } finally {
            Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: before })
        }
    })

    test('a change that means nothing keeps the object; the oldest go past the cap; a bad saved value is dropped', () => {
        expect(applyYourTurn(ended, [status('b', 'idle'), status('c', 'working')])).toBe(ended)
        const many = applyYourTurn({}, Array.from({ length: YOUR_TURN_MAX + 5 }, (_, i) => status(`s${i}`, 'done', { unseenSince: i + 1 })))
        expect(Object.keys(many)).toHaveLength(YOUR_TURN_MAX)
        expect(yourTurnAt(many, 's0')).toBeNull()
        expect(yourTurnAt(many, `s${YOUR_TURN_MAX + 4}`)).toBe(YOUR_TURN_MAX + 5)
        for (const raw of [null, 'x', '[]', '3', '{"a":3,"b":{"at":"1"},"c":null}']) expect(parseYourTurn(raw)).toEqual({})
        expect(parseYourTurn(JSON.stringify(checkYourTurn(ended, 'a', 100)))).toEqual({ a: { at: 100, checked: true } })
    })

    test('requests, failed and finished turns; one row for a session that asked in the inbox', () => {
        const marks: YourTurnMarks = { w2: { at: 30 }, lead: { at: 5 }, other: { at: 20 }, gone: { at: 99 } }
        const request = { id: 'r1', sessionId: 'w2', kind: 'login', text: 'Log in', at: 40, createdAt: 40, client: 'x' } as const
        const turns = workTurns({
            ids: [...ALL, 'broken'], marks, isBot, since: () => 7,
            requests: [request, { ...request, id: 'r2', readAt: 41 }, { ...request, id: 'r3', sessionId: 'gone' }],
            stateOf: id => (id === 'broken' ? 'error' : stateOf(id))
        })
        // w2 has its request only; lead works now; gone is not listed
        expect(turns.map(turn => [turn.kind, turn.id])).toEqual([['request', 'w2'], ['finished', 'other'], ['error', 'broken']])
    })
})

test.describe('T1821 work — questions, the tree and last words', () => {
    const prompt = (extra: Partial<PromptMenu> = {}): PromptMenu => ({ agent: 'claude', kind: 'question', question: 'Which?', context: [], options: [], multi: false, answerable: true, dialog: 'd', signature: 's', ...extra })

    test('a card answers a plain single choice only', () => {
        expect(answersOnCard(prompt())).toBe(true)
        expect(answersOnCard(prompt({ context: ['two lines', 'above it'] }))).toBe(true)
        expect(answersOnCard(prompt({ steps: [{ label: 'A', answered: false }] }))).toBe(true)
        for (const extra of [
            { answerable: false }, { multi: true }, { kind: 'permission' as const, context: ['rm -rf build'] }, { kind: 'trust' as const }, { kind: 'menu' as const }, { kind: 'plan' as const }, { kind: 'review' as const }, { preview: ['x'] },
            { steps: [{ label: 'A', answered: false }, { label: 'B', answered: false }] },
            { context: Array.from({ length: CARD_CONTEXT_LINES + 1 }, () => 'line') }
        ]) expect(answersOnCard(prompt(extra)), JSON.stringify(extra)).toBe(false)
    })

    test('an opened tree: folded branches are one row that still says what is under it', () => {
        expect(workTreeRows(ROOTS[0], () => false)).toEqual([
            { id: 'bot', depth: 0, below: ['lead', 'w1', 'w2'], open: true },
            { id: 'lead', depth: 1, below: ['w1', 'w2'], open: false }
        ])
        expect(workTreeRows(ROOTS[0], () => true).map(row => [row.id, row.depth])).toEqual([['bot', 0], ['lead', 1], ['w1', 2], ['w2', 2]])
        expect(pathTo(ROOTS[0], 'w2')).toEqual(['bot', 'lead', 'w2'])
        expect(pathTo(ROOTS[0], 'o1')).toEqual([])
    })

    test('the last paragraph of the last answer, as one plain line', () => {
        const turn = (role: 'user' | 'assistant', text: string, extra = {}) => ({ role, ts: null, parts: [{ kind: 'text' as const, text, ...extra }] })
        expect(lastWordsOf({ turns: [turn('user', 'go'), turn('assistant', 'Rebuilt **1.2M** docs.\n\n- Drop the `old` index\n  or [keep](x) it?')] })).toBe('Drop the old index or keep it?')
        expect(lastWordsOf({ turns: [turn('assistant', 'Said'), turn('user', 'and?'), turn('assistant', 'API error', { error: true })] })).toBe('Said')
        expect(lastWordsOf({ turns: [turn('assistant', 'x'.repeat(LAST_WORDS_MAX + 50))] })).toHaveLength(LAST_WORDS_MAX)
        expect(lastWordsOf({ turns: [] })).toBe('')
        expect(lastWordsOf(null)).toBe('')
    })
})

test.describe('T1821 work — waiting for the last words', () => {
    const file = require.resolve('../../src/renderer/src/hooks/useLastWords')
    const scope = globalThis as unknown as { window?: unknown; setTimeout: unknown; clearTimeout: unknown }
    const real = { window: scope.window, setTimeout: scope.setTimeout, clearTimeout: scope.clearTimeout }
    let now = 0
    let timers: Array<{ at: number; run: () => void }> = []
    let asked: string[] = []
    let store: typeof import('../../src/renderer/src/hooks/useLastWords')

    const settled = (): Promise<void> => new Promise(resolve => { setImmediate(resolve) })
    const goTo = async (at: number): Promise<void> => {
        now = at
        const due = timers.filter(timer => timer.at <= now)
        timers = timers.filter(timer => timer.at > now)
        for (const timer of due) timer.run()
        await settled()
    }

    test.beforeEach(() => {
        now = 0
        timers = []
        asked = []
        // 'stuck' never answers
        scope.window = { api: { getConversation: (id: string) => {
            asked.push(id)
            return id === 'stuck' ? new Promise(() => undefined) : Promise.resolve({ turns: [{ role: 'assistant', ts: null, parts: [{ kind: 'text', text: `words of ${id}` }] }] })
        } } }
        scope.setTimeout = (run: () => void, ms: number) => { const timer = { at: now + ms, run }; timers.push(timer); return timer }
        scope.clearTimeout = (timer: unknown) => { timers = timers.filter(one => one !== timer) }
        delete require.cache[file]
        store = require(file)
    })
    test.afterEach(() => {
        delete require.cache[file]
        Object.assign(scope, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout })
        if (real.window === undefined) delete scope.window
        else scope.window = real.window
    })

    test('ten seconds from when the row began to wait, the queue included, there is nothing left to wait for', async () => {
        store.wantLastWords({ id: 'stuck', turn: '1', version: '1:a' })
        await goTo(4000)
        store.wantLastWords({ id: 'stuck2', turn: '1', version: '1:a' })
        store.wantLastWords({ id: 'stuck', turn: '2', version: '2:a' })
        await goTo(9000)
        // more output does not begin the wait again
        store.wantLastWords({ id: 'stuck', turn: '2', version: '2:b' })
        await goTo(13_900)
        expect(store.lastWordsNow('stuck').turn).toBeNull()
        await goTo(14_000)
        expect(store.lastWordsNow('stuck')).toEqual({ words: '', turn: '2' })
    })

    test('T1919 four sessions can read together but two versions of one session never race', async () => {
        const releases: Array<() => void> = []
        scope.window = { api: { getConversation: (id: string) => {
            asked.push(id)
            return new Promise(resolve => releases.push(() => resolve({ turns: [] })))
        } } }
        for (const id of ['a', 'b', 'c', 'd', 'e']) store.wantLastWords({ id, turn: '1', version: '1:a' })
        await settled()
        expect(asked).toEqual(['a', 'b', 'c', 'd'])
        store.wantLastWords({ id: 'a', turn: '2', version: '2:a' })
        releases[1]()
        await settled()
        expect(asked).toEqual(['a', 'b', 'c', 'd', 'e'])
        releases[2]()
        await settled()
        expect(asked).toHaveLength(5)
        releases[0]()
        await settled()
        expect(asked.at(-1)).toBe('a')
        expect(store.lastWordsNow('a').turn).toBeNull()
        releases.slice(3).forEach(release => release())
        await settled()
        expect(store.lastWordsNow('a').turn).toBe('2')
    })

    test('T1919 a silent Mac cannot take all four reads ahead of the next Mac', async () => {
        scope.window = { api: { getConversation: (id: string) => {
            asked.push(id)
            return id.startsWith('offline') ? new Promise(() => undefined) : Promise.resolve({ turns: [] })
        } } }
        for (let i = 0; i < 30; i++) store.wantLastWords({ id: 'offline' + i, host: 'silent', turn: '1', version: '1' })
        for (let i = 0; i < 30; i++) store.wantLastWords({ id: 'ok' + i, host: 'ready', turn: '1', version: '1' })
        await settled()
        expect(store.lastWordsNow('ok29').turn).toBe('1')
        expect(store.lastWordsNow('offline0').turn).toBeNull()
        await goTo(10_000)
        expect(store.lastWordsNow('offline29').turn).toBe('1')
        expect(asked.filter(id => id.startsWith('offline'))).toHaveLength(4)
    })

    test('sessions that keep printing do not push each other back: each gets its turn', async () => {
        for (let at = 0; at <= 12_000; at += 3000) {
            await goTo(at)
            for (const id of ['stuck', 'b', 'c']) store.wantLastWords({ id, turn: '1', version: `1:${at}` })
        }
        expect(asked.slice(0, 3)).toEqual(['stuck', 'b', 'c'])
        expect(store.lastWordsNow('b')).toEqual({ words: 'words of b', turn: '1' })
        expect(store.lastWordsNow('c')).toEqual({ words: 'words of c', turn: '1' })
    })
})

test.describe('T1821 work — an answer being written', () => {
    test('kept by session and question, sent once, back when it was not taken', async () => {
        writeAnswer('q1', 'which', 'both')
        expect(questionDrafts.get('q1').text).toBe('both')
        // the question changed under it: said once, then the words are the new one's
        expect(wordsAreFor('q1', 'other')).toBe(false)
        expect(questionDrafts.get('q1').status.changed).toBe(true)
        expect(wordsAreFor('q1', 'other')).toBe(true)
        let sent = 0
        let taken: (value: boolean) => void = () => undefined
        const deliver = (): Promise<boolean> => { sent++; return new Promise(resolve => { taken = resolve }) }
        const first = sendAnswer('q1', 'other', deliver)
        await sendAnswer('q1', 'other', deliver)
        expect(sent).toBe(1)
        taken(false)
        await first
        expect(questionDrafts.get('q1')).toMatchObject({ text: 'both', status: { sending: false } })
        await sendAnswer('q1', 'other', async () => true)
        expect(questionDrafts.get('q1').text).toBe('')
    })
})

test.describe('T1821 work — rows', () => {
    test('a filter keeps each session under the lead it belongs to', () => {
        const only = (...wanted: string[]) => (id: string): boolean => wanted.includes(id)
        expect(passingTreeRows(ROOTS[0], only('w2')).map(row => [row.id, row.depth])).toEqual([['bot', 0], ['lead', 1], ['w2', 2]])
        expect(passingTreeRows(ROOTS[0], only('lead')).map(row => row.id)).toEqual(['bot', 'lead'])
        expect(passingTreeRows(ROOTS[0], only('o1'))).toEqual([])
    })

    test("another Mac's bot taken off the sidebar is off here too", () => {
        const face = (session: { id: string }) => (session.id === 'own' ? undefined : { hostId: 'mini', name: session.id })
        expect(botsElsewhere([{ id: 'own' }, { id: 'chief' }, { id: 'ops' }], face, ['mini/ops', 'chief']).map(bot => bot.key)).toEqual(['mini/chief'])
    })

    test("the Board's two saved choices become one: only what was changed, and off wins", () => {
        const from = (lead: object | null, byStatus: object | null) => displayFromOldBoard(key => {
            const value = key === 'board-display-lead' ? lead : key === 'board-display-status' ? byStatus : null
            return value && JSON.stringify(value)
        })
        expect(from(null, null)).toBeNull()
        const untouched = { lastLine: true, counts: true, leadName: true, time: true, agentLogo: false, sessionId: false, tags: false, workspace: false }
        expect(from({}, {})).toEqual(untouched)
        expect(from(null, { lastLine: false, sessionId: true })).toEqual({ ...untouched, lastLine: false, sessionId: true })
        expect(from({ sessionId: true, time: false }, { sessionId: false })).toEqual({ ...untouched, time: false })
        expect(from({ sessionId: true }, { sessionId: true, lastLine: false })).toEqual({ ...untouched, sessionId: true, lastLine: false })
    })
})
