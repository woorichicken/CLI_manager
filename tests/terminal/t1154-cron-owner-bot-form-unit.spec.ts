import { test, expect } from '@playwright/test'
import { CronService } from '../../src/main/CronService'
import { BotService } from '../../src/main/BotService'
import { CronStore } from '../../src/main/CronStore'
import type { CronInput, CronView } from '../../src/shared/autocron'
import { memory } from './fixtures/owner-mac'
import { bundled, mounted } from './fixtures/hook-stand-in'

/**
 * T1154 — the edit form against a job that changes under it: a bot put on, moved or taken off meanwhile (clim, the API)
 * stays as it is unless the person picked one here. And the list of jobs reads the settings once, however many have a bot.
 */

type Form = (props: { initial?: CronView; loopProjects: []; onCancel: () => void; onSaved: () => void }) => unknown
let CronForm: Form
test.beforeAll(() => {
    CronForm = bundled<{ CronForm: Form }>('src/renderer/src/components/LoopDashboard/AutocronPanel.tsx').CronForm
})

const JOB = { id: 'job-1', name: 'inbox', schedule: '0 8 * * *', mode: 'new', agent: 'node inbox.mjs', cwd: '/tmp', prompt: 'go', enabled: true, missed: { policy: 'once', withinMinutes: 360 }, createdBy: 'app', createdAt: 1, updatedAt: 1, nextRunAt: null, lastRun: null } as CronView
const owned = (ownerBot?: string): CronView => ({ ...JOB, ...(ownerBot ? { ownerBot } : {}) })

function opened(initial: CronView) {
    const saved: CronInput[] = []
    Object.assign(globalThis, { window: { api: { updateCron: async (_id: string, input: CronInput) => {
        saved.push(input)
        return { success: true, data: initial }
    } } } })
    const form = mounted(CronForm, { initial, loopProjects: [] as [], onCancel: () => undefined, onSaved: () => undefined })
    return {
        meanwhile: (job: CronView) => form.withProps({ initial: job }),
        rename: (value: string) => (form.byId('autocron-name').onChange as (event: unknown) => void)({ target: { value } }),
        pick: (name: string) => (form.byComponent('AutocronOwnerBotField').onChange as (name: string) => void)(name),
        kind: (mode: string) => (form.byId(`autocron-mode-${mode}`).onClick as () => void)(),
        save: async (): Promise<CronInput> => {
            await (form.byId('autocron-save').onClick as (event: unknown) => Promise<void>)({ detail: 1 })
            return saved[saved.length - 1]
        }
    }
}

test.describe('T1154 a job\'s bot while its form is open', () => {
    test.afterEach(() => {
        delete (globalThis as { window?: unknown }).window
    })

    for (const [what, before, now] of [['put on', undefined, 'event'], ['moved', 'event', 'contest'], ['taken off', 'event', undefined]] as const) {
        test(`${what} meanwhile: saving another change says nothing of it`, async () => {
            const form = opened(owned(before))
            form.meanwhile(owned(now))
            form.rename('inbox, renamed')
            const input = await form.save()
            expect(input.name).toBe('inbox, renamed')
            expect(input).not.toHaveProperty('ownerBot')
        })
    }

    test('what the person picked is sent, also when the job came to it or left it meanwhile', async () => {
        const put = opened(owned())
        put.pick('event')
        expect(await put.save()).toMatchObject({ ownerBot: 'event' })

        const off = opened(owned('event'))
        off.meanwhile(owned('contest'))
        off.pick('')
        expect(await off.save()).toMatchObject({ ownerBot: null })
    })

    test('a job that woke a bot, made another kind, stays with that bot', async () => {
        const form = opened({ ...JOB, mode: 'bot', bot: 'event', agent: undefined, cwd: undefined })
        expect(await form.save()).not.toHaveProperty('ownerBot')
        form.kind('new')
        expect(await form.save()).toMatchObject({ mode: 'new', ownerBot: 'event' })
    })
})

test('T1154 the list of jobs reads the settings once for all their bots, and not at all when none has one', () => {
    let reads = 0
    const bots = new BotService({ root: () => {
        reads++
        return '/nowhere'
    } } as never)
    const readsFor = (inputs: CronInput[]): number => {
        const store = new CronStore(memory({}))
        inputs.forEach((input, i) => expect(store.create({ ...input, name: `job ${i}` }, 'app')).toMatchObject({ ok: true }))
        const service = new CronService({ store, loops: () => ({ projects: [], sessions: [] }), apiOn: () => true, bots } as never)
        reads = 0
        const views = service.views()
        expect(views.filter((view) => view.ownerBotMissing || view.problem)).toHaveLength(inputs.filter((input) => input.ownerBot || input.bot).length)
        return reads
    }
    const plain: CronInput = { schedule: '0 8 * * *', agent: 'claude', cwd: '/tmp', prompt: 'go' }
    const wakes: CronInput = { schedule: '0 8 * * *', mode: 'bot', bot: 'event', prompt: 'go' }
    const sixteen = Array.from({ length: 16 }, (_, i): CronInput => (i % 2 ? wakes : { ...plain, ownerBot: i % 4 ? 'event' : 'contest' }))
    expect(readsFor(sixteen)).toBe(1)
    expect(readsFor([{ ...plain, ownerBot: 'event' }])).toBe(1)
    expect(readsFor([plain, plain])).toBe(0)
})
