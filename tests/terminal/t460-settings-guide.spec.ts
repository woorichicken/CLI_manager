import { test, expect, type Locator } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { WHATS_NEW_ITEMS } from '../../src/renderer/src/components/WhatsNew/whatsNewItems'

/**
 * T460 — fb-1212 aaf7f12a «여기(Settings 목록) 사용법 관련 섹션이 있으면 좋겠다».
 * Settings › Help › Guide lists every What's new row (title, its one line, where it lives, its keys as the person
 * has them, Show me) and a way to the Keyboard tab:
 *  - a Settings row's Show me switches the tab inside Settings (Phone);
 *  - a page row's Show me closes Settings and brings that tab (Map) to the front;
 *  - with an unsaved edit in Settings, a page row opens the tab behind and says so (Settings stays, the edit too);
 *  - «Open Keyboard» opens Keyboard; the search «help» finds Guide.
 *
 * FB1212_SHOTS=<dir> (+ FB1212_LABEL) saves the tab before the checks. Fails on the code before this change: no Guide tab.
 */

const SHOTS = process.env.FB1212_SHOTS ?? ''
const LABEL = process.env.FB1212_LABEL ?? 'after'

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(modal: Locator, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await modal.screenshot({ path: path.join(SHOTS, `aaf7f12a-${name}-${LABEL}.png`) })
}

test('T460 aaf7f12a: Settings › Guide lists the features, Show me goes there, Open Keyboard opens Keyboard', async () => {
    test.setTimeout(150_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t460-'))
    const remapped = { key: 'Y', modifiers: ['mod', 'shift'] as ('mod' | 'shift')[], code: 'y' }
    result = await launchAppWithWorkspaces([{ id: 'ws-a', name: 'T460WS', path: dir, sessions: [{ id: 's-a', name: 'T460SESS' }] }], {
        settings: { keyboard: { scrollShortcuts: true, showScrollButtons: true, shortcuts: { openMap: remapped } } }
    })
    const { page } = result
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.getByText('T460WS', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
    await page.getByText('T460SESS', { exact: true }).first().click()
    const openSettings = async (): Promise<Locator> => {
        await page.locator('button[title^="Settings"]').first().click()
        const modal = page.locator('[data-settings-dialog]')
        await expect(modal).toBeVisible()
        return modal
    }

    let modal = await openSettings()
    await shot(modal, 'list')
    await expect(modal.locator('[data-settings-group="Help"]')).toBeVisible()
    await modal.getByTestId('settings-category-guide').click()
    const guide = modal.locator('[data-guide-settings]')
    await expect(guide).toBeVisible()
    await shot(modal, 'guide')
    // the What's new table, in its order, with its own lines
    expect(await guide.locator('[data-guide-item]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-guide-item')))).toEqual(WHATS_NEW_ITEMS.map((item) => item.id))
    for (const item of WHATS_NEW_ITEMS) {
        const row = guide.locator(`[data-guide-item="${item.id}"]`)
        await expect(row.locator('[data-guide-title]')).toHaveText(item.title)
        await expect(row).toContainText(item.tip)
        await expect(row.locator('[data-guide-path]')).toContainText(item.path)
    }
    // the person's own key for Map, not the default ⌘5
    await expect(guide.locator('[data-guide-item="map"] kbd')).toHaveText('⌘⇧Y')
    await expect(guide.locator('[data-guide-item="board"] kbd')).toHaveText('⌘4')

    // a Settings row: the tab changes, Settings stays
    await modal.locator('[data-guide-show="phone"]').click()
    await expect(modal.getByTestId('settings-category-phone')).toHaveClass(/bg-blue-600/)

    // Open Keyboard
    await modal.getByTestId('settings-category-guide').click()
    await modal.locator('[data-guide-keyboard]').click()
    await expect(modal.getByTestId('settings-category-keyboard')).toHaveClass(/bg-blue-600/)

    // a page row: Settings closes, Map in front — after the git check that opens with Settings has filled in its
    // account (not an edit of the person's)
    await page.waitForTimeout(1500)
    await modal.getByTestId('settings-category-guide').click()
    await modal.locator('[data-guide-show="map"]').click()
    await expect(modal).toHaveCount(0)
    await expect(page.locator('[data-map-page]')).toBeVisible()

    // with an unsaved edit, the tab opens behind and Settings says so
    modal = await openSettings()
    await modal.getByTestId('settings-category-sidebar').click()
    await modal.locator('div.flex.items-center.justify-between').filter({ hasText: 'Show Session Count' }).locator('button').first().click()
    await modal.getByTestId('settings-category-guide').click()
    await modal.locator('[data-guide-show="board"]').click()
    await expect(modal).toBeVisible()
    await expect(modal.locator('[data-guide-note]')).toHaveText('Opened in a tab. Save or Cancel your other changes to see it.')
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.locator('[data-page-tab="app:board"]')).toBeVisible()

    // the search finds it
    modal = await openSettings()
    await modal.getByTestId('settings-search').fill('help')
    await expect(modal.getByTestId('settings-category-guide')).toBeVisible()
    expect(result.pageErrors).toEqual([])
})
