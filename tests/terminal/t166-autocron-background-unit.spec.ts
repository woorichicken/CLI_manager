import { test, expect } from '@playwright/test'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { parseCodexTranscript } from '../../src/main/transcript/codexTranscript'
import { CronStore } from '../../src/main/CronStore'
import { CRON_IDLE_CLOSE_MS, CronBackgroundDeps, CronBackgroundState, CronService, CronServiceDeps } from '../../src/main/CronService'
import type { CronRun, CronRunConversation } from '../../src/shared/autocron'
import type { SessionRelation, Workspace } from '../../src/shared/types'
import { unlistedSessionIds, withoutThreadSessions } from '../../src/renderer/src/utils/relatedSessions'
import { bundled } from './fixtures/hook-stand-in'

/**
 * T166 — Autocron's background sessions (2026-11-24), without Electron:
 *   - a «new» run opens its session hidden (out of the session lists); a failed start is shown at once
 *   - each tick: idle for CRON_IDLE_CLOSE_MS (no output, nothing running, no question) → closed, the
 *     conversation kept on the run; a question → the inbox once per question, never closed; nothing to
 *     resume from → shown instead; a hidden session no live run owns (job deleted) → shown
 *   - «Open session»: a live session is focused; a closed one is resumed in a new session the run then names
 *   - the sidebar's filter leaves hidden sessions out like reply threads, except the one on screen
 * The window side (sidebar rows, config.json, Resume) runs for real in T167.
 */

function fakeStore(initial: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...initial }
    return { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value), data }
}

const CONVERSATION: CronRunConversation = { agent: 'claude', id: '00000000-0000-4000-8000-000000000166', cwd: '/w', name: 'job · 11/24 08:00', command: 'cldy' }

function harness(over: Partial<CronServiceDeps> = {}) {
    let now = 1_000_000
    const hidden = new Set<string>()
    const states = new Map<string, CronBackgroundState>()
    const log: string[] = []
    const asked: Array<[string, string]> = []
    let conversationFor: (id: string) => CronRunConversation | null = () => CONVERSATION
    let next = 0
    const background: CronBackgroundDeps = {
        hiddenSessionIds: () => [...hidden],
        state: (id) => states.get(id) ?? { kind: 'gone' },
        reveal: (id) => {
            if (hidden.delete(id)) log.push(`reveal ${id}`)
        },
        close: (id) => {
            const conversation = conversationFor(id)
            if (conversation) {
                hidden.delete(id)
                log.push(`close ${id}`)
            }
            return conversation
        },
        discard: async () => false,
        resume: async (conversation) => {
            log.push(`resume ${conversation.id}`)
            return 'resumed-1'
        },
        askPerson: (id, text) => void asked.push([id, text])
    }
    const openedHidden: Array<boolean | undefined> = []
    const focusable = new Set<string>()
    const deps: CronServiceDeps = {
        store: new CronStore(fakeStore()),
        openSession: async (input) => {
            openedHidden.push(input.hidden)
            const id = `s${++next}`
            if (input.hidden) hidden.add(id)
            focusable.add(id)
            return { sessionId: id, terminalStarted: true, promptSent: true }
        },
        loops: () => ({ projects: [], sessions: [] }),
        typeIntoLoop: async () => 'submitted',
        hasTerminal: () => false,
        attachedPty: () => 'pty',
        loopRefusal: async () => null,
        ensureMainWindow: async () => {},
        apiOn: () => true,
        notify: () => {},
        focusSession: (id) => focusable.has(id),
        background,
        now: () => now,
        ...over
    }
    const cron = new CronService(deps)
    const job = () => {
        const made = cron.create({ name: 'job', schedule: '0 8 * * *', agent: 'claude', cwd: '/w', prompt: 'go' }, 'app')
        if (!made.ok) throw new Error(made.message)
        return made.cron
    }
    return {
        cron, deps, hidden, states, log, asked, openedHidden, focusable, job,
        advance: (ms: number) => void (now += ms),
        now: () => now,
        setConversation: (fn: (id: string) => CronRunConversation | null) => void (conversationFor = fn)
    }
}

test.describe('T166 autocron background sessions', () => {
    test('a new run opens hidden; without the background deps it opens an ordinary session', async () => {
        const h = harness()
        const run = await h.cron.runNow(h.job().id)
        expect(run).toMatchObject({ status: 'started', sessionId: 's1' })
        expect(h.openedHidden).toEqual([true])
        expect([...h.hidden]).toEqual(['s1'])

        const plain = harness({ background: undefined })
        await plain.cron.runNow(plain.job().id)
        expect(plain.openedHidden).toEqual([undefined])
    })

    test('a failed start is shown at once — it needs a person', async () => {
        const h = harness()
        h.deps.openSession = async (input) => {
            h.hidden.add('s9')
            return { sessionId: 's9', terminalStarted: true, promptSent: false, note: input.hidden ? 'trust question' : '' }
        }
        const run = await h.cron.runNow(h.job().id)
        expect(run).toMatchObject({ status: 'failed', sessionId: 's9', note: 'trust question' })
        expect(h.log).toEqual(['reveal s9'])
        expect(h.hidden.size).toBe(0)
    })

    test('idle for the close time → closed, conversation on the run; working or recent output → kept', async () => {
        const h = harness()
        const run = await h.cron.runNow(h.job().id)
        h.states.set('s1', { kind: 'working' })
        h.advance(CRON_IDLE_CLOSE_MS * 3)
        await h.cron.tick()
        expect(h.log).toEqual([])

        // idle, but its last output was a minute short of the close time
        h.states.set('s1', { kind: 'idle', since: h.now() - CRON_IDLE_CLOSE_MS + 60_000 })
        await h.cron.tick()
        expect(h.log).toEqual([])

        h.advance(60_000)
        await h.cron.tick()
        expect(h.log).toEqual(['close s1'])
        const record = h.cron.runs('job')!.find((r) => r.id === run.id)!
        expect(record).toMatchObject({ status: 'started', sessionId: 's1', closedAt: h.now(), conversation: CONVERSATION })

        // closed once: the next tick has nothing hidden to look at
        await h.cron.tick()
        expect(h.log).toEqual(['close s1'])
    })

    test('T2200 only the newest still-hidden run of a job waits for the work it delegated', async () => {
        const h = harness()
        h.deps.background!.hasDelegatedWork = () => true
        const job = h.job()
        await h.cron.runNow(job.id)
        await h.cron.runNow(job.id)
        h.states.set('s1', { kind: 'idle', since: h.now() })
        h.states.set('s2', { kind: 'idle', since: h.now() })
        h.advance(CRON_IDLE_CLOSE_MS)
        await h.cron.tick()
        expect(h.log).toEqual(['close s1'])
        expect([...h.hidden]).toEqual(['s2'])

        h.deps.background!.hasDelegatedWork = () => false
        await h.cron.tick()
        expect(h.log).toEqual(['close s1', 'close s2'])
    })

    test('T2200 a parent whose agent ended and left its shell does not wait for the work it delegated', async () => {
        const h = harness()
        h.deps.background!.hasDelegatedWork = () => true
        let answer: () => Promise<boolean> = async () => true
        h.deps.background!.agentStillThere = () => answer()
        const run = await h.cron.runNow(h.job().id)
        h.states.set('s1', { kind: 'idle', since: h.now() })
        h.advance(CRON_IDLE_CLOSE_MS)
        await h.cron.tick()
        answer = async () => { throw new Error('ps') }
        await h.cron.tick()
        expect(h.log).toEqual([])
        answer = async () => false
        await h.cron.tick()
        expect(h.log).toEqual(['close s1'])
        expect(h.cron.runs('job')!.find((r) => r.id === run.id)).toMatchObject({ closedAt: h.now(), conversation: CONVERSATION })
    })

    test('T2200 the program in front is asked only of the newest rested run with delegated work, once a pass', async () => {
        const h = harness()
        const asked: string[] = []
        let delegated = false
        h.deps.background!.hasDelegatedWork = () => delegated
        h.deps.background!.agentStillThere = async (id) => { asked.push(id); return true }
        const job = h.job()
        await h.cron.runNow(job.id)
        await h.cron.runNow(job.id)
        delegated = true
        for (const id of ['s1', 's2']) h.states.set(id, { kind: 'idle', since: h.now() })
        h.advance(CRON_IDLE_CLOSE_MS - 1)
        await h.cron.tick()
        h.states.set('s2', { kind: 'working' })
        h.advance(1)
        await h.cron.tick()
        expect(asked).toEqual([])
        expect(h.log).toEqual(['close s1'])
        h.states.set('s2', { kind: 'idle', since: h.now() - CRON_IDLE_CLOSE_MS })
        await h.cron.tick()
        expect(asked).toEqual(['s2'])
        await h.cron.tick()
        expect(asked).toEqual(['s2', 's2'])
        delegated = false
        await h.cron.tick()
        expect(asked).toEqual(['s2', 's2'])
        expect(h.log).toEqual(['close s1', 'close s2'])
    })

    for (const [what, change] of [
        ['a new turn starts', (h) => h.states.set('s1', { kind: 'working' })],
        ['the report arrives and is answered, or the agent is started again', (h) => h.states.set('s1', { kind: 'idle', since: h.now() })],
        ['a question appears', (h) => h.states.set('s1', { kind: 'question', question: 'Go on?' })],
        ['a person opens it', (h) => h.hidden.delete('s1')],
        ['its job is removed', (h) => h.cron.remove('job')]
    ] as Array<[string, (h: ReturnType<typeof harness>) => unknown]>) {
        test(`T2200 not closed when, while the program in front is asked, ${what}`, async () => {
            const h = harness()
            h.deps.background!.hasDelegatedWork = () => true
            let looks = 0
            h.deps.background!.agentStillThere = async () => { looks++; change(h); return false }
            await h.cron.runNow(h.job().id)
            h.states.set('s1', { kind: 'idle', since: h.now() })
            h.advance(CRON_IDLE_CLOSE_MS)
            await h.cron.tick()
            expect(looks).toBe(1)
            expect(h.log).toEqual([])
        })
    }

    test('T2213 a hidden lead stays while the look at its workers says one is at work', async () => {
        const h = harness()
        let atWork = true
        h.deps.background!.hasDelegatedWork = async () => atWork
        await h.cron.runNow(h.job().id)
        h.states.set('s1', { kind: 'idle', since: h.now() })
        h.advance(CRON_IDLE_CLOSE_MS)
        await h.cron.tick()
        expect(h.log).toEqual([])
        atWork = false
        await h.cron.tick()
        expect(h.log).toEqual(['close s1'])
    })

    test('a question: the inbox once per question, never closed', async () => {
        const h = harness()
        await h.cron.runNow(h.job().id)
        h.states.set('s1', { kind: 'question', question: 'Do you want to proceed?' })
        h.advance(CRON_IDLE_CLOSE_MS * 2)
        await h.cron.tick()
        await h.cron.tick()
        expect(h.asked).toEqual([['s1', 'Autocron "job" is waiting for you: Do you want to proceed?']])
        h.states.set('s1', { kind: 'question', question: 'Allow this command?' })
        await h.cron.tick()
        expect(h.asked.map(([, text]) => text)).toEqual([
            'Autocron "job" is waiting for you: Do you want to proceed?',
            'Autocron "job" is waiting for you: Allow this command?'
        ])
        // answered and back again: asked again
        h.states.set('s1', { kind: 'working' })
        await h.cron.tick()
        h.states.set('s1', { kind: 'question', question: 'Allow this command?' })
        await h.cron.tick()
        expect(h.asked).toHaveLength(3)
        expect(h.log).toEqual([])
    })

    test('nothing to resume from → shown instead of closed', async () => {
        const h = harness()
        h.setConversation(() => null)
        const run = await h.cron.runNow(h.job().id)
        h.states.set('s1', { kind: 'idle', since: h.now() })
        h.advance(CRON_IDLE_CLOSE_MS)
        await h.cron.tick()
        expect(h.log).toEqual(['reveal s1'])
        expect(h.cron.runs('job')!.find((r) => r.id === run.id)!.closedAt).toBeUndefined()
    })

    test('a hidden session no live run owns is shown: its job deleted, or no record at all', async () => {
        const h = harness()
        const job = h.job()
        await h.cron.runNow(job.id)
        h.hidden.add('stray')
        h.states.set('s1', { kind: 'working' })
        await h.cron.tick()
        expect(h.log).toEqual(['reveal stray'])
        h.cron.remove(job.id)
        await h.cron.tick()
        expect(h.log).toEqual(['reveal stray', 'reveal s1'])
    })

    const add = (h: ReturnType<typeof harness>, name: string) => {
        const made = h.cron.create({ name, schedule: '0 8 * * *', agent: 'claude', cwd: '/w', prompt: 'go' }, 'app')
        if (!made.ok) throw new Error(made.message)
        return made.cron
    }

    for (const wait of ['the last turn is read', 'the program in front is asked']) {
        async function sweepWhile(h: ReturnType<typeof harness>, during: () => unknown): Promise<void> {
            let first = true
            const pause = async () => {
                if (first) { first = false; await during() }
            }
            if (wait === 'the last turn is read') h.deps.background!.recentTurns = async () => { await pause(); return [] }
            else {
                h.deps.background!.hasDelegatedWork = (id) => id === 's1'
                h.deps.background!.agentStillThere = async () => { await pause(); return false }
            }
            await h.cron.tick()
            expect(first).toBe(false)
        }

        test(`a run that finishes starting while ${wait} for another session keeps its session hidden`, async () => {
            const h = harness()
            await h.cron.runNow(h.job().id)
            h.states.set('s1', { kind: 'idle', since: h.now() })
            h.advance(CRON_IDLE_CLOSE_MS)
            const other = add(h, 'other')
            let started: () => void = () => {}
            h.deps.openSession = async () => {
                h.hidden.add('s2')
                h.states.set('s2', { kind: 'working' })
                await new Promise<void>((resolve) => { started = resolve })
                return { sessionId: 's2', terminalStarted: true, promptSent: true }
            }
            const starting = h.cron.runNow(other.id)
            await expect.poll(() => h.hidden.has('s2')).toBe(true)
            await sweepWhile(h, () => { started(); return starting })
            expect(h.log).toEqual(['close s1'])
            expect([...h.hidden]).toEqual(['s2'])
            h.states.set('s2', { kind: 'idle', since: h.now() })
            h.advance(CRON_IDLE_CLOSE_MS)
            await h.cron.tick()
            expect(h.log).toEqual(['close s1', 'close s2'])
        })

        for (const [what, change, log, hidden] of [
            ['its job is removed', (h) => h.cron.remove('other'), ['close s1', 'reveal s2'], []],
            ['its record is cut', (h) => {
                const store = h.deps.store
                const runs = store.runs.bind(store)
                store.runs = (id?: string) => runs(id).filter((run) => run.sessionId !== 's2')
            }, ['close s1', 'reveal s2'], []],
            ['a person opens it', (h) => h.hidden.delete('s2'), ['close s1'], []],
            ['a session is hidden after the pass began', (h) => h.hidden.add('s3'), ['close s1', 'close s2'], ['s3']]
        ] as Array<[string, (h: ReturnType<typeof harness>) => unknown, string[], string[]]>) {
            test(`while ${wait}, ${what}: the next session is read as it is then`, async () => {
                const h = harness()
                await h.cron.runNow(h.job().id)
                await h.cron.runNow(add(h, 'other').id)
                for (const id of ['s1', 's2']) h.states.set(id, { kind: 'idle', since: h.now() })
                h.advance(CRON_IDLE_CLOSE_MS)
                await sweepWhile(h, () => change(h))
                expect(h.log).toEqual(log)
                expect([...h.hidden]).toEqual(hidden)
            })
        }
    }

    test('a run that finishes starting while another session is kept for its subagents keeps its session hidden', async () => {
        const h = harness()
        await h.cron.runNow(h.job().id)
        h.states.set('s1', { kind: 'idle', since: h.now() })
        h.advance(CRON_IDLE_CLOSE_MS)
        const other = add(h, 'other')
        let started: () => void = () => {}
        h.deps.openSession = async () => {
            h.hidden.add('s2')
            h.states.set('s2', { kind: 'working' })
            await new Promise<void>((resolve) => { started = resolve })
            return { sessionId: 's2', terminalStarted: true, promptSent: true }
        }
        const starting = h.cron.runNow(other.id)
        await expect.poll(() => h.hidden.has('s2')).toBe(true)
        h.deps.background!.agentsRun = async (id) => {
            if (id === 's1') { started(); await starting }
            return id === 's1'
        }
        await h.cron.tick()
        expect(h.log).toEqual([])
        expect([...h.hidden]).toEqual(['s1', 's2'])
    })

    const DURING_THE_LOOK: Record<string, { runs: number; happens: (h: ReturnType<typeof harness>, id: string) => unknown }> = {
        'a person opens the run after it': { runs: 2, happens: (h) => h.hidden.delete('s2') },
        'the next run starts': { runs: 1, happens: (h, id) => h.cron.runNow(id) }
    }
    for (const [what, { runs, happens }] of Object.entries(DURING_THE_LOOK)) {
        test(`a hidden run stays for the work it gave when ${what} during the look at its subagents`, async () => {
            const h = harness()
            const { id } = h.job()
            for (let i = 0; i < runs; i++) await h.cron.runNow(id)
            h.states.set('s1', { kind: 'idle', since: h.now() })
            h.states.set('s2', { kind: 'working' })
            h.advance(CRON_IDLE_CLOSE_MS)
            h.deps.background!.hasDelegatedWork = (session) => session === 's1'
            h.deps.background!.agentsRun = async (session) => { if (session === 's1') await happens(h, id); return false }
            await h.cron.tick()
            expect(h.log).toEqual([])
            expect(h.hidden.has('s1')).toBe(true)
        })
    }

    for (const before of ['before the pass', 'during the look at another session']) {
        test(`a hidden run stays for the work it gave when the run after it starts ${before} and is opened while its turns are read`, async () => {
            const h = harness()
            await h.cron.runNow(add(h, 'other').id)
            const { id } = h.job()
            await h.cron.runNow(id)
            if (before === 'before the pass') await h.cron.runNow(id)
            for (const session of ['s1', 's2']) h.states.set(session, { kind: 'idle', since: h.now() })
            h.states.set('s3', { kind: 'working' })
            h.advance(CRON_IDLE_CLOSE_MS)
            let atWork = true
            h.deps.background!.hasDelegatedWork = (session) => session === 's2' && atWork
            h.deps.background!.agentsRun = async (session) => {
                if (session === 's1' && before !== 'before the pass') await h.cron.runNow(id)
                return false
            }
            h.deps.background!.recentTurns = async (session) => { if (session === 's2') h.hidden.delete('s3'); return [] }
            await h.cron.tick()
            await h.cron.tick()
            expect(h.log).toEqual(['close s1'])
            atWork = false
            await h.cron.tick()
            expect(h.log).toEqual(['close s1', 'close s2'])
        })
    }

    for (const answer of ['comes', 'does not come']) {
        test(`a hidden run whose next run starts during the look at another session waits one pass for the work it gave: the answer ${answer}`, async () => {
            const h = harness()
            await h.cron.runNow(add(h, 'other').id)
            const { id } = h.job()
            await h.cron.runNow(id)
            for (const session of ['s1', 's2']) h.states.set(session, { kind: 'idle', since: h.now() })
            h.states.set('s3', { kind: 'working' })
            h.advance(CRON_IDLE_CLOSE_MS)
            h.deps.background!.hasDelegatedWork = (session) => session === 's2'
            h.deps.background!.agentsRun = async (session) => { if (session === 's1') await h.cron.runNow(id); return false }
            await h.cron.tick()
            expect(h.log).toEqual(['close s1'])
            expect([...h.hidden]).toEqual(['s2', 's3'])
            if (answer === 'comes') h.states.set('s2', { kind: 'working' })
            await h.cron.tick()
            expect(h.log).toEqual(answer === 'comes' ? ['close s1'] : ['close s1', 'close s2'])
        })
    }

    test('a hidden run stays for the work it gave when the run after it is opened and another starts during the look at another session', async () => {
        const h = harness()
        await h.cron.runNow(add(h, 'other').id)
        const { id } = h.job()
        await h.cron.runNow(id)
        await h.cron.runNow(id)
        for (const session of ['s1', 's2']) h.states.set(session, { kind: 'idle', since: h.now() })
        for (const session of ['s3', 's4']) h.states.set(session, { kind: 'working' })
        h.advance(CRON_IDLE_CLOSE_MS)
        h.deps.background!.hasDelegatedWork = (session) => session === 's2'
        h.deps.background!.agentsRun = async (session) => {
            if (session === 's1') { h.hidden.delete('s3'); await h.cron.runNow(id) }
            return false
        }
        await h.cron.tick()
        expect(h.log).toEqual(['close s1'])
        await h.cron.tick()
        expect(h.log).toEqual(['close s1', 'close s2'])
    })

    test('a hidden session with no run is shown after another session was closed in the same pass', async () => {
        const h = harness()
        await h.cron.runNow(h.job().id)
        h.states.set('s1', { kind: 'idle', since: h.now() })
        h.hidden.add('stray')
        h.advance(CRON_IDLE_CLOSE_MS)
        await h.cron.tick()
        expect(h.log).toEqual(['close s1', 'reveal stray'])
    })

    test('a session still starting (opened, run not recorded yet) is not taken for an orphan', async () => {
        const h = harness()
        let tickedWhileStarting = false
        h.deps.openSession = async () => {
            h.hidden.add('s1')
            // the scheduler ticks while openSession waits for the prompt to go in
            await h.cron.tick()
            tickedWhileStarting = true
            return { sessionId: 's1', terminalStarted: true, promptSent: true }
        }
        await h.cron.runNow(h.job().id)
        expect(tickedWhileStarting).toBe(true)
        expect(h.log).toEqual([])
        expect([...h.hidden]).toEqual(['s1'])
    })

    test('no output yet (since 0, a restored terminal not drawn) is not idle', async () => {
        const h = harness()
        await h.cron.runNow(h.job().id)
        h.states.set('s1', { kind: 'idle', since: 0 })
        h.advance(CRON_IDLE_CLOSE_MS * 10)
        await h.cron.tick()
        expect(h.log).toEqual([])
    })

    test('Resume clicked twice while the first is starting opens one session', async () => {
        const h = harness()
        await h.cron.runNow(h.job().id)
        h.states.set('s1', { kind: 'idle', since: h.now() })
        h.advance(CRON_IDLE_CLOSE_MS)
        await h.cron.tick()
        h.focusable.delete('s1')
        let release: (id: string) => void = () => {}
        let resumes = 0
        h.deps.background!.resume = () => {
            resumes++
            return new Promise<string>((resolve) => { release = resolve })
        }
        const first = h.cron.openSession('s1')
        const second = h.cron.openSession('s1')
        release('resumed-1')
        expect(await Promise.all([first, second])).toEqual([true, true])
        expect(resumes).toBe(1)
    })

    test('the test timing shortens the idle close', async () => {
        const h = harness({ timing: { idleCloseMs: 1000 } })
        await h.cron.runNow(h.job().id)
        h.states.set('s1', { kind: 'idle', since: h.now() })
        h.advance(1000)
        await h.cron.tick()
        expect(h.log).toEqual(['close s1'])
    })

    test('Open session: a live session is focused; a closed one is resumed and the run follows it', async () => {
        const h = harness()
        const run = await h.cron.runNow(h.job().id)
        expect(await h.cron.openSession('s1')).toBe(true)
        expect(h.log).toEqual([])

        h.states.set('s1', { kind: 'idle', since: h.now() })
        h.advance(CRON_IDLE_CLOSE_MS)
        await h.cron.tick()
        h.focusable.delete('s1')
        expect(await h.cron.openSession('s1')).toBe(true)
        expect(h.log).toEqual(['close s1', `resume ${CONVERSATION.id}`])
        const record = h.cron.runs('job')!.find((r) => r.id === run.id)!
        expect(record.sessionId).toBe('resumed-1')
        expect(record.closedAt).toBeUndefined()
        expect(record.conversation).toEqual(CONVERSATION)

        // gone with nothing to resume
        expect(await h.cron.openSession('never-was')).toBe(false)
    })

    test('the sidebar filter leaves hidden sessions out like threads, except the one on screen', () => {
        const session = (id: string, hidden?: boolean) => ({ id, name: id, cwd: '/w', type: 'regular' as const, ...(hidden ? { hidden } : {}) })
        const workspaces = [
            { id: 'w1', name: 'W1', path: '/w', sessions: [session('a'), session('bg', true), session('t')] },
            { id: 'w2', name: 'W2', path: '/v', sessions: [session('b')] }
        ] as unknown as Workspace[]
        const relations = [{ from: 'a', to: 't', kind: 'opened', at: 1, anchor: { turnTs: '2026-11-24T00:00:00Z' } }] as unknown as SessionRelation[]
        const unlisted = unlistedSessionIds(relations, workspaces)
        expect([...unlisted].sort()).toEqual(['bg', 't'])
        const listed = withoutThreadSessions(workspaces, unlisted)
        expect(listed[0].sessions.map((s) => s.id)).toEqual(['a'])
        expect(listed[1]).toBe(workspaces[1])
        expect(withoutThreadSessions(workspaces, unlisted, ['bg'])[0].sessions.map((s) => s.id)).toEqual(['a', 'bg'])
        // no hidden session, no thread: the same workspaces
        expect(unlistedSessionIds([], [workspaces[1]]).size).toBe(0)
    })
})

test.describe('T1970 Autocron records how the last turn ended', () => {
    async function idleRun() {
        const h = harness({ focusSession: () => false })
        const job = h.job()
        const run = await h.cron.runNow(job.id)
        h.states.set('s1', { kind: 'idle', since: h.now() })
        h.advance(CRON_IDLE_CLOSE_MS)
        return { ...h, jobId: job.id, background: h.deps.background!, record: () => h.cron.runs(job.id)?.find(r => r.id === run.id) }
    }

    test('a Claude failure keeps one masked line and can be resumed without losing the failure', async () => {
        const h = await idleRun()
        const text = 'Connection failed\n token=private-value\r\n' + 'x'.repeat(250)
        h.background.recentTurns = async () => [{ role: 'assistant', ts: null, parts: [{ kind: 'text', text, error: true }] }]
        await Promise.all([h.cron.tick(), h.cron.tick()])
        expect(h.log).toEqual(['close s1'])
        const note = ('Connection failed token=[REDACTED] ' + 'x'.repeat(250)).slice(0, 200)
        expect(h.record()).toMatchObject({ status: 'failed', note, closedAt: h.now(), conversation: CONVERSATION })
        expect(await h.cron.openSession('s1')).toBe(true)
        expect(h.log).toEqual(['close s1', 'resume ' + CONVERSATION.id])
        expect(h.record()).toMatchObject({ status: 'failed', note, sessionId: 'resumed-1' })
        expect(h.record()?.closedAt).toBeUndefined()
    })

    const prompt = { type: 'user', message: { role: 'user', content: 'Check the connection' } }
    const failure = { type: 'assistant', isApiErrorMessage: true, apiError: 'connection_failed',
        message: { role: 'assistant', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'Connection failed' }] } }
    const answer = { type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }] } }
    const notice = { type: 'system', subtype: 'informational', content: 'A console update followed this turn.' }
    const compact = [
        { type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 65000 } },
        { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'Summary of previous conversation.' } }
    ]
    const finishedTask = { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification',
        prompt: '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>Agent "Check" finished</summary>\n</task-notification>' } }
    for (const [name, rows, lastKind, status] of [
        ['failure then notice', [failure, notice], 'notice', 'failed'],
        ['failure then compaction', [failure, ...compact], 'compact', 'failed'],
        ['failure then a finished background task', [failure, finishedTask], 'task_result', 'failed'],
        ['answer then compaction', [failure, prompt, answer, ...compact], 'compact', 'started'],
        ['answer then a finished background task', [failure, prompt, answer, finishedTask], 'task_result', 'started'],
        ['failure then unanswered prompt', [failure, prompt], 'text', 'started']
    ] as const) {
        test(name, async () => {
            const h = await idleRun()
            const turns = parseClaudeTranscript([prompt, ...rows].map((row, i) => JSON.stringify({
                ...row, uuid: String(i), parentUuid: i ? String(i - 1) : null, timestamp: new Date(h.now() + i).toISOString()
            })).join('\n'))
            expect(turns.at(-1)?.parts.at(-1)?.kind).toBe(lastKind)
            expect(turns[1].parts.at(-1)).toMatchObject({ kind: 'text', error: true })
            h.background.recentTurns = async () => turns
            await h.cron.tick()
            expect(h.record()).toMatchObject({ status, closedAt: h.now(), conversation: CONVERSATION })
            expect(h.record()?.note).toBe(status === 'failed' ? 'Connection failed' : undefined)
        })
    }

    test('Chat opens on a failed run that was resumed, not on an older one', () => {
        const { newestSessionRun } = bundled<{ newestSessionRun: (runs: CronRun[], open: Set<string>) => CronRun | undefined }>('src/renderer/src/components/LoopDashboard/AutocronPanel.tsx')
        const run = (id: string, more: Partial<CronRun>): CronRun => ({ id, cronId: 'job', plannedAt: 0, at: 0, trigger: 'scheduled', status: 'started', missedCount: 0, sessionId: id, ...more })
        const older = run('older', {})
        const conversation: CronRunConversation = { agent: 'claude', id: 'c', cwd: '/tmp', name: 'Job' }
        const resumed = run('resumed', { status: 'failed', conversation })
        expect(newestSessionRun([resumed, older], new Set(['resumed', 'older']))?.id).toBe('resumed')
        expect(newestSessionRun([resumed, older], new Set(['older']))?.id).toBe('older')
        expect(newestSessionRun([run('never-began', { status: 'failed' }), older], new Set(['never-began', 'older']))?.id).toBe('older')
    })

    test('a tail of only hooks, notices and compaction leaves the run unchanged', async () => {
        const h = await idleRun()
        h.background.recentTurns = async () => [
            { role: 'user', ts: null, parts: [{ kind: 'compact', text: 'Summary' }] },
            { role: 'user', ts: null, parts: [{ kind: 'hook', text: 'Instructions' }] },
            { role: 'user', ts: null, parts: [{ kind: 'notice', source: 'informational', text: 'Offline' }] }
        ]
        await h.cron.tick()
        expect(h.record()).toMatchObject({ status: 'started', closedAt: h.now(), conversation: CONVERSATION })
        expect(h.record()?.note).toBeUndefined()
    })

    for (const message of ['Usage limit reached', 'Request blocked by safety filter']) {
        test('Codex failure notice — ' + message, async () => {
            const h = await idleRun()
            const row = JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', error: { message } } })
            h.background.recentTurns = async () => [
                ...parseCodexTranscript(row),
                { role: 'user', ts: null, parts: [{ kind: 'hook', text: 'Instructions' }] }
            ]
            await h.cron.tick()
            expect(h.record()).toMatchObject({ status: 'failed', note: message, conversation: CONVERSATION })
        })
    }

    for (const result of ['ordinary answer', 'unreadable transcript']) {
        test(result + ' closes without inventing a failure', async () => {
            const h = await idleRun()
            h.background.recentTurns = async () => {
                if (result === 'unreadable transcript') throw new Error('read failed')
                return [{ role: 'assistant', ts: null, parts: [{ kind: 'text', text: 'Usage limit reached' }] }]
            }
            await h.cron.tick()
            expect(h.record()).toMatchObject({ status: 'started', closedAt: h.now(), conversation: CONVERSATION })
            expect(h.record()?.note).toBeUndefined()
        })
    }

    for (const change of ['working', 'question', 'new output', 'revealed', 'removed']) {
        test('no close if ' + change + ' during the read', async () => {
            const h = await idleRun()
            h.background.recentTurns = async () => {
                await Promise.resolve()
                if (change === 'removed') h.cron.remove(h.jobId)
                else if (change === 'revealed') h.hidden.delete('s1')
                else if (change === 'question') h.states.set('s1', { kind: 'question', question: 'Which folder?' })
                else if (change === 'new output') h.states.set('s1', { kind: 'idle', since: h.now() })
                else h.states.set('s1', { kind: 'working' })
                return [{ role: 'assistant', ts: null, parts: [{ kind: 'text', text: 'Offline', error: true }] }]
            }
            await h.cron.tick()
            expect(h.log).not.toContain('close s1')
            expect(h.record()?.status).toBe(change === 'removed' ? undefined : 'started')
        })
    }
})
