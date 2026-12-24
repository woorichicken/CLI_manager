import { test, expect } from '@playwright/test'
import { jobGroups, needsLook, nextWords, runSince, runWord, whatStarts, whenWords } from '../../src/renderer/src/phone/phoneJobsView'
import type { PhoneJob, PhoneJobMac, PhoneJobRun } from '../../src/shared/phoneJobs'

/** T1041 — what the phone's Autocron screen shows and in which order, without a page. */

const run = (extra: Partial<PhoneJobRun> = {}): PhoneJobRun => ({ id: 'r', at: 1, status: 'started', trigger: 'scheduled', note: null, session: null, ...extra })
const job = (id: string, extra: Partial<PhoneJob> = {}): PhoneJob => ({ id, mac: null, name: id, enabled: true, schedule: '0 8 * * *', mode: 'new', runs: 'claude', tidy: false, nextRunAt: 100, lastRun: run(), problem: null, ...extra })
const mini: PhoneJobMac = { id: 'mini', name: 'Mini', reachable: true, url: null, readOnly: null, urlNote: '' }

test('T1041 trouble first, then the next to run, the paused ones last; one group per Mac', () => {
    const jobs = [
        job('paused-failed', { enabled: false, nextRunAt: null, lastRun: run({ status: 'failed' }) }),
        job('late', { nextRunAt: 900 }),
        job('soon', { nextRunAt: 50 }),
        job('failed', { nextRunAt: 800, lastRun: run({ status: 'failed' }) }),
        job('switched-off', { enabled: false, nextRunAt: null, problem: 'switched off after 10 failed runs in a row' }),
        job('missed', { nextRunAt: 70, lastRun: run({ status: 'missed' }) })
    ]
    const [alone] = jobGroups(jobs, 'june')
    expect(alone.title).toBeNull()
    expect(alone.jobs.map((entry) => entry.id)).toEqual(['failed', 'switched-off', 'soon', 'missed', 'late', 'paused-failed'])
    expect(jobs.filter(needsLook).map((entry) => entry.id)).toEqual(['failed', 'switched-off'])

    const two = jobGroups([job('far', { mac: { ...mini, reachable: false, readOnly: 'Can\'t reach Mini · as of 9:04 PM.' } }), ...jobs], 'june')
    expect(two.map((group) => [group.title, group.note])).toEqual([['june', null], ['Mini', 'Can\'t reach Mini · as of 9:04 PM.']])
    // every job on another Mac: its name says so
    expect(jobGroups([job('far', { mac: mini })], 'june').map((group) => group.title)).toEqual(['Mini'])
    expect(jobGroups([], 'june')).toEqual([])
})

test('T1041 times and results in words', () => {
    const now = new Date(2026, 11, 24, 15, 0).getTime()
    const at = (day: number, hour: number): number => new Date(2026, 11, day, hour, 5).getTime()
    expect([at(24, 0), at(24, 23), at(25, 8), at(23, 8), at(28, 8), at(20, 8), at(31, 8), at(10, 8)].map((when) => whenWords(when, now))).toEqual([
        'today 00:05', 'today 23:05', 'tomorrow 08:05', 'yesterday 08:05', 'Mon 08:05', 'Sun 08:05', 'Dec 31 08:05', 'Dec 10 08:05'
    ])
    expect(nextWords(job('a', { nextRunAt: at(25, 8) }), now)).toBe('Next tomorrow 08:05')
    expect(nextWords(job('a', { enabled: false }), now)).toBe('Paused')
    expect(nextWords(job('a', { nextRunAt: null }), now)).toBe('No next run')
    expect(nextWords(job('a', { mac: { ...mini, reachable: false } }), now)).toBe('Waits for Mini')
    expect([run(), run({ trigger: 'caught-up' }), run({ status: 'failed' }), run({ status: 'missed' })].map(runWord)).toEqual(['Ran', 'Ran late', 'Failed', 'Missed'])
    expect([job('a'), job('b', { mode: 'attach', runs: '' }), job('c', { mode: 'bot', runs: 'scout' }), job('d', { mode: 'bot', runs: 'scout', tidy: true })].map(whatStarts)).toEqual([
        'Starts a new claude session', 'Types into a loop', 'Wakes the bot scout', 'Tidies the memory of the bot scout'
    ])
})

test('T1041 the run a press made is the new manual one', () => {
    const before = new Set(['old-manual', 'old'])
    expect(runSince(before, null)).toBeNull()
    expect(runSince(before, [run({ id: 'timer' }), run({ id: 'old-manual', trigger: 'manual' })])).toBeNull()
    expect(runSince(before, [run({ id: 'timer' }), run({ id: 'new', trigger: 'manual', status: 'failed' }), run({ id: 'old' })])?.id).toBe('new')
})
