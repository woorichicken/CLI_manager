import { test, expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { CronService, type CronServiceDeps } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'

/** T2176 — An Autocron job that opens a session is saved only with a folder this Mac has; a job already saved can be edited when its folder is gone. */

const saved = new Map<string, unknown>()
const folders = new Set(['/work', '/other'])
const service = (deps: Partial<CronServiceDeps> = { hasFolder: (path) => folders.has(path) }): CronService => new CronService({
    store: new CronStore({ get: (key: string) => saved.get(key), set: (key: string, value: unknown) => void saved.set(key, value) } as never),
    apiOn: () => true, loops: () => ({ projects: [], sessions: [] }), ...deps
} as CronServiceDeps)
const JOB = { name: 'Morning', schedule: '0 8 * * *', agent: 'claude', cwd: '/work', prompt: 'go' }

test.beforeEach(() => saved.clear())

test('T2176 a folder that is not there is refused by name, and nothing is saved', () => {
    const crons = service()
    expect(crons.create({ ...JOB, cwd: ' /no/such ' }, 'app')).toEqual({ ok: false, message: 'cwd: there is no folder /no/such on this Mac' })
    expect(crons.views()).toEqual([])
    expect(crons.create(JOB, 'app').ok).toBe(true)
})

test('T2176 an edit is refused only for a new folder that is not there', () => {
    const crons = service()
    crons.create(JOB, 'app')
    expect(crons.update('Morning', { cwd: '/no/such' })).toMatchObject({ ok: false, message: 'cwd: there is no folder /no/such on this Mac' })
    expect(crons.views()[0].cwd).toBe('/work')
    expect(crons.update('Morning', { cwd: '/other' }).ok).toBe(true)
    folders.delete('/other')
    expect(crons.update('Morning', { cwd: '/other', prompt: 'go on' }).ok).toBe(true)
    expect(crons.update('Morning', { enabled: false }).ok).toBe(true)
    folders.add('/other')
})

test('T2176 a folder that is not a whole path is refused for that, not as one that is not there', () => {
    const crons = service({ hasFolder: (path) => existsSync(path) })
    for (const cwd of ['src', './src', '~/src']) expect(crons.create({ ...JOB, cwd }, 'app'), cwd).toEqual({ ok: false, message: `cwd: ${cwd} is not a whole path — give one that starts with /` })
    expect(crons.create({ ...JOB, cwd: process.cwd() }, 'app').ok).toBe(true)
    expect(crons.update('Morning', { cwd: 'src' }).ok).toBe(false)
})

test('T2176 jobs that open no folder do not ask for one', () => {
    const crons = service()
    expect(crons.create({ ...JOB, mode: 'bot', bot: 'ops', cwd: '/no/such' }, 'app').ok).toBe(true)
    expect(crons.create({ ...JOB, name: 'Loop', mode: 'attach', loopProjectId: 'l', cwd: '/no/such' }, 'app').ok).toBe(true)
})
