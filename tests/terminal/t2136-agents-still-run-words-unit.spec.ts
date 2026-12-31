import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import os from 'os'
import { join } from 'path'
import ts from 'typescript'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import * as finished from '../../src/main/FinishedSessions'
import { hookSaysRunning } from '../../src/main/hookRunning'
import { maskSecretLines } from '../../src/main/maskSecrets'
import { screenBackground } from '../../src/main/screenLines'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { chatAgentOf, type ConversationTurn } from '../../src/shared/conversation'
import { tellsParentWhenDone } from '../../src/shared/types'

/**
 * T2136 — the line a session gets when the one under it is at rest gave an interim answer as the result, while the
 * subagents that turn had started still ran. The line now says so. When it goes, and how often, is as it was.
 *
 * Claude Code 2.1.358's own screens (fixtures/claude-358) go through the real mirror and teller, with the lines of
 * index.ts that join them.
 */
const index = readFileSync(join(__dirname, '../../src/main/index.ts'), 'utf8')
const wiring = /^const FINISHED_ANSWER_TURNS = [\s\S]*?^finishedSessions = new FinishedSessions\(\{[\s\S]*?^\}\)$/m.exec(index)?.[0]
const whenRead = /^ {4}noteSessionRead: (.*),$/m.exec(index)?.[1]
if (!wiring || !whenRead) throw new Error('index.ts no longer joins FinishedSessions this way')
const production = ts.transpileModule(`let finishedSessions\n${wiring}\nreturn { teller: finishedSessions, noteSessionRead: ${whenRead} }`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

const recorded = (name: string): string[] => readFileSync(join(__dirname, `fixtures/claude-358/${name}.txt`), 'utf8').trimEnd().split('\n')
const WORKING = recorded('working-120')
const FINISHED = recorded('finished-40')
const WAITS_40 = recorded('agents-wait-40')
const WAITS_120 = recorded('agents-wait-120')
const STOPPED = recorded('stopped-120')
const QUESTION = recorded('agents-question-120')
const waitsFor = (count: number): string[] => WAITS_40.map((line) => line.replace('for 3 background agents', count === 1 ? 'for 1 background agent' : `for ${count} background agents`))
const TEAMMATE = [...STOPPED.filter((line) => !line.includes('◯')), '  ◯ peer  Run isolated fixture teammate'.padEnd(94) + 'idle']

const answer = (text: string, error?: boolean): ConversationTurn[] => [{ role: 'assistant', parts: [{ kind: 'text', text, ...(error ? { error } : {}) }] } as unknown as ConversationTurn]
const realNow = Date.now
test.afterEach(() => { Date.now = realNow })

const START = 1_800_000_000_000
/** Sessions over the panes named, each at work; `lines` holds what was typed, to whom, and how many seconds in. */
async function world(relations: [string, string][], panes: Record<string, [number, number]> = {}) {
    let now = START
    Date.now = () => now
    const ids = [...new Set(relations.flat())]
    const live = new Set(ids)
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 120, rows: 40 }), hasTerminal: () => true } as never)
    const lines: { at: number; to: string; text: string }[] = []
    const saved = new Map<string, unknown>()
    const turns = new Map<string, ConversationTurn[]>()
    const names = {
        FinishedSessions: finished.FinishedSessions, finishedAnswer: finished.finishedAnswer, firstAnswerLine: finished.firstAnswerLine, FINISHED_CLIENT: finished.FINISHED_CLIENT,
        terminalMirror: mirror, terminalManager: { hasTerminal: (id: string) => live.has(id), shellsLeft: async () => new Set<string>() },
        agentStarts: { awaitsFirstPrompt: () => false }, shownHookStatus: () => null, hookSaysRunning, screenBackground, tellsParentWhenDone, chatAgentOf, maskSecretLines, os,
        store: { get: (key: string) => (key === 'settings' ? { tellParentWhenDone: true } : saved.get(key)), set: (key: string, value: unknown) => void saved.set(key, structuredClone(value)) },
        sessionById: (id: string) => ({ name: id }), liveClaudeConversation: () => null, sessionAgentName: () => 'claude', sessionNameOf: (id: string) => id, currentUsername: () => 'someone', noteApiInput() {},
        sessionRelations: { list: () => relations.map(([from, to]) => ({ from, to })) },
        conversationService: {
            hasQueuedWork: () => false, getConversation: async (id: string) => ({ turns: turns.get(id) ?? answer('I started three jobs.') }),
            deliverNotice: async (to: string, text: string) => { lines.push({ at: (now - START) / 1000, to, text }); return { status: 'sent' } }
        }
    }
    const start = () => new Function(...Object.keys(names), production)(...Object.values(names)) as {
        teller: finished.FinishedSessions; noteSessionRead: (id: string, caller?: string) => void
    }
    let { teller, noteSessionRead } = start()
    // ticked by hand below
    teller.stop()
    const rows = (id: string): number => panes[id]?.[1] ?? 40
    const draw = async (id: string, screen: string[]): Promise<void> => {
        events.emit('output', id, `\x1b[2J\x1b[H${screen.slice(-rows(id)).join('\r\n')}`)
        await mirror.flush(id)
    }
    /** Panes whose agents' clock moves, as a full one's does. */
    const moving = new Map<string, string[]>()
    const w = {
        lines,
        pass: async (seconds: number): Promise<void> => {
            for (let second = 0; second < seconds; second++) {
                now += 1000
                const at = (now - START) / 1000
                for (const [id, screen] of moving) await draw(id, screen.map((line) => line.replace(/(◯.* )1s$/, `$1${at % 60}s`)))
                if (at % 3 === 0) await teller.tick()
            }
        },
        show: async (id: string, screen: string[], seconds: number, clock = false): Promise<void> => {
            if (clock) moving.set(id, screen)
            else moving.delete(id)
            await draw(id, screen)
            await w.pass(seconds)
        },
        give: (from: string, to: string): void => teller.noteInput(to, from, now),
        read: (from: string, to: string): void => noteSessionRead(to, from),
        /** `from` waits on `to` through the real service, for real seconds. */
        wait: async (from: string, to: string, timeoutMs: number, { leaves, ...more }: { quietMs?: number; signal?: AbortSignal; leaves?: AbortController } = {}) => {
            const service = new ControlApiService({
                store: new Map([['workspaces', [{ id: 'w', name: 'w', path: '/tmp', sessions: ids.map((id) => ({ id, name: id, cliToolName: 'claude' })) }]]]),
                mirror, broadcast() {}, hookStatus: () => null, relations: { list: () => [], forget() {} }, noteSessionRead: (id: string, caller?: string) => noteSessionRead(id, caller),
                terminals: { events: new EventEmitter(), hasTerminal: () => true, awaitsNewShell: () => false, showsLiveScreen: () => true, claudeInFront: async () => true }
            } as unknown as ControlApiDeps)
            const read = service.readOutput.bind(service)
            if (leaves) service.readOutput = (...args) => { const answer = read(...args); leaves.abort(); return answer }
            const [began, before] = [realNow(), now]
            Date.now = () => before + realNow() - began
            const { timedOut, session: { state } } = await service.waitForIdle(to, { timeoutMs, caller: from, signal: leaves?.signal, ...more })
            // whole seconds again: `pass` looks every third one
            now = Math.ceil(Date.now() / 1000) * 1000
            Date.now = () => now
            return { timedOut, state }
        },
        says: (id: string, next: ConversationTurn[]): void => void turns.set(id, next),
        end: (id: string): void => { events.emit('exited', id); live.delete(id) },
        forget: (id: string): void => teller.forget(id),
        restart: (): void => { ({ teller, noteSessionRead } = start()); teller.stop() },
        moveClock: (seconds: number): void => { now += seconds * 1000 }
    }
    for (const id of ids) {
        events.emit('created', id, ...(panes[id] ?? [120, 40]))
        await draw(id, WORKING)
    }
    return w
}
type World = Awaited<ReturnType<typeof world>>

/** `worker` was given work by `lead` and has worked on it for half a minute. */
async function given(pane: [number, number] = [40, 9]): Promise<World> {
    const w = await world([['lead', 'worker']], { worker: pane })
    w.give('lead', 'worker')
    await w.pass(30)
    return w
}
const when = (w: World): string => w.lines.map(({ at, to }) => `${to} ${at}s`).join(', ')
const chain = async (clock: boolean, reads: boolean, ends: boolean): Promise<World> => {
    const w = await world([['a', 'b'], ['b', 'c']], clock ? {} : { c: [40, 9] })
    w.give('a', 'b')
    await w.pass(5)
    w.give('b', 'c')
    await w.pass(10)
    await w.show('c', clock ? WAITS_120 : WAITS_40, 3, clock)
    if (reads) w.read('b', 'c')
    await w.show('b', FINISHED, 300)
    if (!ends) return w
    await w.show('c', FINISHED, 30)
    await w.show('b', WORKING, 9)
    await w.show('b', FINISHED, 30)
    return w
}

/** What each order gave before the words were changed (c997a8ffb3): to whom and when. */
const ORDERS: [string, string, () => Promise<World>][] = [
    ['a full pane whose clock moves: after the agents', 'lead 156s', async () => {
        const w = await given([120, 40])
        await w.show('worker', WAITS_120, 120, true)
        await w.show('worker', FINISHED, 60)
        return w
    }],
    ['three agents end one after another in a narrow pane', 'lead 36s', async () => {
        const w = await given()
        for (const left of [3, 2, 1]) {
            await w.show('worker', waitsFor(left), 30)
            await w.show('worker', WORKING, 8)
        }
        await w.show('worker', FINISHED, 60)
        return w
    }],
    ['the lead reads the wait before the line goes', '', async () => {
        const w = await given()
        await w.show('worker', WAITS_40, 3)
        w.read('lead', 'worker')
        await w.pass(60)
        await w.show('worker', FINISHED, 60)
        return w
    }],
    ['the lead reads the wait after the line went', 'lead 36s', async () => {
        const w = await given()
        await w.show('worker', WAITS_40, 20)
        w.read('lead', 'worker')
        await w.show('worker', FINISHED, 60)
        return w
    }],
    ['more work while the old agents run', 'lead 36s, lead 87s', async () => {
        const w = await given()
        await w.show('worker', WAITS_40, 30)
        w.give('lead', 'worker')
        await w.show('worker', WORKING, 20)
        await w.show('worker', WAITS_40, 60)
        await w.show('worker', FINISHED, 60)
        return w
    }],
    ['a question over the agents', 'lead 99s', async () => {
        const w = await given([120, 40])
        await w.show('worker', WAITS_120, 3)
        await w.show('worker', QUESTION, 60)
        await w.show('worker', FINISHED, 60)
        return w
    }],
    ['the lead read the wait, then the person stopped the agents', 'lead 42s', async () => {
        const w = await given([120, 40])
        await w.show('worker', WAITS_120, 6, true)
        w.read('lead', 'worker')
        await w.show('worker', STOPPED, 60)
        return w
    }],
    ['the worker is closed while its agents run', '', async () => {
        const w = await given()
        await w.show('worker', WAITS_40, 3)
        w.forget('worker')
        await w.pass(60)
        return w
    }],
    ['the Mac slept, then its clock was set back', 'lead 25257s', async () => {
        const w = await given([120, 40])
        await w.show('worker', WAITS_120, 10, true)
        w.moveClock(8 * 3600)
        await w.pass(10)
        w.moveClock(-3600)
        await w.show('worker', FINISHED, 60)
        return w
    }],
    ['only a resting teammate is left', 'lead 36s', async () => { const w = await given([120, 40]); await w.show('worker', TEAMMATE, 60); return w }],
    ['a > b > c, c in a narrow pane, b reads it', 'a 24s', () => chain(false, true, true)],
    ['a > b > c, c in a narrow pane, not read', 'b 21s, a 24s', () => chain(false, false, true)],
    ['a > b > c, c in a full pane, b reads it', 'b 324s, a 327s', () => chain(true, true, true)],
    ['a > b > c, c in a narrow pane never ends', 'a 24s', () => chain(false, true, false)]
]
for (const [what, before, order] of ORDERS) {
    test(`T2136 as many lines, as soon as before: ${what}`, async () => {
        expect(when(await order())).toBe(before)
    })
}

const STILL_RUN = 'Its subagents may still run: wait or read it again for the final answer.'
const TAIL = '(Sent by CLI Manager, not the person: you gave this work, and the session is at rest now. No reply needed.)'
for (const [what, name, pane] of [
    ['a 40-column pane, where the waiting row wraps', 'agents-wait-40', [40, 9]],
    ['a pane of 14 rows, whose panel names no subagent', 'agents-wait-low', [100, 14]],
    ['a full pane whose clock stands still', 'agents-wait-120', [120, 40]],
    ['a full pane with the command menu open', 'agents-wait-menu-120', [120, 40]],
    ['a full pane in shell mode', 'agents-wait-shell-mode-120', [120, 40]]
] as [string, string, [number, number]][]) {
    test(`T2136 the line says the agents may still run, and goes when it went: ${what}`, async () => {
        const w = await given(pane)
        await w.show('worker', recorded(name), 60)
        expect(when(w)).toBe('lead 36s')
        expect(w.lines[0].text).toBe(`[Session finished · worker · climanager://session/worker] ${STILL_RUN} So far: I started three jobs. ${TAIL}`)
        await w.show('worker', FINISHED, 60)
        expect(w.lines).toHaveLength(1)
    })
}

const wordsAfter = async (w: World): Promise<string[]> => { await w.pass(120); return w.lines.map(({ text }) => text.replace(/^\[.*?\] /, '').replace(` ${TAIL}`, '')) }

test('T2136 no answer yet, and a long one', async () => {
    const none = await given()
    none.says('worker', [])
    await none.show('worker', WAITS_40, 3)
    expect(await wordsAfter(none)).toEqual([STILL_RUN])
    const long = await given()
    long.says('worker', answer('word '.repeat(100)))
    await long.show('worker', WAITS_40, 3)
    const [words] = await wordsAfter(long)
    expect(words.startsWith(`${STILL_RUN} So far: word word `)).toBe(true)
    expect([...words]).toHaveLength(200)
})

test('T2136 two at once: only the one that waits says so, and its link stays', async () => {
    const w = await world([['lead', 'one'], ['lead', 'two']], { one: [40, 9] })
    w.give('lead', 'one')
    w.give('lead', 'two')
    await w.pass(30)
    w.says('two', answer('The login bug is fixed.'))
    await w.show('one', WAITS_40, 0)
    await w.show('two', FINISHED, 60)
    const one = `${[...`${STILL_RUN} So far: I started three jobs.`].slice(0, 99).join('')}…`
    expect(w.lines.map(({ text }) => text)).toEqual([
        `[2 sessions finished] [one · climanager://session/one] ${one} — [two · climanager://session/two] The login bug is fixed. ${TAIL}`
    ])
})

test('T2136 after the app started again: that the agents may still run goes before «Idle since»', async () => {
    const w = await given()
    await w.show('worker', WAITS_40, 1)
    w.restart()
    expect(await wordsAfter(w)).toEqual([`${STILL_RUN} So far: I started three jobs.`])
    const done = await given()
    done.restart()
    await done.show('worker', FINISHED, 1)
    expect(await wordsAfter(done)).toEqual(['Idle since CLI Manager restarted. Last answer: I started three jobs.'])
})

test('T2136 a failed turn and an ended terminal say that, over the same screen', async () => {
    const failed = await given()
    failed.says('worker', answer('Connection dropped', true))
    await failed.show('worker', WAITS_40, 3)
    expect(await wordsAfter(failed)).toEqual(['Its last turn failed: Connection dropped'])
    const ended = await given()
    await ended.show('worker', WAITS_40, 1)
    ended.end('worker')
    expect(await wordsAfter(ended)).toEqual(['Its program ended. Last answer: I started three jobs.'])
})

for (const [what, screen, pane] of [
    ['the agents are done', FINISHED, [40, 9]],
    ['only a resting teammate is left', TEAMMATE, [120, 40]],
    ['the person stopped the agents', STOPPED, [120, 40]],
    ['the answer quotes the waiting row', recorded('quoted-120'), [120, 40]],
    ['Claude Code was killed, its shell writing into the old box', recorded('killed-100'), [100, 40]]
] as [string, string[], [number, number]][]) {
    test(`T2136 the words as before: ${what}`, async () => {
        const w = await given(pane)
        await w.show('worker', screen, 3)
        expect(await wordsAfter(w)).toEqual(['I started three jobs.'])
    })
}

test('T2136 a wait that ran out while the agents ran leaves the line to come, once', async () => {
    const w = await given()
    await w.show('worker', WAITS_40, 2)
    expect(await w.wait('lead', 'worker', 2500)).toEqual({ timedOut: true, state: 'busy' })
    w.says('worker', answer('All three are done.'))
    await w.show('worker', FINISHED, 60)
    expect(w.lines.map(({ to, text }) => [to, /All three are done\./.test(text), /may still run/.test(text)])).toEqual([['lead', true, false]])

    const long = await given()
    await long.show('worker', WAITS_40, 2)
    expect(await long.wait('lead', 'worker', 2500)).toEqual({ timedOut: true, state: 'busy' })
    await long.pass(60)
    await long.show('worker', FINISHED, 60)
    expect(long.lines.map(({ to, text }) => [to, /may still run/.test(text)]), 'they run on: told that they may').toEqual([['lead', true]])
})

test('T2136 a wait that saw the end is the word on it: no line after', async () => {
    const w = await given()
    await w.show('worker', FINISHED, 2)
    expect(await w.wait('lead', 'worker', 2500)).toEqual({ timedOut: false, state: 'idle' })
    await w.pass(60)
    expect(w.lines).toEqual([])
})

for (const [name, timeoutMs, quietMs] of [['a wait shorter than a pause', 1000, undefined], ['a wait that asks for a longer pause than its time', 2500, 5000]] as const) {
    test(`T2136 ${name} times out over running subagents: the line still comes, once`, async () => {
        const w = await given([120, 40])
        await w.show('worker', WAITS_120, 2, true)
        expect((await w.wait('lead', 'worker', timeoutMs, { quietMs })).timedOut).toBe(true)
        await w.show('worker', FINISHED, 60)
        expect(w.lines).toHaveLength(1)
        await w.pass(120)
        expect(w.lines).toHaveLength(1)
    })
}

test('T2136 a wait too short to see that the work is over leaves the line, and one that saw it takes it', async () => {
    const w = await given()
    await w.show('worker', FINISHED, 1)
    expect((await w.wait('lead', 'worker', 1000)).timedOut).toBe(true)
    await w.pass(60)
    expect(w.lines).toHaveLength(1)

    const seen = await given()
    await seen.show('worker', FINISHED, 1)
    expect((await seen.wait('lead', 'worker', 1000)).timedOut).toBe(true)
    expect((await seen.wait('lead', 'worker', 2500)).timedOut).toBe(false)
    await seen.pass(60)
    expect(seen.lines).toEqual([])
})

test('T2136 a wait whose caller left got no answer: the line still comes', async () => {
    const w = await given([120, 40])
    await w.show('worker', WAITS_120, 3, true)
    const caller = new AbortController()
    setTimeout(() => caller.abort(), 1200)
    await w.wait('lead', 'worker', 2500, { signal: caller.signal })
    await w.show('worker', FINISHED, 60)
    expect(w.lines).toHaveLength(1)

    const late = await given()
    await late.show('worker', FINISHED, 2)
    expect(await late.wait('lead', 'worker', 2500, { leaves: new AbortController() }), 'it left while the answer was made').toEqual({ timedOut: false, state: 'idle' })
    await late.pass(60)
    expect(late.lines).toHaveLength(1)
})
