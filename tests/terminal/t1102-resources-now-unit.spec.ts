import { test, expect } from '@playwright/test'
import type { SystemInfo } from '../../src/shared/types'
import type { ResourcesNow } from '../../src/shared/resources'
import { countSessionActivity, sessionActivityHere } from '../../src/main/systemMonitorInfo'
import { nobodyWords, tilesNow } from '../../src/renderer/src/components/SystemMonitor/nowWords'

/** T1102 — the System Monitor's «now» without Electron: a tile never puts numbers of two moments side by side. */

const info = {
    cpu: { usage: { total: 12 }, perCore: [4, 20] },
    terminal: { activeSessionCount: 9, workingCount: 3, waitingCount: 0 }
} as unknown as SystemInfo
const now = {
    mac: 'Test Mac', status: 'ok', recording: { state: 'on', since: 1, sizeBytes: 1, keepDays: 7 },
    now: { at: 1, cpuPercent: 98, cores: 2 }, corePercents: [97, 99], sessions: { count: 4, agents: 2, working: 1, waiting: 1, unseen: 1, memoryBytes: 5 }
} as unknown as ResourcesNow

test('T1102 with a recording every number is its last reading\'s; with none, all are the page\'s own', () => {
    const recorded = { cpuPercent: 98, corePercents: [97, 99], sessions: { total: 4, agents: 2, working: 1, waiting: 1, unseen: 1, memoryBytes: 5 } }
    expect(tilesNow(now, info)).toEqual(recorded)
    expect(tilesNow(now, null), 'another Mac').toEqual(recorded)
    expect(tilesNow({ ...now, corePercents: null }, info).corePercents, 'the first reading has no cores: not the old ones').toBeNull()
    const opened = { cpuPercent: 12, corePercents: [4, 20], sessions: { total: 9, agents: 0, working: 3, waiting: 0, unseen: 0, memoryBytes: 0 } }
    expect(tilesNow({ ...now, now: null, corePercents: null }, info), 'recording off').toEqual(opened)
    expect(tilesNow(null, info)).toEqual(opened)
    expect(tilesNow(null, null)).toEqual({ cpuPercent: null, corePercents: null, sessions: null })
})

test('T1102 an empty table says why: nothing is on its way while recording is off', () => {
    for (const state of ['off', 'failed', 'disk-full'] as const) {
        expect(nobodyWords(null, state)).not.toContain('first minute')
        expect(nobodyWords(null, state)).toContain('pick a moment')
    }
    expect(nobodyWords(null, 'off')).toContain('Recording is off')
    for (const state of ['starting', 'on', null] as const) expect(nobodyWords(null, state)).toContain('first minute')
    expect(nobodyWords(5, 'off')).toBe('Nothing was recorded at that moment.')
})

test('T1102 who works and who waits is of the sessions that run on this Mac', () => {
    const mirror = { ids: () => ['here', 'there', 'gone'], hasExited: (id: string) => id === 'gone', screenStatus: (id: string) => ({ busy: false, question: id === 'gone' ? null : 'Proceed?' }) }
    expect(countSessionActivity(mirror, () => null)).toEqual({ working: 0, waiting: 2 })
    expect(countSessionActivity(mirror, () => null, new Set(['here', 'gone']))).toEqual({ working: 0, waiting: 1 })
    // another Mac opened it here and no window shows it
    expect(sessionActivityHere(mirror, () => null, new Set(['here', 'from-the-macbook']))).toEqual({ working: 0, waiting: 1, unseen: 1 })
})
