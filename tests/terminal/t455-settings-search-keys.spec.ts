import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T455 — fb-1212 623983b4 «Settings 검색칸에서 단축키를 누르면 어떤 단축키인지 나오면 좋겠다».
 * With the caret in the Settings search box, a ⌘ key shows what it is bound to, as the «Shortcuts» group:
 *  - ⌘J → Toggle Memo (the default); ⌥⌘C → Copy Memo Page; a key the person rebound (⌘⇧U) shows its new action;
 *  - a key nothing uses says so; a row opens Keyboard at that shortcut;
 *  - typing a letter goes back to the word search; Esc clears the key first and only then leaves;
 *  - ⌘A selects the box's text (no key result, on a Korean layout too), ⌘← ⌘→ ⌘⌫ keep the text, ⌘F still focuses the box;
 *  - the key is shown only: ⌘J does not open the memo behind Settings (as before).
 *
 * FB1212_SHOTS=<dir> (+ FB1212_LABEL) saves the list before the checks. Fails on the code before this change: a ⌘ key
 * in the box shows nothing.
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
    await modal.screenshot({ path: path.join(SHOTS, `623983b4-${name}-${LABEL}.png`) })
}

const shownActions = (modal: Locator): Promise<string[]> =>
    modal.getByTestId('settings-search-shortcut').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-action') ?? ''))

async function openSettings(page: Page): Promise<{ modal: Locator; search: Locator }> {
    await page.locator('button[title^="Settings"]').first().click()
    const modal = page.locator('.w-\\[800px\\]')
    await expect(modal).toBeVisible()
    const search = modal.getByTestId('settings-search')
    await search.click()
    await expect(search).toBeFocused()
    return { modal, search }
}

test('T455 623983b4: a ⌘ key in the Settings search shows the shortcut bound to it', async () => {
    test.setTimeout(150_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t455-'))
    const remapped = { key: 'U', modifiers: ['mod', 'shift'] as ('mod' | 'shift')[], code: 'u' }
    result = await launchAppWithWorkspaces([{ id: 'ws-a', name: 'T455WS', path: dir, sessions: [{ id: 's-a', name: 'T455SESS' }] }], {
        settings: { keyboard: { scrollShortcuts: true, showScrollButtons: true, shortcuts: { memoCopyPage: remapped } } }
    })
    const { page } = result
    await page.setViewportSize({ width: 1500, height: 950 })
    await expect(page.getByText('T455WS', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
    await page.getByText('T455SESS', { exact: true }).first().click()
    const { modal, search } = await openSettings(page)

    // ⌘J: Toggle Memo, its keys beside it; the memo does not open behind Settings
    await page.keyboard.press('Meta+j')
    await shot(modal, 'cmd-j')
    await expect.poll(() => shownActions(modal), { timeout: 5000 }).toEqual(['toggleMemo'])
    await expect(modal.getByTestId('settings-search-pressed')).toContainText('⌘J')
    await expect(modal.getByTestId('settings-search-shortcut').first().locator('[data-shortcut-keys]')).toHaveText('⌘J')
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('')
    await expect(page.locator('textarea[placeholder="Quick notes..."]')).toHaveCount(0)

    // the person's own key: ⌘⇧U is Copy Memo Page here, and ⌥⌘C (its default) is no longer
    await page.keyboard.press('Meta+Shift+u')
    await expect.poll(() => shownActions(modal)).toEqual(['memoCopyPage'])
    await expect(modal.getByTestId('settings-search-shortcut').first().locator('[data-shortcut-keys]')).toHaveText('⌘⇧U')
    await page.keyboard.press('Meta+Alt+c')
    await expect.poll(() => shownActions(modal)).toEqual([])
    await expect(modal.getByTestId('settings-search-pressed-none')).toBeVisible()
    await expect(modal.getByTestId('settings-search-empty')).toHaveCount(0)

    // a key nothing uses
    await page.keyboard.press('Meta+Shift+9')
    await expect(modal.getByTestId('settings-search-pressed-none')).toHaveText('No shortcut uses this key')

    // typing goes back to the word search
    await page.keyboard.press('Meta+j')
    await expect.poll(() => shownActions(modal)).toEqual(['toggleMemo'])
    await page.keyboard.type('tree')
    await expect(search).toHaveValue('tree')
    await expect(modal.getByTestId('settings-search-pressed')).toHaveCount(0)
    await expect(modal.getByTestId('settings-category-sidebar')).toBeVisible()

    // Esc: the key result first, then Settings
    await search.fill('')
    await page.keyboard.press('Meta+j')
    await expect(modal.getByTestId('settings-search-pressed')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(modal.getByTestId('settings-search-pressed')).toHaveCount(0)
    await expect(modal).toBeVisible()
    await expect(modal.locator('[data-settings-group]').first()).toBeVisible()

    // ⌘A selects the text and shows no key; ⌘F still the search's
    await page.keyboard.type('memo')
    await page.keyboard.press('Meta+a')
    await expect(modal.getByTestId('settings-search-pressed')).toHaveCount(0)
    expect(await search.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 4])
    await page.keyboard.press('Meta+f')
    await expect(search).toBeFocused()
    await expect(modal.getByTestId('settings-search-pressed')).toHaveCount(0)

    // ⌘← ⌘→ ⌘⌫ move or delete in the text; they never wipe it for a key result (review of #349)
    await search.fill('memo')
    for (const key of ['Meta+ArrowLeft', 'Meta+ArrowRight', 'Meta+ArrowUp', 'Meta+ArrowDown', 'Meta+Home', 'Meta+End']) {
        await page.keyboard.press(key)
        await expect(search, key).toHaveValue('memo')
        await expect(modal.getByTestId('settings-search-pressed'), key).toHaveCount(0)
    }
    await page.keyboard.press('Meta+Backspace')
    await expect(modal.getByTestId('settings-search-pressed')).toHaveCount(0)
    // a Korean layout reports ⌘A as «ㅁ» (code KeyA): still the box's select-all, not a key result
    await search.fill('memo')
    await search.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ㅁ', code: 'KeyA', metaKey: true, bubbles: true, cancelable: true })))
    await expect(search).toHaveValue('memo')
    await expect(modal.getByTestId('settings-search-pressed')).toHaveCount(0)
    // …and ⌘J on it («ㅓ», code KeyJ) is still Toggle Memo
    await search.fill('')
    await search.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ㅓ', code: 'KeyJ', metaKey: true, bubbles: true, cancelable: true })))
    await expect.poll(() => shownActions(modal)).toEqual(['toggleMemo'])

    // a row opens Keyboard at that shortcut
    await search.fill('')
    await page.keyboard.press('Meta+b')
    await expect.poll(() => shownActions(modal)).toEqual(['toggleSidebar'])
    await shot(modal, 'cmd-b')
    await modal.getByTestId('settings-search-shortcut').first().click()
    await expect(modal.locator('[data-settings-found]')).toContainText('Toggle Sidebar')
    expect(result.pageErrors).toEqual([])
})
