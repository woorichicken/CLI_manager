import { test, expect } from '@playwright/test'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { FINISHED_REQUESTS_KEY, FinishedSessions, finishedLine, firstAnswerLine, inertInShell, type FinishedActivity, type FinishedSessionsDeps } from '../../src/main/FinishedSessions'
import { AgentStarts } from '../../src/main/firstPrompt'
import type { NoticeAttempt } from '../../src/main/ConversationService'
import { tellsParentWhenDone } from '../../src/shared/types'

/**
 * T976 — 70031d35: a session that gave work to a session under it gets one line when that session is at rest
 * (decision 0037). Rules only, with a hand-moved clock and stand-ins for the screens; the app is T821.
 */

const START = 1_000_000
const QUIET = 5000

interface World {
    now: number
    on: boolean
    pairs: [string, string][]
    states: Record<string, { state: FinishedActivity; changedAt: number }>
    sessions: Record<string, { name: string; agent: boolean; local: boolean }>
    words: Record<string, { text: string; error?: boolean }>
    parentSays: NoticeAttempt
    typed: { to: string; line: string; children: string[] }[]
    saved: Map<string, unknown>
    reads: number
    make(): FinishedSessions
    rest(id: string): void
    busy(id: string): void
    later(ms: number): void
}

function world(ids: string[], pairs: [string, string][]): World {
    const w: World = {
        now: START, on: true, pairs, states: {}, sessions: {}, words: {}, parentSays: { status: 'sent' }, typed: [], saved: new Map(), reads: 0,
        make() {
            const deps: FinishedSessionsDeps = {
                store: { get: (key) => w.saved.get(key), set: (key, value) => void w.saved.set(key, value) },
                enabled: () => w.on,
                session: (id) => w.sessions[id],
                related: (parent, child) => w.pairs.some(([a, b]) => a === parent && b === child),
                settle: async () => undefined,
                activity: (id) => w.states[id],
                lastWords: async (id) => {
                    w.reads++
                    return w.words[id] ?? { text: '' }
                },
                attempt: async (to, line) => {
                    if (w.parentSays.status === 'sent') w.typed.push({ to, line, children: [] })
                    return w.parentSays
                },
                onTyped: (_to, _line, children) => {
                    w.typed[w.typed.length - 1].children = children
                },
                tickMs: 3_600_000,
                now: () => w.now
            }
            return new FinishedSessions(deps)
        },
        rest: (id) => void (w.states[id] = { state: 'resting', changedAt: w.now }),
        busy: (id) => void (w.states[id] = { state: 'busy', changedAt: w.now }),
        later: (ms) => void (w.now += ms)
    }
    for (const id of ids) {
        w.sessions[id] = { name: `Name ${id}`, agent: true, local: true }
        w.rest(id)
    }
    return w
}

test.describe('T976 a finished session tells the one that gave the work', () => {
    test('a plain terminal under a lead: a command that prints nothing is not finished, and holds nobody up', async () => {
        const w = world(['lead', 'work', 'build'], [['lead', 'work'], ['work', 'build']])
        w.sessions.build.agent = false
        const teller = w.make()
        teller.noteInput('work', 'lead', w.now)
        teller.noteInput('build', 'work', w.now)
        w.later(QUIET)
        expect(await teller.tick()).toBe(1)
        expect(w.typed.map((line) => line.children)).toEqual([['work']])
        w.states.build = { state: 'exited', changedAt: w.now }
        expect(await teller.tick()).toBe(1)
        expect(w.typed.at(-1)!.line).toContain('Its program ended.')
    })

    test('one line per request, after the turn and a quiet screen; nothing before, nothing twice', async () => {
        const w = world(['lead', 'work'], [['lead', 'work']])
        w.words.work = { text: 'Fixed the login bug.' }
        const teller = w.make()
        teller.noteInput('work', 'lead', w.now)
        w.busy('work')
        w.later(20_000)
        expect(await teller.tick()).toBe(0)
        w.rest('work')
        w.later(QUIET - 1)
        expect(await teller.tick()).toBe(0)
        w.later(1)
        expect(await teller.tick()).toBe(1)
        expect(w.typed).toEqual([{
            to: 'lead',
            children: ['work'],
            line: '[Session finished · Name work · climanager://session/work] Fixed the login bug. (Sent by CLI Manager, not the person: you gave this work, and the session is at rest now. No reply needed.)'
        }])
        w.later(60_000)
        expect(await teller.tick()).toBe(0)
        expect(teller.list()).toEqual([])
        teller.stop()
    })

    test('two messages before it rests are one line; a later message is a new request', async () => {
        const w = world(['lead', 'work'], [['lead', 'work']])
        const teller = w.make()
        teller.noteInput('work', 'lead', w.now)
        w.later(1000)
        teller.noteInput('work', 'lead', w.now)
        w.later(QUIET)
        expect(await teller.tick()).toBe(1)
        teller.noteInput('work', 'lead', w.now)
        w.rest('work')
        w.later(QUIET)
        expect(await teller.tick()).toBe(1)
        expect(w.typed).toHaveLength(2)
        teller.stop()
    })

    test('a read of a session that still waits on its own workers does not count as told', async () => {
        const w = world(['lead', 'mid', 'leaf'], [['lead', 'mid'], ['mid', 'leaf']])
        const teller = w.make()
        teller.noteInput('mid', 'lead', w.now)
        teller.noteInput('leaf', 'mid', w.now)
        w.busy('leaf')
        w.rest('mid')
        w.later(30_000)
        teller.noteRead('mid', 'lead')
        w.rest('leaf')
        w.later(QUIET)
        expect(await teller.tick()).toBe(1)
        w.rest('mid')
        w.later(QUIET)
        expect(await teller.tick()).toBe(1)
        expect(w.typed.map(({ to, children }) => ({ to, children }))).toEqual([{ to: 'mid', children: ['leaf'] }, { to: 'lead', children: ['mid'] }])
        teller.stop()
    })

    test('a read counts as told once nothing is out under it, and when its program ended', async () => {
        const w = world(['lead', 'mid', 'leaf'], [['lead', 'mid'], ['mid', 'leaf']])
        const teller = w.make()
        teller.noteInput('mid', 'lead', w.now)
        w.later(QUIET)
        teller.noteRead('mid', 'lead')
        expect(teller.list()).toEqual([])
        teller.noteInput('mid', 'lead', w.now)
        teller.noteInput('leaf', 'mid', w.now)
        w.states.mid = { state: 'exited', changedAt: w.now }
        w.later(QUIET)
        teller.noteRead('mid', 'lead')
        expect(teller.list().map(({ parent }) => parent)).toEqual(['mid'])
        teller.stop()
    })

    test('a session waiting on its own workers is not finished until they are and it rests again', async () => {
        const w = world(['lead', 'mid', 'leaf'], [['lead', 'mid'], ['mid', 'leaf']])
        const teller = w.make()
        teller.noteInput('mid', 'lead', w.now)
        w.later(1000)
        teller.noteInput('leaf', 'mid', w.now)
        w.busy('leaf')
        w.rest('mid')
        w.later(30_000)
        expect(await teller.tick()).toBe(0)
        w.rest('leaf')
        w.later(QUIET)
        await teller.tick()
        expect(w.typed.map((t) => t.to)).toEqual(['mid'])
        w.busy('mid')
        w.later(QUIET)
        expect(await teller.tick()).toBe(0)
        w.rest('mid')
        w.later(QUIET)
        await teller.tick()
        expect(w.typed.map((t) => t.to)).toEqual(['mid', 'lead'])
        teller.stop()
    })

    test('no line when the session reported itself, or the one above read it at rest (its wait came back)', async () => {
        const w = world(['lead', 'work'], [['lead', 'work']])
        const teller = w.make()
        teller.noteInput('work', 'lead', w.now)
        w.later(3000)
        teller.noteInput('lead', 'work', w.now)
        expect(teller.list()).toEqual([])
        teller.noteInput('work', 'lead', w.now)
        teller.noteRead('work', 'lead')
        expect(teller.list(), 'a read before the turn even started is not a finish').toHaveLength(1)
        w.busy('work')
        w.later(4000)
        teller.noteRead('work', 'lead')
        expect(teller.list(), 'a look while it works changes nothing').toHaveLength(1)
        w.rest('work')
        w.later(2000)
        teller.noteRead('work', 'someone-else')
        expect(teller.list()).toHaveLength(1)
        teller.noteRead('work', 'lead')
        expect(teller.list()).toEqual([])
        w.later(60_000)
        expect(await teller.tick()).toBe(0)
        teller.stop()
    })

    test('the one above busy, asking or holding a draft: kept, typed once it rests; left in its box is not typed again', async () => {
        const w = world(['lead', 'work'], [['lead', 'work']])
        const teller = w.make()
        teller.noteInput('work', 'lead', w.now)
        w.later(QUIET)
        for (const reason of ['working', 'awaiting_input', 'input_busy'] as const) {
            w.parentSays = { status: 'waiting', reason }
            expect(await teller.tick()).toBe(0)
            expect(teller.list()).toHaveLength(1)
        }
        expect(w.reads, 'its last answer is read once while the line waits').toBe(1)
        w.parentSays = { status: 'sent' }
        expect(await teller.tick()).toBe(1)
        teller.noteInput('work', 'lead', w.now)
        w.later(QUIET)
        w.parentSays = { status: 'left' }
        w.typed.push({ to: 'lead', line: '', children: [] })
        await teller.tick()
        expect(teller.list()).toEqual([])
        teller.stop()
    })

    test('a question on screen or a program still starting is not finished; a program that ended is', async () => {
        const w = world(['lead', 'work'], [['lead', 'work']])
        const teller = w.make()
        teller.noteInput('work', 'lead', w.now)
        w.later(60_000)
        for (const state of ['asking', 'starting'] as const) {
            w.states.work = { state, changedAt: START }
            expect(await teller.tick()).toBe(0)
        }
        w.states.work = { state: 'exited', changedAt: w.now }
        expect(await teller.tick()).toBe(1)
        expect(w.typed[0].line).toContain('Its program ended.')
        teller.stop()
    })

    test('a failed last turn says so', async () => {
        const w = world(['lead', 'work'], [['lead', 'work']])
        w.words.work = { text: 'Connection dropped (ECONNRESET)', error: true }
        const teller = w.make()
        teller.noteInput('work', 'lead', w.now)
        w.later(QUIET)
        await teller.tick()
        expect(w.typed[0].line).toContain('Its last turn failed: Connection dropped （ECONNRESET）')
        teller.stop()
    })

    test('several finished together are one line for the session above them', async () => {
        const w = world(['lead', 'a', 'b'], [['lead', 'a'], ['lead', 'b']])
        w.words.a = { text: 'A done' }
        w.words.b = { text: 'B done' }
        const teller = w.make()
        teller.noteInput('a', 'lead', w.now)
        teller.noteInput('b', 'lead', w.now)
        w.later(QUIET)
        expect(await teller.tick()).toBe(1)
        expect(w.typed).toHaveLength(1)
        expect(w.typed[0].children).toEqual(['a', 'b'])
        expect(w.typed[0].line).toMatch(/^\[2 sessions finished\] \[Name a · climanager:\/\/session\/a\] A done — \[Name b · climanager:\/\/session\/b\] B done \(/)
        teller.stop()
    })

    test('after a restart the request is still there, waits for the sessions to come back, and says it was a restart', async () => {
        const w = world(['lead', 'work'], [['lead', 'work']])
        const before = w.make()
        before.noteInput('work', 'lead', w.now)
        before.stop()
        expect(w.saved.get(FINISHED_REQUESTS_KEY)).toEqual([{ parent: 'lead', child: 'work', at: START }])
        w.later(10_000)
        const after = w.make()
        w.later(30_000)
        expect(await after.tick()).toBe(0)
        w.later(31_000)
        expect(await after.tick()).toBe(1)
        expect(w.typed[0].line).toContain('Idle since CLI Manager restarted.')
        after.stop()
        w.saved.set(FINISHED_REQUESTS_KEY, [{ parent: 1 }, null, 'x', { parent: 'lead', child: 'work', at: 5 }])
        const odd = w.make()
        expect(odd.list()).toHaveLength(1)
        odd.prune(['lead'])
        expect(odd.list()).toEqual([])
        odd.stop()
    })

    test('not for a reply thread or an unrelated session, a shell or a remote session above, one\'s own typing, or a closed one', async () => {
        const w = world(['lead', 'work', 'shell', 'far'], [['shell', 'work'], ['far', 'work']])
        w.sessions.shell.agent = false
        w.sessions.far.local = false
        const teller = w.make()
        teller.noteInput('work', 'lead', w.now)
        teller.noteInput('work', 'shell', w.now)
        teller.noteInput('work', 'far', w.now)
        teller.noteInput('work', 'work', w.now)
        teller.noteInput('work', undefined, w.now)
        expect(teller.list().map((r) => r.parent)).toEqual(['lead'])
        w.later(QUIET)
        expect(await teller.tick()).toBe(0)
        expect(teller.list(), 'no pair in the Tree: dropped').toEqual([])
        w.pairs.push(['lead', 'work'])
        teller.noteInput('work', 'lead', w.now)
        teller.forget('work')
        expect(teller.list()).toEqual([])
        teller.stop()
    })

    test('off: nothing is kept or typed, and what was waiting goes', async () => {
        const w = world(['lead', 'work'], [['lead', 'work']])
        const teller = w.make()
        teller.noteInput('work', 'lead', w.now)
        w.on = false
        teller.poke()
        expect(teller.list()).toEqual([])
        teller.noteInput('work', 'lead', w.now)
        w.later(QUIET)
        expect(await teller.tick()).toBe(0)
        expect(teller.list()).toEqual([])
        teller.stop()
        expect(tellsParentWhenDone(undefined)).toBe(false)
        expect(tellsParentWhenDone({ tellParentWhenDone: true })).toBe(true)
    })

    test('the line stays one line and short, whatever the name and the answer hold', () => {
        const line = finishedLine([{ id: '0123456789', name: `a\nb ${'n'.repeat(200)}`, words: '가'.repeat(500) }])
        expect(line).not.toContain('\n')
        expect(line).toContain('climanager://session/01234567]')
        expect([...line].length).toBeLessThan(440)
        expect(firstAnswerLine('\n---\n## **결론**: `x` 고침\n둘째 줄')).toBe('결론: x 고침')
        expect(firstAnswerLine('| a | b |\n```\ncode\n```\n- 첫 항목')).toBe('첫 항목')
        expect(firstAnswerLine('')).toBe('')
    })
})

test('T976 a shell that gets the line runs nothing the name or the answer holds', () => {
    const payloads = [
        '$(touch ran)', '`touch ran`', 'done; touch ran', 'done && touch ran', 'no || touch ran', 'a | touch ran', 'a & touch ran',
        'a > ran', '<(touch ran)', "didn't; touch ran; echo 'x", '"; touch ran; "', 'a\ntouch ran', '\\$(touch ran)', '\u0003touch ran\r'
    ]
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t976-'))
    const ran = path.join(dir, 'ran')
    const runs = (shell: string, line: string): boolean => {
        fs.rmSync(ran, { force: true })
        spawnSync(shell, shell.endsWith('zsh') ? ['-f'] : [], { cwd: dir, input: `${line}\n`, timeout: 10_000 })
        return fs.existsSync(ran)
    }
    try {
        for (const shell of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
            expect(runs(shell, 'echo $(touch ran)'), `${shell} runs what it is given`).toBe(true)
            for (const payload of payloads) {
                expect(runs(shell, `echo ${inertInShell(payload)}`), `${shell}: ${payload}`).toBe(false)
                expect(runs(shell, finishedLine([{ id: '0123456789', name: payload, words: payload }])), `${shell}, the whole line: ${payload}`).toBe(false)
                expect(runs(shell, finishedLine([{ id: '0123456789', name: payload, words: payload }, { id: '1123456789', name: payload, words: payload }])), `${shell}, two together: ${payload}`).toBe(false)
            }
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
    expect(inertInShell('고침 3건, 시험 12개 통과. a_b-c.ts:14 · 90%')).toBe('고침 3건, 시험 12개 통과. a_b-c.ts:14 · 90%')
})

test('T976 a session whose first prompt has not gone in is still starting', async () => {
    const starts = new AgentStarts({
        files: { write: () => '/tmp/prompt', remove: () => undefined } as never,
        shellName: async () => 'zsh', front: async () => ({ kind: 'none' }), registry: () => null, conversationId: () => undefined,
        spokeSince: () => false, screen: {} as never, hasTerminal: () => true, isAlive: () => true
    })
    expect(starts.awaitsFirstPrompt('work')).toBe(false)
    starts.offer('work', 'claude', 'do it', () => true)
    await starts.take('work')
    expect(starts.awaitsFirstPrompt('work')).toBe(true)
    starts.forget('work')
    expect(starts.awaitsFirstPrompt('work')).toBe(false)
})

test('T2200 only outstanding work for a related agent keeps a hidden parent waiting', async () => {
    const w = world(['lead', 'child'], [['lead', 'child']])
    const teller = w.make()
    try {
        w.busy('child')
        w.on = false
        teller.noteInput('child', 'lead', w.now)
        expect(teller.hasDelegatedWork('lead')).toBe(false)
        w.on = true
        teller.noteInput('child', 'lead', w.now)
        expect(teller.hasDelegatedWork('lead')).toBe(true)
        w.on = false
        teller.poke()
        expect(teller.hasDelegatedWork('lead')).toBe(false)
        w.on = true
        teller.noteInput('child', 'lead', w.now)
        w.pairs = []
        expect(teller.hasDelegatedWork('lead')).toBe(false)
        w.pairs = [['lead', 'child']]
        w.sessions.child.agent = false
        expect(teller.hasDelegatedWork('lead')).toBe(false)
        w.sessions.child.agent = true
        teller.forget('child')
        expect(teller.hasDelegatedWork('lead')).toBe(false)

        teller.noteInput('child', 'lead', w.now)
        w.later(7 * 24 * 60 * 60 * 1000)
        await teller.tick()
        expect(teller.hasDelegatedWork('lead')).toBe(true)
        w.later(1)
        await teller.tick()
        expect(teller.hasDelegatedWork('lead')).toBe(false)

        teller.noteInput('child', 'lead', w.now)
        w.rest('child')
        w.later(QUIET)
        w.parentSays = { status: 'waiting', reason: 'working' }
        expect(await teller.tick()).toBe(0)
        expect(teller.hasDelegatedWork('lead')).toBe(true)
        w.parentSays = { status: 'sent' }
        expect(await teller.tick()).toBe(1)
        expect(teller.hasDelegatedWork('lead')).toBe(false)
    } finally {
        teller.stop()
    }
})

test('T2213 a parent waits for an agent that was started again while the ones it opened were looked at', async () => {
    const w = world(['lead', 'one', 'two', 'three'], [['lead', 'one'], ['lead', 'two'], ['lead', 'three']])
    const teller = w.make()
    let onLook = (_id: string): void => undefined
    const waits = () => teller.openedWorkGoesOn(['one', 'two', 'three'], async (id) => {
        onLook(id)
        return true
    })
    try {
        w.busy('one')
        w.busy('two')
        w.rest('three')
        w.now += 29_999
        expect(await waits(), 'the screens moved less than 30 s ago').toBe(true)
        w.now += 1
        expect(await waits(), 'both agents left the terminal').toBe(false)
        for (const [again, during] of [['one', 'two'], ['one', 'one'], ['three', 'two']]) {
            onLook = (id) => {
                w.now += 1000
                if (id === during) w.busy(again)
            }
            expect(await waits(), `${again} at work again during the look at ${during}`).toBe(true)
            onLook = () => undefined
            w.rest('three')
            w.now += 30_000
            expect(await waits(), 'nothing moved since').toBe(false)
        }
        for (const state of ['busy', 'asking'] as const) {
            const { changedAt } = w.states.three
            onLook = () => { w.states.three = { state, changedAt } }
            expect(await waits(), `${state} before the screen moved`).toBe(true)
            w.rest('three')
            w.now += 30_000
            w.sessions.three.agent = false
            onLook = () => {
                w.sessions.three.agent = true
                w.states.three = { state, changedAt: w.now }
            }
            expect(await waits(), `${state} in what was a plain terminal before the look`).toBe(true)
            w.rest('three')
            w.now += 30_000
        }
    } finally {
        teller.stop()
    }
})

test('T2213 a parent waits for an agent it opened that is at work or on a question, whatever was reported midway', async () => {
    const w = world(['lead', 'child'], [['lead', 'child']])
    const teller = w.make()
    let left = false
    const waits = () => teller.openedWorkGoesOn(['child'], async () => left)
    try {
        w.busy('child')
        teller.noteInput('child', 'lead', w.now)
        teller.noteInput('lead', 'child', w.now)
        expect(teller.hasDelegatedWork('lead')).toBe(false)
        expect(await waits()).toBe(true)
        left = true
        expect(await waits(), 'only its shell is in front, but its screen still moves').toBe(true)
        w.now += 30_000
        expect(await waits(), 'its agent left the terminal').toBe(false)
        w.states.child = { state: 'asking', changedAt: w.now - 30_000 }
        expect(await waits(), 'a question its agent left behind').toBe(false)
        w.states.child.changedAt = w.now - 29_000
        expect(await waits(), 'a question that came up less than 30 s ago').toBe(true)
        w.states.child.changedAt = w.now - 30_000
        left = false
        expect(await waits(), 'a question stands still with its agent there too').toBe(true)
        w.busy('child')
        w.on = false
        expect(await waits(), 'notices off').toBe(true)
        w.sessions.child.local = false
        expect(await waits(), 'on another Mac').toBe(false)
        w.sessions.child.local = true
        w.sessions.child.agent = false
        expect(await waits(), 'a plain terminal').toBe(false)
        w.sessions.child.agent = true
        w.rest('child')
        expect(await waits(), 'at rest').toBe(false)
        delete w.sessions.child
        expect(await waits(), 'closed').toBe(false)
    } finally {
        teller.stop()
    }
})
