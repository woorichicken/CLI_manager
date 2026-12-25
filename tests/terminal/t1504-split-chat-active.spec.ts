import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { THREAD_CHILD, THREAD_PARENT, threadFixture } from './fixtures/thread-session'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, waitForBufferText, type LaunchResult } from './helpers'

/**
 * T1504 — a press in a split pane's Chat, on its Reply or in its memo makes that pane the active one, so ⌘W ends the session the
 * person is in. A button that leaves the keyboard in the pane being typed in does not, nor the keyboard moving by itself (a Chat
 * coming on screen). A thread's card belongs to the pane it is drawn in, and the keyboard comes back to it. On the build before it ⌘W ended the other pane's session.
 */

const MEMO_WORDS = 'typed in the other pane'

let result: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
    home = ''
})

const pane = (page: Page, id: string): Locator => page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:not([data-thread-embedded]):visible`).first()
const activeTab = (page: Page): Promise<string | null> => page.locator('[data-session-tab][data-active="true"]').getAttribute('data-session-tab')
const row = (page: Page, id: string): Locator => page.locator(`[data-session-item="${id}"]`)

async function showAsChat(page: Page, id: string): Promise<void> {
    await page.getByTestId('view-toggle-chat').first().click()
    await expect(pane(page, id).getByTestId('chat-turn').last()).toBeVisible({ timeout: 20_000 })
}

/** Two sessions with a conversation each: a thread's parent and that thread, or (`related: false`) two that are not tied. */
async function open(related: boolean): Promise<Page> {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1504-')))
    const { workspaces, options } = threadFixture(home)
    result = await launchAppWithWorkspaces(workspaces, {
        ...options, ...(related ? {} : { config: {} }), settings: { showHomeWorkspace: false, showSessionStatus: false, previewSessionTabs: false }
    })
    const { app, page } = result
    await resizeMainWindow(app, 1500, 900)
    await chooseSidebarView(page, 'list')
    for (const id of [THREAD_PARENT, THREAD_CHILD]) await waitForBufferText(page, id, 'Claude Code (mock)', 30_000)
    return page
}

/** Both as Chat, side by side; the first pane is the active one. */
async function openSplit(): Promise<Page> {
    const page = await open(false)
    for (const id of [THREAD_PARENT, THREAD_CHILD]) {
        await row(page, id).first().click()
        await showAsChat(page, id)
    }
    for (const id of [THREAD_PARENT, THREAD_CHILD]) {
        await row(page, id).first().hover()
        await page.locator(`[data-session-select="${id}"]`).click()
    }
    await page.getByTestId('session-selection-split').click()
    await expect(pane(page, THREAD_CHILD).getByTestId('chat-turn').last()).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => activeTab(page)).toBe(THREAD_PARENT)
    return page
}

/** ⌘W ended `ended` and nothing else. */
async function closeKeyEnds(page: Page, ended: string, kept: string): Promise<void> {
    await page.keyboard.press('Meta+w')
    await expect(row(page, ended)).toHaveCount(0, { timeout: 10_000 })
    await expect(row(page, kept)).not.toHaveCount(0)
}

test('T1504 a press on an answer in the other pane: ⌘W ends that pane\'s session', async () => {
    const page = await openSplit()
    await pane(page, THREAD_CHILD).getByTestId('chat-answer').last().click()
    await expect.poll(() => activeTab(page)).toBe(THREAD_CHILD)
    await closeKeyEnds(page, THREAD_CHILD, THREAD_PARENT)
})

test('T1504 Reply in the other pane: its message box has the keyboard, and ⌘W ends that pane\'s session', async () => {
    const page = await openSplit()
    const other = pane(page, THREAD_CHILD)
    await other.getByTestId('chat-turn').last().hover()
    await other.getByTestId('chat-reply').last().click()
    await expect(other.getByTestId('chat-reply-card')).toBeVisible()
    await expect(other.locator('textarea[data-app-shortcuts="true"]')).toBeFocused()
    await expect.poll(() => activeTab(page)).toBe(THREAD_CHILD)
    await closeKeyEnds(page, THREAD_CHILD, THREAD_PARENT)
})

test('T1504 the memo and Tab reach the other pane too; the keyboard moved by the app does not', async () => {
    const page = await openSplit()
    const box = (id: string): Locator => pane(page, id).locator('textarea[data-app-shortcuts="true"]')

    await box(THREAD_CHILD).evaluate((element: HTMLElement) => element.focus())
    await expect(box(THREAD_CHILD)).toBeFocused()
    await page.waitForTimeout(500)
    expect(await activeTab(page), 'focus alone').toBe(THREAD_PARENT)

    await page.locator(`[data-session-memo-toggle="${THREAD_CHILD}"]:visible`).click()
    await expect.poll(() => activeTab(page), { message: 'the memo' }).toBe(THREAD_CHILD)
    const memo = page.locator(`[data-session-memo-panel="${THREAD_CHILD}"] textarea`)
    await memo.fill(MEMO_WORDS)
    await expect(memo).toHaveValue(MEMO_WORDS)

    await box(THREAD_PARENT).click()
    await expect.poll(() => activeTab(page), { message: 'back by a press' }).toBe(THREAD_PARENT)
    const keyboardPane = (): Promise<string | null | undefined> => page.evaluate(() => document.activeElement?.closest('[data-session-id]')?.getAttribute('data-session-id'))
    for (let i = 0; i < 80 && (await keyboardPane()) !== THREAD_CHILD; i++) await page.keyboard.press('Tab')
    expect(await keyboardPane()).toBe(THREAD_CHILD)
    await expect.poll(() => activeTab(page), { message: 'Tab' }).toBe(THREAD_CHILD)
})

test('T1504 ★ pressed in the other pane while typing here: the words and ⌘W stay with this pane', async () => {
    const page = await openSplit()
    const box = pane(page, THREAD_PARENT).locator('textarea[data-app-shortcuts="true"]')
    await box.click()
    await page.keyboard.type('one ')
    const star = pane(page, THREAD_CHILD).getByTestId('chat-turn').last().getByTestId('chat-star')
    await star.click()
    await expect(star).toHaveAttribute('aria-pressed', 'true')
    expect(await activeTab(page), 'the press alone').toBe(THREAD_PARENT)
    await page.keyboard.type('two')
    await expect(box).toHaveValue('one two')
    expect(await activeTab(page)).toBe(THREAD_PARENT)
    await closeKeyEnds(page, THREAD_PARENT, THREAD_CHILD)
})

test('T1504 a thread\'s card in the parent\'s Chat is the parent\'s pane, also with the thread in a pane of its own', async () => {
    const page = await open(true)
    await row(page, THREAD_PARENT).first().click()
    await showAsChat(page, THREAD_PARENT)
    await pane(page, THREAD_PARENT).getByTestId('chat-thread-chip').last().click()
    const card = page.getByTestId('chat-thread-panel')
    await expect(card).toBeVisible({ timeout: 10_000 })

    // a thread is not in the sidebar's list: found by search, then its parent's tab beside it
    await page.getByTestId('sidebar-search-toggle').click()
    await page.keyboard.type('thread')
    await page.locator(`[data-testid="sidebar-search-results"] [data-session-item="${THREAD_CHILD}"]`).first().click()
    await showAsChat(page, THREAD_CHILD)
    await page.locator(`[data-session-tab="${THREAD_PARENT}"]`).click({ button: 'right' })
    await page.locator('[data-tab-menu-item="side-by-side"]').click()
    await expect(page.locator('[data-pane-header]')).toHaveCount(2)
    await expect(card).toBeVisible({ timeout: 10_000 })

    await page.locator(`[data-pane-header="${THREAD_CHILD}"] [data-crumb="session"]`).click()
    await expect.poll(() => activeTab(page)).toBe(THREAD_CHILD)
    const cardBox = card.locator('textarea[data-app-shortcuts="true"]')
    await cardBox.click()
    await expect.poll(() => activeTab(page)).toBe(THREAD_PARENT)

    // back from the Map the keyboard is in the card again: the next words are the thread's, not the parent's
    await page.keyboard.type('for the thread')
    await page.keyboard.press('Meta+5')
    await expect(page.locator('[data-map-page]')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(cardBox).toBeFocused({ timeout: 5_000 })
    await expect(cardBox).toHaveValue('for the thread')
})
