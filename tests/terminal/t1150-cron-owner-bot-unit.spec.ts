import { test, expect } from '@playwright/test'
import { CronService } from '../../src/main/CronService'
import { CronStore, CRONS_KEY } from '../../src/main/CronStore'
import { cronRev } from '../../src/main/sharedWorkRows'
import { botOfCron, cronRuns, type CronInput, type CronJob } from '../../src/shared/autocron'
import { climCronNew } from '../../src/renderer/src/utils/cronForAgent'
import { memory } from './fixtures/owner-mac'

/**
 * T1150 — a job that opens a session or types into a loop can belong to a bot (`ownerBot`): kept, changed and taken off;
 * never on a bot job; never a reason to wake the bot, to fail or to stop; and kept through an app that does not know it.
 */

const SCRIPT: CronInput = { name: 'event inbox', schedule: '*/10 * * * *', agent: 'node /opt/scripts/inbox.mjs --bot event', cwd: '/tmp', prompt: 'check' }

function setup(bots = ['event', 'contest']) {
    const data: Record<string, unknown> = {}
    const store = new CronStore(memory(data))
    const opened: Array<Record<string, unknown>> = []
    const typed: string[] = []
    const woken: string[] = []
    const notices: string[] = []
    const service = new CronService({
        store,
        openSession: async (input: Record<string, unknown>) => {
            opened.push(input)
            return { sessionId: `s-${opened.length}`, terminalStarted: true, promptSent: true }
        },
        loops: () => ({ projects: [{ id: 'loop-1', name: 'L', path: '/tmp' }], sessions: [{ loopProjectId: 'loop-1', terminalId: 'term-1' }] }),
        typeIntoLoop: async (_terminal: string, text: string) => {
            typed.push(text)
            return 'submitted'
        },
        apiOn: () => true, hasTerminal: () => true, attachedPty: () => 'pty', loopRefusal: async () => null, ensureMainWindow: async () => undefined,
        notify: (title: string) => void notices.push(title), focusSession: () => true,
        bots: { exists: (name: string) => bots.includes(name), wake: async (name: string) => {
            woken.push(name)
            return { status: 'typed', sessionId: 'bot-session', promptSent: true }
        } }
    } as never)
    const make = (input: CronInput): CronJob => {
        const made = store.create(input, 'app')
        if (!made.ok) throw new Error(made.message)
        return made.job
    }
    return { data, store, service, opened, typed, woken, notices, make, bots }
}

test.describe('T1150 the bot a job belongs to', () => {
    test('put on, left alone, changed and taken off; a wrong name is refused', () => {
        const { store, make } = setup()
        const job = make({ ...SCRIPT, ownerBot: 'event' })
        expect(job).toMatchObject({ mode: 'new', ownerBot: 'event' })
        expect(job.bot).toBeUndefined()

        expect(store.update(job.id, { prompt: 'look' })).toMatchObject({ ok: true, job: { ownerBot: 'event', prompt: 'look' } })
        expect(store.update(job.id, { ownerBot: 'contest' })).toMatchObject({ ok: true, job: { ownerBot: 'contest', mode: 'new' } })
        for (const bad of ['Not A Bot', '../x', 'none', 7]) expect(store.update(job.id, { ownerBot: bad }), String(bad)).toMatchObject({ ok: false, message: expect.stringContaining('ownerBot') })
        expect(store.get(job.id)?.ownerBot, 'a refusal changes nothing').toBe('contest')
        for (const none of [null, '']) {
            store.update(job.id, { ownerBot: 'event' })
            expect(store.update(job.id, { ownerBot: none })).toMatchObject({ ok: true })
            expect(store.get(job.id)).not.toHaveProperty('ownerBot')
        }
        expect(make({ name: 'loop job', schedule: '0 8 * * *', mode: 'attach', loopProjectId: 'loop-1', prompt: 'go', ownerBot: 'event' })).toMatchObject({ mode: 'attach', ownerBot: 'event' })
    })

    test('a bot job belongs to the bot it wakes: another is refused, and changing the kind of job never leaves a stray one', () => {
        const { store, make } = setup()
        expect(store.create({ name: 'w', schedule: '0 8 * * *', mode: 'bot', bot: 'event', prompt: 'go', ownerBot: 'contest' }, 'app')).toMatchObject({ ok: false, message: expect.stringContaining('belongs to the bot it wakes') })
        expect(store.create({ name: 'w', schedule: '0 8 * * *', mode: 'bot', bot: 'event', prompt: 'go', ownerBot: null }, 'app')).toMatchObject({ ok: true })

        const job = make({ ...SCRIPT, ownerBot: 'event' })
        expect(store.update(job.id, { mode: 'attach', loopProjectId: 'loop-1' })).toMatchObject({ ok: true, job: { ownerBot: 'event' } })
        expect(store.update(job.id, { mode: 'bot', bot: 'contest' })).toMatchObject({ ok: true })
        expect(store.get(job.id)).not.toHaveProperty('ownerBot')
        expect(botOfCron(store.get(job.id)!)).toBe('contest')
        expect(store.update(job.id, { mode: 'new', agent: 'claude', cwd: '/tmp' })).toMatchObject({ ok: true })
        expect(botOfCron(store.get(job.id)!)).toBeUndefined()
    })

    test('it runs as it did: a session is opened or a line typed, the bot is not woken, and a conditional bot run refuses it', async () => {
        const { store, service, opened, typed, woken, make } = setup()
        const plain = make({ ...SCRIPT, name: 'plain' })
        const owned = make({ ...SCRIPT, name: 'owned', ownerBot: 'event' })
        await service.runNow(plain.id)
        const run = await service.runNow(owned.id)
        expect(run).toMatchObject({ status: 'started', sessionId: 's-2' })
        const same = ({ name: _name, ...rest }: Record<string, unknown>): unknown => rest
        expect(same(opened[1]), 'nothing of the bot reaches the session').toEqual(same(opened[0]))

        const loop = make({ name: 'loop job', schedule: '0 8 * * *', mode: 'attach', loopProjectId: 'loop-1', prompt: 'go on', ownerBot: 'event' })
        expect(await service.runNow(loop.id)).toMatchObject({ status: 'started' })
        expect(typed).toEqual(['go on'])
        expect(woken).toEqual([])

        const sent: string[] = []
        const expected = { updatedAt: store.get(owned.id)!.updatedAt, bot: 'event', lastRunId: run!.id, sessionId: 's-2', controlledBy: 'autocron', connectedAt: '' }
        await expect(service.runExpected(owned.id, expected as never, async (prompt) => {
            sent.push(prompt)
            return true
        })).rejects.toThrow()
        expect(sent).toEqual([])
    })

    test('its bot removed or renamed: said, while the job stays on, keeps its next run and runs', async () => {
        const { store, service, bots, notices, make } = setup()
        const job = make({ ...SCRIPT, ownerBot: 'event' })
        expect(service.view(store.get(job.id)!)).not.toHaveProperty('ownerBotMissing')
        bots.splice(0)
        const view = service.view(store.get(job.id)!)
        expect(view).toMatchObject({ enabled: true, ownerBot: 'event', ownerBotMissing: true, nextRunAt: expect.any(Number) })
        expect(view.problem, 'a problem would mean it cannot run').toBeUndefined()
        expect(await service.runNow(job.id)).toMatchObject({ status: 'started' })
        expect(notices).toEqual([])
        expect(store.get(job.id)).toMatchObject({ enabled: true, ownerBot: 'event' })
        expect(service.state().crons.map((cron) => cron.id)).toEqual([job.id])
    })

    test('left behind by an app that does not know the field, it is not read on a bot job and goes with the next save', () => {
        const { data, store, service, make } = setup([])
        const job = make({ ...SCRIPT, ownerBot: 'event' })
        // that app keeps fields it does not know, also when the job is turned into one that wakes a bot
        data[CRONS_KEY] = [{ ...job, mode: 'bot', bot: 'contest', agent: undefined, cwd: undefined }]
        const kept = store.get(job.id)!
        expect(botOfCron(kept)).toBe('contest')
        expect(service.view(kept)).not.toHaveProperty('ownerBotMissing')
        expect(store.update(job.id, { mode: 'new', agent: 'claude', cwd: '/tmp' })).toMatchObject({ ok: true })
        expect(store.get(job.id), 'not put under the first bot again').not.toHaveProperty('ownerBot')
    })

    test('the digest an edit is checked by does not move with it: an app that cannot read the field can still press Run now', () => {
        const { make } = setup()
        const job = make({ ...SCRIPT, ownerBot: 'event' })
        const { ownerBot: _dropped, ...asAnOlderAppReadsIt } = job
        expect(cronRev(asAnOlderAppReadsIt)).toBe(cronRev(job))
    })

    test('what a row says it runs, and the clim line that makes the same job', () => {
        const runs = (agent: string) => cronRuns({ mode: 'new', agent })
        expect(runs('node /Users/x/.claude/skills/a/inbox-dispatch.mjs --bot event')).toEqual({ kind: 'script', words: 'node inbox-dispatch.mjs --bot event' })
        expect(runs('bash ~/jobs/run-all.sh check')).toEqual({ kind: 'script', words: 'bash run-all.sh check' })
        expect(runs('./tick.sh')).toEqual({ kind: 'script', words: 'tick.sh' })
        expect(runs('claude --model haiku')).toEqual({ kind: 'session', words: 'claude --model haiku' })
        expect(runs('/opt/homebrew/bin/codex')).toEqual({ kind: 'session', words: 'codex' })
        expect(runs('cldy')).toEqual({ kind: 'session', words: 'cldy' })
        expect(cronRuns({ mode: 'new', template: 'Haiku' })).toEqual({ kind: 'session', words: 'template "Haiku"' })
        expect(cronRuns({ mode: 'attach' }).kind).toBe('loop')
        expect(cronRuns({ mode: 'bot' }).kind).toBe('bot')
        expect(climCronNew({ ...SCRIPT, mode: 'new', ownerBot: 'event' })).toContain(' --owner-bot event ')
        expect(climCronNew({ ...SCRIPT, mode: 'new' })).not.toContain('--owner-bot')
    })
})
