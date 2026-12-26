import { expect, test } from '@playwright/test'
import { CronService, type CronServiceDeps } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import type { CronInput, CronView } from '../../src/shared/autocron'

/**
 * T1597 — Saving an Autocron job over the job as the form was opened on: one that someone else changed since is not put
 * over, and comes back as it is now. What the save would leave as it is (paused, whose bot it is) refuses nothing — judged by
 * what would be saved, not by what is sent: a job made to wake a bot loses the bot it belonged to.
 */

function opened(more: CronInput = {}): { service: CronService; seen: CronView; now: () => CronView } {
    const state: Record<string, unknown> = {}
    const store = new CronStore({ get: (key) => structuredClone(state[key]), set: (key, value) => { state[key] = structuredClone(value) } })
    const service = new CronService({ store, apiOn: true, botExists: () => true, loops: () => ({ projects: [] }) } as unknown as CronServiceDeps)
    const made = service.create({ name: 'Digest', schedule: '0 8 * * *', agent: 'claude', cwd: '/w', prompt: 'go', ...more }, 'app')
    if (!made.ok) throw new Error(made.message)
    return { service, seen: structuredClone(made.cron), now: () => service.get(made.cron.id)! }
}

const FORM: CronInput = { name: 'Digest', mode: 'new', agent: 'claude', template: '', cwd: '/w', prompt: 'go, in short', schedule: '0 8 * * *', missed: { policy: 'once', withinMinutes: 360 } }

for (const change of [
    { schedule: '0 9 * * *' }, { name: 'Morning digest' }, { prompt: 'go twice' }, { agent: 'codex' }, { cwd: '/other' }, { missed: { policy: 'skip' as const } }
] satisfies CronInput[]) {
    test(`T1597 a job whose ${Object.keys(change)[0]} was changed meanwhile is not put over`, () => {
        const { service, seen, now } = opened()
        expect(service.update(seen.id, change).ok).toBe(true)
        const before = now()
        const refused = service.update(seen.id, FORM, seen)
        expect(refused).toMatchObject({ ok: false, changed: change })
        expect(now()).toEqual(before)

        const told = 'changed' in refused ? refused.changed! : seen
        expect(service.update(seen.id, FORM, told).ok, 'saved again, after it was told').toBe(true)
        expect(now()).toMatchObject({ prompt: 'go, in short', schedule: '0 8 * * *' })
    })
}

test('T1597 changed a second time after it was told, it is told again', () => {
    const { service, seen } = opened()
    service.update(seen.id, { schedule: '0 9 * * *' })
    const first = service.update(seen.id, FORM, seen)
    service.update(seen.id, { schedule: '0 10 * * *' })
    expect(service.update(seen.id, FORM, first.changed)).toMatchObject({ ok: false, changed: { schedule: '0 10 * * *' } })
})

test('T1597 paused or put under a bot meanwhile, it is saved and stays so', () => {
    const { service, seen, now } = opened()
    service.update(seen.id, { enabled: false, ownerBot: 'keeper' })
    expect(service.update(seen.id, FORM, seen).ok).toBe(true)
    expect(now()).toMatchObject({ enabled: false, ownerBot: 'keeper', prompt: 'go, in short' })
})

test('T1597 a bot picked here is not put over one that someone else picked', () => {
    const { service, seen, now } = opened()
    service.update(seen.id, { ownerBot: 'keeper' })
    expect(service.update(seen.id, { ...FORM, ownerBot: 'scout' }, seen)).toMatchObject({ ok: false, changed: { ownerBot: 'keeper' } })
    expect(now().ownerBot).toBe('keeper')
})

const AS: Record<string, CronInput> = {
    new: FORM,
    template: { ...FORM, agent: '', template: 'Mine' },
    attach: { name: 'Digest', mode: 'attach', loopProjectId: 'l1', prompt: 'go, in short', schedule: '0 8 * * *', missed: { policy: 'once', withinMinutes: 360 } },
    bot: { name: 'Digest', mode: 'bot', bot: 'scout', task: 'prompt', prompt: 'go, in short', schedule: '0 8 * * *', missed: { policy: 'once', withinMinutes: 360 } },
    tidy: { name: 'Digest', mode: 'bot', bot: 'scout', task: 'tidy', schedule: '0 8 * * *', missed: { policy: 'once', withinMinutes: 360 } }
}

for (const [what, before, since] of [['put on', undefined, 'keeper'], ['moved', 'keeper', 'event']] as const) {
    test(`T1597 the bot it belongs to, ${what} meanwhile, does not go without a word when the job is made to wake a bot`, () => {
        const { service, seen, now } = opened(before ? { ownerBot: before } : {})
        service.update(seen.id, { ownerBot: since })
        const refused = service.update(seen.id, AS.bot, seen)
        expect(refused).toMatchObject({ ok: false, changed: { ownerBot: since } })
        expect(now()).toMatchObject({ mode: 'new', ownerBot: since })
        expect(service.update(seen.id, AS.bot, refused.changed).ok, 'saved again, after it was told').toBe(true)
        expect(now()).toMatchObject({ mode: 'bot', bot: 'scout' })
        expect(now()).not.toHaveProperty('ownerBot')
    })
}

test('T1597 where the bot stays, or was taken off anyway, the job is saved at once', () => {
    const kept = opened()
    kept.service.update(kept.seen.id, { ownerBot: 'keeper' })
    expect(kept.service.update(kept.seen.id, AS.attach, kept.seen).ok).toBe(true)
    expect(kept.now()).toMatchObject({ mode: 'attach', ownerBot: 'keeper' })

    const off = opened({ ownerBot: 'keeper' })
    off.service.update(off.seen.id, { ownerBot: null })
    expect(off.service.update(off.seen.id, AS.bot, off.seen).ok).toBe(true)
})

test('T1597 whatever is changed and whatever kind the job is made, nothing changed goes without a word', () => {
    const changes: Array<[keyof CronView, CronInput]> = [
        ['name', { name: 'Morning' }], ['schedule', { schedule: '0 9 * * *' }], ['prompt', { prompt: 'other' }], ['enabled', { enabled: false }], ['agent', { agent: 'codex' }],
        ['template', { agent: '', template: 'Theirs' }], ['cwd', { cwd: '/other' }], ['missed', { missed: { policy: 'skip' } }], ['ownerBot', { ownerBot: 'keeper' }],
        ['loopProjectId', { mode: 'attach', loopProjectId: 'l9' }], ['bot', { mode: 'bot', bot: 'keeper' }], ['task', { mode: 'bot', bot: 'keeper', task: 'tidy' }]
    ]
    const asked: string[] = []
    for (const [field, change] of changes) for (const [kind, form] of Object.entries(AS)) {
        const { service, seen, now } = opened()
        expect(service.update(seen.id, change).ok, field).toBe(true)
        const theirs = structuredClone(now())
        const saved = service.update(seen.id, form, seen)
        if (saved.ok) expect(now()[field], `${field} → ${kind}`).toEqual(theirs[field])
        else {
            expect(saved.changed, `${field} → ${kind}`).toBeDefined()
            asked.push(`${field} → ${kind}`)
        }
    }
    const kinds = Object.keys(AS)
    const silent = changes.flatMap(([field]) => kinds.map((kind) => `${field} → ${kind}`)).filter((pair) => !asked.includes(pair))
    expect(silent, 'saved at once: what stays').toEqual([...kinds.map((kind) => `enabled → ${kind}`), 'ownerBot → new', 'ownerBot → template', 'ownerBot → attach'])
})

test('T1597 a change that is also the one written here is saved at once', () => {
    const { service, seen, now } = opened()
    service.update(seen.id, { prompt: 'go, in short' })
    expect(service.update(seen.id, FORM, seen).ok).toBe(true)
    expect(now().prompt).toBe('go, in short')
})

test('T1597 a job nobody changed is saved, and one that is gone is still gone', () => {
    const { service, seen, now } = opened()
    expect(service.update(seen.id, FORM, seen).ok).toBe(true)
    expect(now().prompt).toBe('go, in short')
    service.remove(seen.id)
    expect(service.update(seen.id, FORM, seen)).toEqual({ ok: false, message: 'no such job' })
})

for (const [what, name] of [['left as it was', 'Digest'], ['emptied', '']] as const) {
    test(`T1597 a job that is gone is not another one whose name is its id: the name ${what}`, () => {
        const { service, seen } = opened()
        const other = service.create({ name: seen.id, schedule: '0 8 * * *', agent: 'claude', cwd: '/w', prompt: 'go' }, 'app')
        if (!other.ok) throw new Error(other.message)
        service.remove(seen.id)
        expect(service.get(seen.id)?.id, 'by name it is found, as the Control API and clim ask').toBe(other.cron.id)
        for (const saw of [seen, structuredClone(other.cron)]) expect(service.update(seen.id, { ...FORM, name }, saw), 'also when it is saved again').toEqual({ ok: false, message: 'no such job' })
        expect(service.get(other.cron.id)).toEqual(other.cron)
        expect(service.update(seen.id, { enabled: false }).ok, 'a save that says nothing it saw still goes by name').toBe(true)
        expect(service.get(other.cron.id)?.enabled).toBe(false)
    })
}

test('T1597 a save that does not say what it saw changes the job as before: Pause, the Control API', () => {
    const { service, seen, now } = opened()
    service.update(seen.id, { schedule: '0 9 * * *' })
    expect(service.update(seen.id, { enabled: false }).ok).toBe(true)
    expect(now()).toMatchObject({ enabled: false, schedule: '0 9 * * *' })
})
