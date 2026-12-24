import { readFileSync, rmSync } from 'fs'
import path from 'path'
import { expect, test } from '@playwright/test'
import { CronStore } from '../../src/main/CronStore'
import type { CronInput, CronJob } from '../../src/shared/autocron'
import { DEFAULT_MISSED } from '../../src/shared/cron'
import { sandbox } from './fixtures/fake-ssh-host'
import { owner } from './fixtures/owner-mac'

const JOB = { name: 'Digest', schedule: '0 8 * * *', agent: 'claude', cwd: '/w', prompt: 'go' }

function edited(missed: unknown, change: CronInput): CronJob {
    const state: Record<string, unknown> = {}
    const store = new CronStore({ get: (key) => structuredClone(state[key]), set: (key, value) => { state[key] = structuredClone(value) } })
    const made = store.create({ ...JOB, ...(missed === undefined ? {} : { missed }) }, 'app')
    if (!made.ok) throw new Error(made.message)
    const saved = store.update(made.job.id, change)
    if (!saved.ok) throw new Error(saved.message)
    return store.get(made.job.id)!
}

test('T1306 changing only the hours of a job set to skip leaves it set to skip', () => {
    expect(edited({ policy: 'skip', withinMinutes: 60 }, { missed: { withinMinutes: 120 } }).missed).toEqual({ policy: 'skip', withinMinutes: 120 })
})

test('T1306 changing only what is done about a missed run keeps its hours', () => {
    expect(edited({ policy: 'once', withinMinutes: 60 }, { missed: { policy: 'notify' } }).missed).toEqual({ policy: 'notify', withinMinutes: 60 })
})

test('T1306 both, neither, and an edit of something else', () => {
    const before = { policy: 'skip', withinMinutes: 60 }
    expect(edited(before, { missed: { policy: 'once', withinMinutes: 30 } }).missed).toEqual({ policy: 'once', withinMinutes: 30 })
    expect(edited(before, { missed: {} }).missed).toEqual(before)
    expect(edited(before, { prompt: 'other' }).missed).toEqual(before)
})

test('T1306 a new job still takes the defaults for what is left out', () => {
    expect(edited({ policy: 'skip' }, {}).missed).toEqual({ policy: 'skip', withinMinutes: DEFAULT_MISSED.withinMinutes })
    expect(edited(undefined, {}).missed).toEqual(DEFAULT_MISSED)
})

test('T1306 the same through the API', async () => {
    const box = sandbox({ tmux: false })
    const mac = await owner(box)
    try {
        const made = mac.crons.create({ ...JOB, missed: { policy: 'skip', withinMinutes: 60 } }, 'app')
        if (!made.ok) throw new Error(made.message)
        const api = JSON.parse(readFileSync(path.join(box.home, '.climanager', 'control-api.json'), 'utf8')) as { url: string; token: string }
        const answer = await fetch(`${api.url}/v1/crons/${made.job.id}`, {
            method: 'POST', headers: { Authorization: `Bearer ${api.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ missed: { withinMinutes: 120 } })
        })
        expect(answer.status).toBe(200)
        expect(mac.crons.get(made.job.id)!.missed).toEqual({ policy: 'skip', withinMinutes: 120 })
    } finally {
        await mac.stop()
        rmSync(box.root, { recursive: true, force: true })
    }
})
