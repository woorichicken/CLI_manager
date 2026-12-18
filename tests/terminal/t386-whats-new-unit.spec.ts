import { test, expect } from '@playwright/test'
import { markExistingUser, markWhatsNewSeen, unseenWhatsNew, whatsNewDue, type OnboardingState } from '../../src/shared/onboarding'
import { skillInstallPaths, skillInstallPathsFor, AGENT_CLIS } from '../../src/shared/gettingStarted'
import { DEFAULT_SHORTCUTS } from '../../src/shared/types'
import { PREVIEW_SETTINGS, PREVIEW_SETTINGS_CATEGORIES, PREVIEW_SIDEBAR_SECTIONS, PREVIEW_TAB_PAGES } from '../../src/shared/preview'
import { OnboardingStore } from '../../src/main/Onboarding'
import { isRequestableSettingsTab } from '../../src/renderer/src/utils/openSettings'
import { WHATS_NEW_IDS, WHATS_NEW_ITEMS, whatsNewItemsById } from '../../src/renderer/src/components/WhatsNew/whatsNewItems'

/**
 * T386 (onboarding-1206 r2) without Electron: the What's new table, who gets which items and when they count
 * as seen, and the Getting started card's skill check covering every folder the installer looks in.
 */

const ITEMS = ['map', 'board', 'phone', 'remote-hosts', 'keep-sessions', 'map-hide', 'plugin-feedback', 'bots']
const clear = { sessionShown: true, firstRunOpen: false, checklistShown: false }

test.describe('table', () => {
    test('Map is first; ids are unique; every place opens and every shortcut exists', () => {
        expect(WHATS_NEW_IDS).toEqual(ITEMS)
        expect(new Set(WHATS_NEW_IDS).size).toBe(WHATS_NEW_IDS.length)
        for (const item of WHATS_NEW_ITEMS) {
            if (item.place.kind === 'settings') expect(isRequestableSettingsTab(item.place.tab), item.id).toBe(true)
            else if (item.place.kind === 'sidebar') expect(item.place.section, item.id).toBe('bots')
            else expect(item.place.tabId, item.id).toMatch(/^app:/)
            if (item.shortcut) expect(DEFAULT_SHORTCUTS[item.shortcut], item.id).toBeTruthy()
            expect(item.title.length, item.id).toBeGreaterThan(0)
            expect(item.tip.length, item.id).toBeLessThan(120)
        }
    })

    test('the Preview mark follows decision 0022\'s list', () => {
        const preview = WHATS_NEW_ITEMS.filter((item) => item.preview).map((item) => item.id)
        const pageFeature = (tabId: string): string => tabId.replace(/^app:/, '')
        const expected = WHATS_NEW_ITEMS.filter((item) => item.place.kind === 'page'
            ? PREVIEW_TAB_PAGES.has(pageFeature(item.place.tabId)) || PREVIEW_SETTINGS_CATEGORIES.has(pageFeature(item.place.tabId))
            : item.place.kind === 'sidebar'
                ? PREVIEW_SIDEBAR_SECTIONS.has(item.place.section)
                : PREVIEW_SETTINGS_CATEGORIES.has(item.place.tab) || (item.id === 'keep-sessions' && PREVIEW_SETTINGS.has('keepSessionsAcrossRestarts'))).map((item) => item.id)
        expect(preview).toEqual(expected)
        expect(preview).toEqual(['map', 'board', 'remote-hosts', 'keep-sessions', 'map-hide', 'plugin-feedback', 'bots'])
    })

    test('items by id keep the order asked and skip unknown ids', () => {
        expect(whatsNewItemsById(['phone', 'gone', 'map']).map((item) => item.id)).toEqual(['phone', 'map'])
    })
})

test.describe('who sees what', () => {
    test('only someone who finished the wizard (or came before it); everything unseen, in the table\'s order', () => {
        expect(unseenWhatsNew({}, ITEMS)).toEqual([])
        expect(unseenWhatsNew({ skippedAt: 1 }, ITEMS)).toEqual([])
        expect(unseenWhatsNew({ finishedAt: 1 }, ITEMS)).toEqual(ITEMS)
        expect(unseenWhatsNew({ finishedAt: 1, whatsNewSeen: ['board', 'map'] }, ITEMS)).toEqual(ITEMS.filter((id) => id !== 'board' && id !== 'map'))
    })

    test('someone from before the wizard counts as finished; a skip or a wizard record keeps them out', () => {
        expect(markExistingUser({}, true, 5)).toEqual({ existingUserAt: 5 })
        expect(markExistingUser({}, false, 5)).toEqual({})
        expect(markExistingUser({ skippedAt: 1 }, true, 5)).toEqual({ skippedAt: 1 })
        expect(markExistingUser({ finishedAt: 1 }, true, 5)).toEqual({ finishedAt: 1 })
        expect(markExistingUser({ existingUserAt: 2 }, true, 5)).toEqual({ existingUserAt: 2 })
        expect(unseenWhatsNew({ existingUserAt: 2 }, ITEMS)).toEqual(ITEMS)
        expect(unseenWhatsNew({ existingUserAt: 2, whatsNewSeen: ITEMS }, ITEMS)).toEqual([])
        let saved: unknown = {}
        let writes = 0
        const store = new OnboardingStore({ load: () => saved, save: (state) => { saved = state; writes += 1 }, now: () => 9 })
        expect(store.noteExistingUser(true)).toEqual({ existingUserAt: 9 })
        store.noteExistingUser(true)
        expect(writes).toBe(1)
    })

    test('a row added later reaches only someone who has seen the rest', () => {
        const seenAll: OnboardingState = { finishedAt: 1, whatsNewSeen: ITEMS }
        expect(unseenWhatsNew(seenAll, ITEMS)).toEqual([])
        expect(unseenWhatsNew(seenAll, [...ITEMS, 'plugins'])).toEqual(['plugins'])
        expect(unseenWhatsNew({ skippedAt: 1 }, [...ITEMS, 'plugins'])).toEqual([])
    })

    test('due waits for a session on screen and nothing else of the first run', () => {
        const owed: OnboardingState = { finishedAt: 1 }
        expect(whatsNewDue(owed, ITEMS, clear)).toBe(true)
        expect(whatsNewDue({ finishedAt: 1, whatsNewSeen: ITEMS }, ITEMS, clear)).toBe(false)
        expect(whatsNewDue({}, ITEMS, clear)).toBe(false)
        expect(whatsNewDue(owed, ITEMS, { ...clear, sessionShown: false })).toBe(false)
        expect(whatsNewDue(owed, ITEMS, { ...clear, firstRunOpen: true })).toBe(false)
        expect(whatsNewDue(owed, ITEMS, { ...clear, checklistShown: true })).toBe(false)
    })

    test('seen ids join once, newest kept past the limit', () => {
        expect(markWhatsNewSeen({}, ['map', 'board'])).toEqual({ whatsNewSeen: ['map', 'board'] })
        expect(markWhatsNewSeen({ whatsNewSeen: ['map'] }, ['map', '', 'phone'])).toEqual({ whatsNewSeen: ['map', 'phone'] })
        const many = Array.from({ length: 250 }, (_, i) => `x${i}`)
        const kept = markWhatsNewSeen({}, many).whatsNewSeen!
        expect(kept).toHaveLength(200)
        expect(kept[kept.length - 1]).toBe('x249')
    })

    test('the store writes the batch once and nothing when it adds nothing', () => {
        let saved: unknown = { finishedAt: 3, mainAgent: 'codex' }
        let writes = 0
        const store = new OnboardingStore({ load: () => saved, save: (state) => { saved = state; writes += 1 } })
        expect(store.whatsNewSeen(ITEMS)).toEqual({ finishedAt: 3, mainAgent: 'codex', whatsNewSeen: ITEMS })
        expect(store.whatsNewSeen(['map'])).toEqual({ finishedAt: 3, mainAgent: 'codex', whatsNewSeen: ITEMS })
        expect(writes).toBe(1)
        expect(store.whatsNewSeen(['plugins']).whatsNewSeen).toEqual([...ITEMS, 'plugins'])
        expect(writes).toBe(2)
    })
})

test.describe('Getting started skill check', () => {
    test('the card looks in every folder the installer checks for any agent', () => {
        const card = new Set(skillInstallPaths('/h'))
        for (const agent of AGENT_CLIS) {
            for (const path of skillInstallPathsFor(agent, '/h')) expect(card.has(path), `${agent} ${path}`).toBe(true)
        }
        expect(card.has('/h/.config/opencode/skills/climanager-session/SKILL.md')).toBe(true)
    })
})
