import { test, expect } from '@playwright/test'
import type { ConversationSnapshot } from '../../src/shared/conversation'
import { messageRows } from '../../src/renderer/src/components/ChatView/messageRows'
import { reuseUnchangedTurns } from '../../src/renderer/src/components/ChatView/useConversation'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1604 — A chat left open keeps the turns that did not change (useConversation). Whatever happens to the conversation, and
 * in whatever order, it has to show what a chat opened this moment shows. The real ChatView twice over one stand-in record:
 * one stays, the other is made anew after every step, and the turns' HTML of both is compared.
 * T1604_STEPS=<n> and T1604_SEED=<n> walk longer or elsewhere.
 */

const ENTRY = `
import { useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'

const RealDate = Date
let now = RealDate.parse('2026-12-26T03:00:00.000Z')
class PageDate extends RealDate {
    constructor(...args: unknown[]) { super(...((args.length ? args : [now]) as [number])) }
    static now(): number { return now }
}
;(globalThis as { Date: unknown }).Date = PageDate

let seed = 1
const random = (): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const below = (n: number): number => Math.floor(random() * n)
const pick = <T,>(list: readonly T[]): T => list[below(list.length)]
const chance = (p: number): boolean => random() < p

type Any = Record<string, any>
const WORDS = ['alpha', 'bravo', 'delta', 'gamma', 'omega', 'sigma']
let made = 0
const sentence = (): string => pick([
    () => pick(WORDS) + ' ' + pick(WORDS),
    () => '**' + pick(WORDS) + '** and \`' + pick(WORDS) + '.ts\`',
    () => '\`\`\`ts\\nconst ' + pick(WORDS) + ' = ' + below(9) + '\\n\`\`\`',
    () => '| a | b |\\n|---|---|\\n| ' + pick(WORDS) + ' | ' + below(9) + ' |',
    () => '- ' + pick(WORDS) + '\\n- see src/' + pick(WORDS) + '.ts:4'
])()
const tool = (): Any => ({ kind: 'tool', name: pick(['Bash', 'Read', 'Edit', 'TodoWrite']), summary: pick(WORDS), input: JSON.stringify({ command: pick(WORDS) }), output: '', state: 'pending', call_id: 'c' + ++made })
const minutesAgo = (m: number): string => new RealDate(now - m * 60_000).toISOString()
const person = (): Any => ({ role: 'user', ts: chance(0.1) ? null : minutesAgo(below(4000)), parts: [{ kind: 'text', text: sentence() }] })
const answer = (): Any => ({ role: 'assistant', ts: minutesAgo(below(4000)), parts: [...Array.from({ length: below(4) }, tool), { kind: 'text', text: sentence() }] })
const talk = (id: string): Any => ({ id, conversationId: id + '-0', agent: 'claude', unread: below(3), turns: Array.from({ length: 6 + below(8) }, (_, i) => (i % 2 ? answer() : person())), working: false, prompt: null, name: id })
let record: Record<string, Any> = {}
let shown = 'a'
let preferences: Any = {}
let stars: Any[] = []
let threads: Any[] = []
let picked: Any = null
let step = 0
let revision = 0

const kept = <T,>(set: Set<T>) => (listener: T) => { set.add(listener); return () => { set.delete(listener) } }
const changed = new Set<() => void>(), starred = new Set<() => void>(), threaded = new Set<() => void>(), drawn = new Set<() => void>(), picking = new Set<() => void>()
const tell = (set: Set<() => void>): void => { for (const listener of [...set]) listener() }
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

const PAGE = 12
const read = (id: string, limit: number): Any => {
    const r = record[id]
    return structuredClone({ sessionId: id, sessionName: r.name, conversationId: r.conversationId, cwd: '/w', home: '/h', agent: r.agent, inputShown: true, working: r.working, prompt: r.prompt, truncated: false,
        turns: r.turns.slice(-limit), totalTurns: r.unread + r.turns.length, queued: [], unsent: [], meta: null, suggestion: null, revision: ++revision })
}
const transport: Any = {
    // read when asked, handed over later: the record may have moved on by then
    getConversation: async (id: string, limit: number) => { const answered = read(id, limit); if (chance(0.5)) await pause(below(4)); return answered },
    subscribe: (_: string, listener: () => void) => kept(changed)(listener),
    stars: { list: () => stars, subscribe: kept(starred), wanted: () => null, subscribeWanted: () => () => {}, settle: () => {}, star: async () => ({ ok: true }), unstar: async () => ({ ok: true }), note: async () => ({ ok: true }),
        // the one made anew ends a pick when it goes: here only \`pick\` does, so that both have it
        picking: () => picked, subscribePicking: kept(picking), pick: async () => ({ ok: true }), endPicking: () => {} },
    getThreads: async () => structuredClone(threads), subscribeThreads: (_: string, listener: () => void) => kept(threaded)(listener),
    fork: async () => ({ status: 'rejected', reason: 'failed', message: '' }),
    send: async () => ({ status: 'sent' }), listCommands: async () => [], listBackgroundTasks: async () => ({ tasks: [], moreRunning: 0, serverTime: '' }), searchFiles: async () => [], getImage: async () => null, openFile: () => {}, openLink: () => {}
}

const swap = (text: string): string => { const from = WORDS.find((word) => text.includes(word)); return from ? text.replace(from, pick(WORDS.filter((word) => word !== from))) : text + '.' }
const someTurn = (): Any | undefined => pick(record[shown].turns)
const setOrDrop = (turn: Any | undefined, key: string, value: unknown): void => { if (!turn) return; if (key in turn && chance(0.5)) delete turn[key]; else turn[key] = value }
/** what can happen to a conversation; \`true\`: its record changed, so the app says so */
const OPS: Record<string, () => boolean | void> = {
    answerGrows: () => { const last = record[shown].turns.at(-1); if (last) last.parts.push(chance(0.5) ? tool() : { kind: 'text', text: sentence() }); return true },
    sameLength: () => { const part = pick(someTurn()?.parts ?? [{}]) as Any; if (part.text) part.text = swap(part.text); else if (part.output) part.output = swap(part.output); return true },
    toolResult: () => { const tools = record[shown].turns.flatMap((turn: Any) => turn.parts.filter((part: Any) => part.kind === 'tool')); const one = pick(tools) as Any; if (one) { one.output = pick(WORDS); one.state = pick(['ok', 'error']); if (one.state === 'error') one.error = true; else delete one.error } return true },
    toolCut: () => { const tools = record[shown].turns.flatMap((turn: Any) => turn.parts.filter((part: Any) => part.kind === 'tool')); const one = pick(tools) as Any; if (one) { one.output_ref = one.call_id; one.output_size = 5000 + below(9) } return true },
    manyTools: () => { const turn = someTurn(); if (turn?.role === 'assistant') turn.parts = [...Array.from({ length: 60 + below(10) }, tool), { kind: 'text', text: sentence() }]; return true },
    nextTurn: () => { const turns = record[shown].turns; turns.push(turns.at(-1)?.role === 'user' ? answer() : person()); if (turns.length > 26) { turns.splice(0, 10); record[shown].unread += 10 } return true },
    rewind: () => { const turns = record[shown].turns; turns.splice(Math.max(0, turns.length - 1 - below(4))); return true },
    branch: () => { const turns = record[shown].turns; const from = Math.max(0, turns.length - 1 - below(4)); for (let at = from; at < turns.length; at++) turns[at] = turns[at].role === 'user' ? person() : answer(); return true },
    compacted: () => { const turns = record[shown].turns; const gone = 1 + below(3); turns.splice(0, gone, { role: 'user', ts: minutesAgo(1), parts: [{ kind: 'compact', text: sentence() }] }); if (chance(0.5)) record[shown].unread += gone - 1; return true },
    slides: () => { const turns = record[shown].turns; turns.shift(); turns.push(answer()); return true },
    trade: () => { const turns = record[shown].turns; const at = below(turns.length - 1); if (turns.length > 1) [turns[at], turns[at + 1]] = [turns[at + 1], turns[at]]; return true },
    resumed: () => { record[shown] = { ...talk(shown), conversationId: shown + '-' + ++made }; return true },
    sameWordsElsewhere: () => { record[shown].conversationId = shown + '-' + ++made; return true },
    sentBy: () => { setOrDrop(someTurn(), 'via', { kind: 'api', from: pick(WORDS) }); return true },
    briefed: () => { setOrDrop(someTurn(), pick(['threadBrief', 'botPreamble']), sentence()); return true },
    ended: () => { const turn = someTurn(); if (turn?.role === 'assistant') { setOrDrop(turn, 'done', { at: minutesAgo(below(3000)), ms: below(90_000) }); setOrDrop(turn, 'end_ts', minutesAgo(below(3000))) } return true },
    recapped: () => { setOrDrop(someTurn(), 'recap', sentence()); return true },
    failed: () => { const part = someTurn()?.parts.at(-1); if (part?.kind === 'text') setOrDrop(part, 'error', true); return true },
    narrated: () => { const part = someTurn()?.parts.at(-1); if (part?.kind === 'text') setOrDrop(part, 'phase', pick(['commentary', 'final_answer'])); return true },
    working: () => { record[shown].working = !record[shown].working; return true },
    asked: () => { record[shown].prompt = record[shown].prompt ? null : { agent: 'claude', kind: 'question', question: 'Which?', context: [], options: [{ index: 0, number: 1, label: pick(WORDS), selected: true }], multi: false, answerable: true, dialog: 'd', signature: 's' + ++made }; return true },
    agent: () => { record[shown].agent = pick(['claude', 'codex', 'agy']); return true },
    renamed: () => { record[shown].name = pick(WORDS); return true },
    star: () => { const r = record[shown]; const at = below(r.turns.length); const turn = r.turns[at]; if (stars.length && chance(0.4)) stars = stars.slice(1); else if (turn) { const written = turn.parts.flatMap((part: Any) => (part.kind === 'text' ? [part.text] : [])).join('\\n\\n'); let hash = 0x811c9dc5; for (const unit of written.split('')) hash = Math.imul(hash ^ unit.charCodeAt(0), 0x01000193); stars = [{ id: 'star' + ++made, conversationId: r.conversationId, role: turn.role, turnTs: turn.ts, turnIndex: r.unread + at, words: { hash: hash >>> 0, length: written.length } }, ...stars] } tell(starred) },
    thread: () => { const r = record[shown]; const at = below(r.turns.length); const turn = r.turns[at]; const one = pick(threads) as Any; if (one && chance(0.6)) { const next = { ...one, status: pick(['working', 'waiting', 'idle']), replies: below(5) }; if (chance(0.5)) next.lastActivityAt = now - below(9) * 60_000; threads = threads.map((item) => (item === one ? next : item)) } else if (turn?.role === 'assistant') threads = [...threads.slice(-3), { childId: 't' + ++made, name: pick(WORDS), turnTs: turn.ts, turnIndex: r.unread + at, forkedAt: 1, status: 'idle', lastActivityAt: now, replies: 0 }]; tell(threaded) },
    pick: () => { const star = pick(stars) as Any; picked = picked || !star ? null : { sessionId: shown, starId: star.id, first: star }; tell(picking) },
    silent: () => { const turn = someTurn(); if (turn?.role === 'user') setOrDrop(turn, 'done', { at: minutesAgo(below(3000)), ms: below(90_000), noReply: true }); return true },
    settings: () => { preferences = { ...preferences, foldWork: chance(0.5), progressReports: chance(0.5), otherSessionMessages: pick(['dim', 'hide']) }; tell(drawn) },
    hook: () => {
        const turn = person()
        turn.parts.splice(0, chance(0.5) ? 1 : 0, { kind: 'hook', text: '[Build] ' + sentence() })
        record[shown].turns.push(turn)
        return true
    },
    taskResult: () => {
        const turn = person()
        const task = { id: 'task-' + ++made, title: pick(WORDS), agent: 'worker', model: null, status: 'completed', duration_ms: 2100, turns: 2, tool_calls: 1, tokens: 50, result: sentence() }
        turn.parts.push({ kind: 'task_result', tasks: [task] })
        if (chance(0.5)) turn.parts.unshift({ kind: 'hook', text: '[Build] ' + sentence() })
        record[shown].turns.push(turn)
        return true
    },
    visibility: () => {
        const action = () => pick(['show', 'dim', 'hide'])
        preferences = { ...preferences, messageVisibility: { hook: action(), taskResult: action(), other: action() },
            hideRules: [{ id: 'rule', name: 'Build', text: pick(['[Build]', 'alpha']), match: pick(['startsWith', 'contains']), enabled: chance(0.8), action: pick(['dim', 'hide']) }] }
        tell(drawn)
    },
    nextDay: () => { now += (1 + below(30)) * 3_600_000; return true },
    otherSession: () => { shown = shown === 'a' ? 'b' : 'a'; tell(drawn) }
}
const NAMES = Object.keys(OPS)

let frame = 0

function Page() {
    useSyncExternalStore((listener) => kept(drawn)(() => { frame++; listener() }), () => frame)
    const view = (name: string, key: string) => <div data-chat={name} data-step={step} style={{ width: 700, height: 500, position: 'relative' }}>
        <ChatView key={key} sessionId={shown} transport={transport as never} preferences={preferences} turnPage={PAGE} focusOnShow={false} onOpenTerminal={() => {}} /></div>
    return <>{view('kept', 'kept')}{view('new', 'new-' + step)}</>
}

/** An attribute that came later is written last: the same element, so they are read in the order of their names. */
const written = (node: Node): string => {
    if (!(node instanceof Element)) return node.textContent ?? ''
    const attributes = [...node.attributes].map(({ name, value }) => ' ' + name + '=' + JSON.stringify(value)).sort().join('')
    return '<' + node.localName + attributes + '>' + [...node.childNodes].map(written).join('') + '</>'
}
/** Clocks that count on their own ("5m ago", "Working… 3s") started at different times in the two. */
/** Nothing until the page is drawn for this step. */
const turnsOf = (name: string): string => [...document.querySelectorAll('[data-chat="' + name + '"][data-step="' + step + '"] .chat-column > :is([data-testid="chat-turn"], [data-testid="chat-older-note"], [data-testid="chat-no-turns-yet"], [data-testid="chat-filtered-out"], [data-testid="chat-hidden"])')]
    .map(written).join('\\n').replace(/just now|\\d+[mhd] ago/g, 'AGO').replace(/Working…[^<]*/g, 'Working…')

Object.assign(window, {
    api: new Proxy({}, { get: () => () => () => {} }),
    times: async (at?: string): Promise<{ kept: string[]; fresh: string[] }> => {
        if (at) now = RealDate.parse(at)
        const turns = [0, 60, 1500, 530_000].flatMap((ago) => {
            const ts = new RealDate(RealDate.parse('2026-12-31T14:58:00.000Z') - ago * 60_000).toISOString()
            return [{ role: 'user', ts, parts: [{ kind: 'text', text: 'ask ' + ago }] }, { role: 'assistant', ts, parts: [{ kind: 'text', text: 'said ' + ago }], done: { at: ts, ms: 1000 } }]
        })
        shown = 'a'; preferences = {}; stars = []; threads = []; picked = null; step++
        record = { a: { ...talk('a'), conversationId: 'times', unread: 0, name: 'a', turns }, b: talk('b') }
        tell(drawn); tell(changed)
        const seen = (name: string): string[] => [...document.querySelectorAll('[data-chat="' + name + '"] .chat-turn')].flatMap((turn) => [turn, ...turn.querySelectorAll('.chat-turn-agent, .chat-turn-done')]).flatMap((element) => [(element as HTMLElement).title, element.classList.contains('chat-turn-done') ? element.textContent ?? '' : '']).filter(Boolean)
        // both read again: long enough for either, so a chat that stayed as it was is seen as it is
        const until = performance.now() + 1500
        while (performance.now() < until && !(turnsOf('new') && turnsOf('new') === turnsOf('kept'))) await pause(5)
        return { kept: seen('kept'), fresh: seen('new') }
    },
    walk: async (from: number, steps: number): Promise<Any> => {
        seed = from
        record = { a: talk('a'), b: talk('b') }
        stars = []; threads = []; picked = null; shown = 'a'; preferences = {}; step++
        tell(drawn); tell(changed); tell(starred); tell(threaded); tell(picking)
        const ran: Record<string, number> = {}
        const recent: string[] = []
        let compared = 0
        for (let at = 0; at < steps; at++) {
            const many = 1 + below(3)
            for (let n = 0; n < many; n++) {
                const name = pick(NAMES)
                ran[name] = (ran[name] ?? 0) + 1
                recent.push(at + ':' + name)
                if (OPS[name]()) tell(changed)
                // sometimes the next change comes while the last one is still being read
                if (chance(0.5)) await pause(below(3))
            }
            step++
            tell(drawn)
            const until = performance.now() + 3000
            for (;;) {
                await pause(0)
                const fresh = turnsOf('new')
                if (fresh && fresh === turnsOf('kept')) { compared++; break }
                if (performance.now() > until) return { compared, ran, recent: recent.slice(-8), kept: turnsOf('kept'), fresh }
            }
        }
        return { compared, ran }
    }
})
record = { a: talk('a'), b: talk('b') }
createRoot(document.getElementById('root')!).render(<Page />)
`

interface Walk { compared: number; ran: Record<string, number>; recent?: string[]; kept?: string; fresh?: string }
type Walker = Window & { walk(seed: number, steps: number): Promise<Walk>; times(at?: string): Promise<{ kept: string[]; fresh: string[] }> }

const STEPS = Number(process.env.T1604_STEPS ?? 250)
const FIRST_SEED = Number(process.env.T1604_SEED ?? 1)
let view: ComponentPage
test.beforeAll(async () => { view = await openComponentPage(ENTRY) })
test.afterAll(async () => view.close())

test('T1604 unchanged mixed turns reuse every piece as rules and neighbouring answers change', () => {
    const before: ConversationSnapshot = {
        sessionId: 's', agent: 'claude', totalTurns: 2, truncated: false, working: false, prompt: null, queued: [], meta: null, revision: 1,
        turns: [
            { role: 'user', ts: null, parts: [
                { kind: 'hook', text: '[Build] started' },
                { kind: 'text', text: 'Run tests' },
                { kind: 'task_result', tasks: [{ id: 'task', title: 'Tests', agent: 'worker', model: null, status: 'completed', duration_ms: 1000, turns: 1, tool_calls: 1, tokens: 50, result: 'OK' }] },
                { kind: 'text', text: 'Report back' }
            ] },
            { role: 'assistant', ts: null, parts: [{ kind: 'text', text: 'Running' }] }
        ]
    }
    const first = messageRows(before.turns, {})
    const update = structuredClone(before)
    update.turns[1].parts = [{ kind: 'text', text: 'Done' }]
    const next = reuseUnchangedTurns(before, update)
    const rows = messageRows(next.turns, {
        messageVisibility: { taskResult: 'hide' },
        hideRules: [{ id: 'rule', name: 'Build', text: '[Build]', enabled: true, match: 'startsWith', action: 'dim' }]
    })
    expect(first[0].map(row => row.decision.action)).toEqual(['show', 'show', 'show', 'show'])
    expect(rows[0].map(row => row.decision.action)).toEqual(['dim', 'show', 'hide', 'show'])
    rows[0].forEach((row, i) => expect(row.turn).toBe(first[0][i].turn))
    expect(rows[1][0].turn).toBe(update.turns[1])
    const changed = structuredClone(next)
    const result = changed.turns[0].parts[2]
    if (result.kind !== 'task_result') throw new Error('Expected a task result')
    result.tasks[0].title = 'Build'
    const fresh = messageRows(reuseUnchangedTurns(next, changed).turns, {})
    expect(fresh[0][2].turn).not.toBe(rows[0][2].turn)
    expect(fresh[0][2].turn.parts).toEqual([result])
})

for (const seed of [FIRST_SEED, FIRST_SEED + 1, FIRST_SEED + 2]) {
    test(`T1604 the chat left open shows what one opened now shows, walk ${seed}`, async () => {
        const walk = await view.page.evaluate(([from, steps]) => (window as unknown as Walker).walk(from, steps), [seed, STEPS] as const)
        const at = walk.kept === undefined ? -1 : [...walk.kept].findIndex((letter, index) => letter !== walk.fresh?.[index])
        expect({ after: walk.recent, kept: walk.kept?.slice(Math.max(0, at - 120), at + 120) }, 'the two chats differ').toEqual({ after: undefined, kept: undefined })
        expect(walk.compared).toBe(STEPS)
        expect(Object.keys(walk.ran).length).toBeGreaterThan(25)
        expect(Object.keys(walk.ran)).toEqual(expect.arrayContaining(['hook', 'taskResult', 'visibility']))
        console.log(`walk ${seed}: ${walk.compared} comparisons`)
    })
}

test('T1604 the times in a chat left open follow the day, the time zone and the language', async () => {
    const system = await view.page.context().newCDPSession(view.page)
    const read = (at?: string) => view.page.evaluate((now) => (window as unknown as Walker).times(now), at)
    const seen: string[] = []
    const look = async (at?: string): Promise<void> => {
        const { kept, fresh } = await read(at)
        expect(fresh.length).toBeGreaterThan(10)
        expect(kept).toEqual(fresh)
        seen.push(JSON.stringify(kept))
    }
    await system.send('Emulation.setLocaleOverride', { locale: 'en-US' })
    await system.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Seoul' })
    await look('2026-12-31T14:59:00.000Z')
    // midnight, and the new year, in Seoul
    await look('2026-12-31T15:01:00.000Z')
    for (const timezoneId of ['America/New_York', 'Asia/Kathmandu', 'Europe/Berlin']) {
        await system.send('Emulation.setTimezoneOverride', { timezoneId })
        await look()
    }
    for (const locale of ['ko-KR', 'de-DE', 'ar-EG']) {
        await system.send('Emulation.setLocaleOverride', { locale })
        await look()
    }
    expect(new Set(seen).size, 'each change is one the times show').toBe(seen.length)
})
