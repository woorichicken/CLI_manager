import { test, expect } from '@playwright/test'
import { SETTINGS_INDEX, searchSettings } from '../../src/renderer/src/components/settingsIndex'
import { WHATS_NEW_ITEMS } from '../../src/renderer/src/components/WhatsNew/whatsNewItems'

/**
 * T459 — fb-1212 aaf7f12a «Settings 목록에 사용법 관련 섹션» (unit). Settings › Guide reuses the What's new table:
 * the search index holds the Guide tab and one row per What's new item (so a new item is found without touching the
 * index), and «help» / «how to» / an item's own words find Guide. Fails on the code before: no `guide` entries.
 */

const ORDER = [
    { id: 'general' as const, label: 'General' },
    { id: 'phone' as const, label: 'Phone' },
    { id: 'guide' as const, label: 'Guide' },
]

test('T459 the index holds Guide and every What\'s new row under it', () => {
    const guide = SETTINGS_INDEX.filter((entry) => entry.category === 'guide').map((entry) => entry.title)
    expect(guide).toEqual(['Guide', 'Keyboard shortcuts', ...WHATS_NEW_ITEMS.map((item) => item.title)])
})

test('T459 «help», «tutorial» and an item\'s tip find Guide', () => {
    for (const query of ['help', 'how to', 'tutorial', 'guide']) {
        const found = searchSettings(query, ORDER)
        expect(found?.map((group) => group.category), query).toContain('guide')
    }
    // words only in the Phone row's tip find Guide › Phone
    const tailscale = searchSettings('read answer', ORDER)
    expect(tailscale?.find((group) => group.category === 'guide')?.matches.map((entry) => entry.title)).toEqual(['Phone'])
})
