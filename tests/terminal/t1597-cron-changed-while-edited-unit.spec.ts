import { expect, test } from '@playwright/test'
import { CronService, type CronServiceDeps } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import type { CronInput, CronView } from '../../src/shared/autocron'

/**
 * T1597 — Saving an Autocron job over the job as the form was opened on: one that someone else changed since is not put
 * over, and comes back as it is now. What the save does not send (whether it is paused, whose bot it is) refuses nothing.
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

test('T1597 a job nobody changed is saved, and one that is gone is still gone', () => {
    const { service, seen, now } = opened()
    expect(service.update(seen.id, FORM, seen).ok).toBe(true)
    expect(now().prompt).toBe('go, in short')
    service.remove(seen.id)
    expect(service.update(seen.id, FORM, seen)).toEqual({ ok: false, message: 'no such job' })
})

test('T1597 a save that does not say what it saw changes the job as before: Pause, the Control API', () => {
    const { service, seen, now } = opened()
    service.update(seen.id, { schedule: '0 9 * * *' })
    expect(service.update(seen.id, { enabled: false }).ok).toBe(true)
    expect(now()).toMatchObject({ enabled: false, schedule: '0 9 * * *' })
})
