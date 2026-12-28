import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { SETTINGS_INDEX, searchSettings, searchShortcuts } from '../../src/renderer/src/components/settingsIndex'
import { SHORTCUT_LABELS } from '../../src/shared/types'

/**
 * T208 — a search over the Settings list, like Apple's System Settings (74c893e6).
 *
 * Unit: searchSettings — every word, any case, at the start of a word («tree» is Show Session Tree, not
 * Worktrees); the tabs in the list's order. App: «dictation» leaves only Chat with its setting under it, Enter
 * opens Chat scrolled to «Keep dictation log» and lights it; «tree» → Sidebar; a word nothing has → «No
 * settings match»; Esc empties the box and the full list is back; ⌘F focuses the box. And the index stays true:
 * every title in SETTINGS_INDEX is on screen in its tab (a renamed setting fails here, not in the search).
 *
 * T208_SHOTS=<dir> + T208_LABEL save the search in use.
 */

const LABEL = process.env.T208_LABEL ?? 'after'
const ORDER = [
    { id: 'general', label: 'General' },
    { id: 'keyboard', label: 'Keyboard' },
    { id: 'sidebar', label: 'Sidebar' },
    { id: 'terminal', label: 'Terminal' },
    { id: 'chat', label: 'Chat' },
    { id: 'templates', label: 'Templates' },
    { id: 'agents', label: 'Agents' },
    { id: 'bots', label: 'Bots' },
    { id: 'hooks', label: 'Hooks' },
    { id: 'phone', label: 'Phone' },
    { id: 'git', label: 'Git (Local)' },
    { id: 'github', label: 'GitHub' },
    { id: 'port-monitoring', label: 'Port Monitoring' },
    { id: 'loop', label: 'Loop' },
    { id: 'editor', label: 'Editor' }
] as const

test.describe('T208 unit', () => {
    test('searchSettings: all words, any case, word starts; tabs in order', () => {
        const order = ORDER.map((item) => ({ ...item }))
        const tabs = (query: string): string[] | null => searchSettings(query, order)?.map((group) => group.category) ?? null
        expect(tabs('')).toBeNull()
        expect(tabs('   ')).toBeNull()
        expect(tabs('dictation')).toEqual(['chat'])
        expect(searchSettings('DICTATION', order)![0].matches.map((entry) => entry.title)).toEqual(['Keep dictation log', 'Also keep audio', 'Dictation language'])
        expect(tabs('webhook')).toEqual(['bots'])
        expect(tabs('tree')).toEqual(['sidebar'])
        // agent viz ②: the collapsed-branch summary is a Tree setting too
        expect(searchSettings('tree', order)![0].matches.map((entry) => entry.title)).toEqual(['Show Session Tree', 'Summarize collapsed branches'])
        expect(tabs('worktree')).toEqual(['sidebar', 'git'])
        expect(tabs('session tree')).toEqual(['sidebar'])
        expect(tabs('tree dictation')).toEqual([])
        expect(tabs('zzzz')).toEqual([])
        // a tab's own name finds its settings
        expect(tabs('loop')).toContain('loop')
    })

    test('fb-1201 16b8be39 r2: shortcuts are their own group — found by name, description and group, never as Keyboard settings', () => {
        const order = ORDER.map((item) => ({ ...item }))
        const shortcuts = (query: string): string[] => searchShortcuts(query)?.map((entry) => entry.title) ?? []
        // one row per shortcut, each under its own title and carrying its action (for the keys it shows)
        for (const [action, info] of Object.entries(SHORTCUT_LABELS)) {
            const found = searchShortcuts(info.label) ?? []
            expect(found.map((entry) => entry.title), info.label).toContain(info.label)
            expect(found.find((entry) => entry.title === info.label)?.action, info.label).toBe(action)
        }
        expect(searchShortcuts('')).toBeNull()
        expect(shortcuts('scroll down')).toEqual(['Scroll Down a Page'])
        // the description: «Clear Terminal» says «scrollback»
        expect(shortcuts('scrollback')).toEqual(['Clear Terminal'])
        // the group: «Memo» holds six
        expect(shortcuts('memo').length).toBeGreaterThanOrEqual(6)
        // the tab shortcuts have a group of their own, with the tab row's ⌘⇧. ⌘⇧, moved into it
        expect(shortcuts('tabs')).toEqual(expect.arrayContaining(['Next Tab', 'Previous Tab', 'Keep Tab Open / Unpin', 'Close Tab', 'Close Other Tabs', 'Close Tabs to the Right', 'Close All Tabs']))
        // a shortcut is not a Keyboard setting any more: «finder» leaves no settings tab at all, «memo» only its paper
        expect(searchSettings('memo', order)!.flatMap((group) => group.matches.map((entry) => entry.title))).toEqual(['Memo paper'])
        expect(searchSettings('finder', order)).toEqual([])
        expect(searchSettings('shortcuts', order)!.map((group) => group.category)).toEqual(['keyboard'])
        expect(searchSettings('shortcuts', order)![0].matches.map((entry) => entry.title)).toEqual(['Keyboard Shortcuts'])
    })
})

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (!result) return
    const done = result
    result = null
    await closeApp(done)
})

async function shot(page: Page, modal: Locator, name: string): Promise<void> {
    const dir = process.env.T208_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await modal.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

test('T208 app: dictation → Chat, scrolled and lit; tree → Sidebar; no match; Esc; ⌘F; every indexed title is drawn', async () => {
    test.setTimeout(180_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t208-'))
    // one shortcut remapped: the Shortcuts group shows the person's key, not the default (fb-1201 16b8be39 r2)
    const remapped = { key: 'U', modifiers: ['mod', 'shift'] as ('mod' | 'shift')[], code: 'u' }
    result = await launchAppWithWorkspaces([{ id: 'ws-a', name: 'T208WS', path: dir, sessions: [{ id: 's-a', name: 'T208SESS' }] }], {
        settings: { keyboard: { scrollShortcuts: true, showScrollButtons: true, shortcuts: { memoCopyPage: remapped } } }
    })
    const { page } = result
    await page.setViewportSize({ width: 1500, height: 950 })
    await expect(page.getByText('T208WS', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
    await page.locator('button[title^="Settings"]').first().click()
    const modal = page.locator('.w-\\[800px\\]')
    await expect(modal).toBeVisible()
    const search = modal.getByTestId('settings-search')
    const content = modal.locator('.flex-1.overflow-y-auto.p-6')
    const listed = (): Promise<string[]> =>
        modal.locator('[data-testid^="settings-category-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.replace('settings-category-', '')))

    // ⌘F focuses the box
    await content.click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('Meta+f')
    await expect(search).toBeFocused()
    // with a Korean input source the same key says 'ㄹ' — the physical key (code KeyF) still focuses the box
    await content.click({ position: { x: 5, y: 5 } })
    await expect(search).not.toBeFocused()
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ㄹ', code: 'KeyF', metaKey: true, bubbles: true, cancelable: true })))
    await expect(search).toBeFocused()

    // «dictation»: Chat alone, its setting under it; Enter opens it there and lights it
    await page.keyboard.type('dictation')
    await expect.poll(listed).toEqual(['chat'])
    await expect(modal.getByTestId('settings-search-match').first()).toHaveText('Keep dictation log')
    await shot(page, modal, 'search')
    await page.keyboard.press('Enter')
    await expect(modal.getByTestId('settings-category-chat')).toHaveClass(/bg-blue-600/)
    const lit = content.locator('[data-settings-found="true"]')
    await expect(lit).toHaveCount(1, { timeout: 5_000 })
    // measured at once: the light goes after a moment
    const found = await lit.evaluate((el) => ({ text: el.textContent ?? '', top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom }))
    const box = (await content.boundingBox())!
    expect(found.text).toContain('Keep dictation log')
    // it is in view inside the scrolled content
    expect(found.top).toBeGreaterThanOrEqual(box.y)
    expect(found.bottom).toBeLessThanOrEqual(box.y + box.height)
    expect(await content.evaluate((el) => el.scrollTop), 'it scrolled to it').toBeGreaterThan(0)
    await shot(page, modal, 'found')

    // «tree» → Sidebar; a click on the match opens it there
    await search.fill('tree')
    await expect.poll(listed).toEqual(['sidebar'])
    await modal.getByTestId('settings-search-match').first().click()
    await expect.poll(() => content.locator('[data-settings-found="true"]').evaluateAll((els) => els.map((el) => el.textContent ?? '').join('|'))).toContain('Show Session Tree')

    // nothing matches
    await search.fill('zzqx')
    await expect(modal.getByTestId('settings-search-empty')).toHaveText('No settings match')
    expect(await listed()).toEqual([])

    // Esc empties the box: the full grouped list again; Settings stays open
    await search.press('Escape')
    await expect(search).toHaveValue('')
    await expect(modal.locator('[data-settings-group]')).toHaveCount(5)
    expect(await listed()).toEqual(['general', 'keyboard', 'sidebar', 'terminal', 'chat', 'templates', 'agents', 'bots', 'hooks', 'phone', 'remote-hosts', 'git', 'github', 'port-monitoring', 'loop', 'plugins', 'editor', 'guide'])
    await expect(modal).toBeVisible()

    // shortcuts are a group of their own after the settings tabs (fb-1201 16b8be39 r2): «finder» leaves no tab, one shortcut with its keys
    await search.fill('finder')
    const shortcutsGroup = modal.getByTestId('settings-search-shortcuts')
    await expect(shortcutsGroup).toBeVisible()
    expect(await listed()).toEqual([])
    await expect(modal.getByTestId('settings-search-empty')).toHaveCount(0)
    await expect(shortcutsGroup.getByTestId('settings-search-shortcuts-title')).toHaveText('Shortcuts')
    const shortcutRows = shortcutsGroup.locator('[data-testid="settings-search-shortcut"]')
    const shortcutRow = (title: string): Locator => shortcutRows.filter({ has: page.locator('[data-shortcut-title]', { hasText: new RegExp(`^${title}$`) }) })
    const keysOf = (title: string): Locator => shortcutRow(title).locator('[data-shortcut-keys]')
    await expect(shortcutRows.first().locator('[data-shortcut-title]')).toHaveText('Reveal in Finder')
    await expect(keysOf('Reveal in Finder')).toHaveText('⌘⇧O')
    // Enter (no settings tab matched): Keyboard, opened at the shortcut's row (its tab button is not in the results)
    await page.keyboard.press('Enter')
    await expect(content.locator('[data-settings-found="true"]')).toContainText('Reveal in Finder', { timeout: 5_000 })
    await shot(page, modal, 'shortcut-found')

    // many shortcuts match «memo»: «+N more» lists them all; each shows the key it has now — the remapped one too
    await search.fill('memo')
    expect(await listed()).toEqual(['general'])
    const more = modal.locator('[data-testid="settings-search-more"][data-category="shortcuts"]')
    await expect(more).toBeVisible()
    await shot(page, modal, 'shortcut-more')
    await more.click()
    await expect(more).toHaveCount(0)
    expect(await shortcutRows.count()).toBeGreaterThanOrEqual(6)
    await expect(keysOf('Toggle Memo')).toHaveText('⌘J')
    await expect(keysOf('Copy Memo Page')).toHaveText('⌘⇧U')
    await shortcutRow('Copy Memo Page').click()
    await expect(content.locator('[data-settings-found="true"]').filter({ hasText: 'Copy Memo Page' })).toHaveCount(1, { timeout: 5_000 })

    // settings and shortcuts in one search: the settings tab first (Sidebar — the Guide's Bots row no longer says «tab»
    // since the Bots tab became a sidebar section, 2026-12-18), then Shortcuts; Enter takes the first setting
    await search.fill('tab')
    await expect(shortcutsGroup).toBeVisible()
    expect(await listed()).toEqual(['sidebar'])
    expect(await modal.getByTestId('settings-search-results').evaluate((el) =>
        Array.from(el.children).map((child) => child.querySelector('[data-testid^="settings-category-"]') ? 'tab' : child.getAttribute('data-testid')))).toEqual(['tab', 'settings-search-shortcuts'])
    await page.keyboard.press('Enter')
    await expect(modal.getByTestId('settings-category-sidebar')).toHaveClass(/bg-blue-600/)

    // unbound: «Not set»; a key just recorded in Keyboard (not saved yet) is the one the search shows
    await search.fill('close other')
    await expect(keysOf('Close Other Tabs')).toHaveText('Not set')
    await shortcutRow('Close Other Tabs').click()
    await expect(content.locator('[data-settings-found="true"]')).toContainText('Close Other Tabs', { timeout: 5_000 })
    await content.locator('.py-2', { has: page.getByText('Close Other Tabs', { exact: true }) }).locator('button').click()
    await page.keyboard.press('Meta+Shift+KeyY')
    await expect(content.locator('.py-2', { has: page.getByText('Close Other Tabs', { exact: true }) }).locator('button')).toHaveText('⌘⇧Y')
    await search.fill('close other')
    await expect(keysOf('Close Other Tabs')).toHaveText('⌘⇧Y')
    await search.fill('')

    // the index stays true: every title is drawn in its tab
    const expectFits = async (label: string) => {
        const { scrollWidth, clientWidth } = await content.evaluate(el => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }))
        expect.soft(scrollWidth, label).toBeLessThanOrEqual(clientWidth)
    }
    const missing: string[] = []
    for (const category of new Set(SETTINGS_INDEX.map((entry) => entry.category))) {
        await modal.getByTestId(`settings-category-${category}`).click()
        await page.waitForTimeout(300)
        await expectFits(category)
        if (category === 'agents') {
            await content.getByTestId('local-claude-account-mode').selectOption('fixed')
            const name = content.getByTestId('local-claude-account-name')
            await expect(name).toBeVisible()
            await expectFits('agents, One account')
        }
        for (const entry of SETTINGS_INDEX.filter((item) => item.category === category)) {
            const drawn = await content.evaluate(
                (el, title) => Array.from(el.querySelectorAll('h3, h4, p, label, span')).some((node) => node.textContent?.trim() === title),
                entry.title
            )
            if (!drawn) missing.push(`${category}: ${entry.title}`)
        }
    }
    expect(missing).toEqual([])
})
