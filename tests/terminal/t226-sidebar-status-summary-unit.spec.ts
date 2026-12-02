import { test, expect } from '@playwright/test'
import { countScreenStates } from '../../src/renderer/src/hooks/useSessionScreenStatus'
import { SESSION_STATUS_OPTIONS, statusOptionOn } from '../../src/renderer/src/components/SessionStatusOptions'
import { searchSettings } from '../../src/renderer/src/components/settingsIndex'
import type { SessionScreenState, UserSettings } from '../../src/shared/types'

/**
 * T226 — the status summary and its switches (agent visualisation ②), without Electron.
 * Counting by state, the switches' "on unless turned off" for settings saved before they existed, and the settings
 * search finding each switch in the Sidebar tab. Fails on the code before this change: none of these exist.
 */

test.describe('T226 status summary (unit)', () => {
    test('counts each shown state; idle and unknown sessions are not counted', () => {
        const states: Record<string, SessionScreenState> = { a: 'waiting', b: 'waiting', c: 'error', d: 'done', e: 'working', f: 'idle' }
        expect(countScreenStates(['a', 'b', 'c', 'd', 'e', 'f', 'gone'], (id) => states[id] ?? 'idle'))
            .toEqual({ waiting: 2, error: 1, done: 1, working: 1 })
        expect(countScreenStates([], () => 'working')).toEqual({ waiting: 0, error: 0, done: 0, working: 0 })
    })

    test('the three switches are on unless turned off — settings saved before them have no value', () => {
        const old = {} as UserSettings
        for (const option of SESSION_STATUS_OPTIONS) expect(statusOptionOn(old, option.key)).toBe(true)
        const off = { markUnseenDone: false, statusSummary: false, summarizeCollapsedBranches: false } as UserSettings
        for (const option of SESSION_STATUS_OPTIONS) expect(statusOptionOn(off, option.key)).toBe(false)
    })

    test('the mock\'s words, in order, and the settings search finds each one in Sidebar', () => {
        expect(SESSION_STATUS_OPTIONS.map((option) => option.title)).toEqual([
            'Mark finished sessions you have not seen',
            'Status summary',
            'Summarize collapsed branches'
        ])
        const order = [{ id: 'sidebar' as const, label: 'Sidebar' }]
        const finds = (query: string, title: string): boolean =>
            (searchSettings(query, order) ?? []).some((hit) => hit.category === 'sidebar' && hit.matches.some((entry) => entry.title === title))
        for (const option of SESSION_STATUS_OPTIONS) expect(finds(option.title, option.title), option.title).toBe(true)
        expect(finds('unseen', 'Mark finished sessions you have not seen')).toBe(true)
        expect(finds('collapsed', 'Summarize collapsed branches')).toBe(true)
    })
})
