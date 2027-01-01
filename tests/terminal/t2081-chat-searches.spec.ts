import { test, expect, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { holdInHelpers } from './fixtures/held-in-app'
import { THREAD_CHILD, THREAD_PARENT, threadFixture } from './fixtures/thread-session'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, waitForBufferText, type LaunchResult } from './helpers'

/**
 * T2081 — two Chats side by side each look for a file (`@`) in a folder that takes long to list: both get their own. What
 * a Chat does not wait for any more ends.
 */

let ctx: LaunchResult | null = null
let home = ''
let door = ''

const openDoor = (): number => fs.openSync(door, fs.constants.O_RDWR | fs.constants.O_NONBLOCK)
test.afterEach(async () => {
    if (door && fs.existsSync(door)) {
        const end = openDoor()
        fs.unlinkSync(door)
        fs.closeSync(end)
    }
    if (ctx) await closeApp(ctx)
    ctx = null
    if (home) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    home = door = ''
})

const pane = (page: Page, id: string): Locator => page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:not([data-thread-embedded]):visible`).first()
const box = (page: Page, id: string): Locator => pane(page, id).locator('textarea[data-app-shortcuts="true"]')

/** pid → parent, of every folder helper there is. */
const helpers = (): Map<number, number> => new Map(execFileSync('ps', ['-Ao', 'pid=,ppid=,command='], { encoding: 'utf-8' }).split('\n')
    .filter((line) => line.includes('folderHelper.js')).map((line) => line.trim().split(/\s+/).slice(0, 2).map(Number) as [number, number]))

async function openTwoChats(): Promise<{ page: Page; helpersOfApp: () => number[] }> {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2081-')))
    const { workspaces, options } = threadFixture(home)
    ctx = await launchAppWithWorkspaces(workspaces, { ...options, config: {}, settings: { showHomeWorkspace: false, showSessionStatus: false, previewSessionTabs: false } })
    const { app, page } = ctx
    await resizeMainWindow(app, 1500, 900)
    await chooseSidebarView(page, 'list')
    for (const id of [THREAD_PARENT, THREAD_CHILD]) {
        await waitForBufferText(page, id, 'Claude Code (mock)', 30_000)
        await page.locator(`[data-session-item="${id}"]`).first().click()
        await page.getByTestId('view-toggle-chat').first().click()
        await expect(pane(page, id).getByTestId('chat-turn').last()).toBeVisible({ timeout: 20_000 })
    }
    for (const id of [THREAD_PARENT, THREAD_CHILD]) {
        await page.locator(`[data-session-item="${id}"]`).first().hover()
        await page.locator(`[data-session-select="${id}"]`).click()
    }
    await page.getByTestId('session-selection-split').click()
    await expect(box(page, THREAD_CHILD)).toBeVisible({ timeout: 20_000 })

    const folder = (workspaces[0] as { path: string }).path
    fs.mkdirSync(path.join(folder, 'far.held'))
    door = path.join(folder, 'far.held/door')
    execFileSync('mkfifo', [door])
    for (const name of ['alpha-find.txt', 'bravo-find.txt']) fs.writeFileSync(path.join(folder, 'far.held', name), '')
    await holdInHelpers(app)
    const pid = await app.evaluate(() => process.pid)
    const helpersOfApp = (): number[] => [...helpers()].filter(([, parent]) => parent === pid).map(([helper]) => helper)
    // helpers from before hold nothing
    for (const helper of helpersOfApp()) process.kill(helper, 'SIGKILL')
    return { page, helpersOfApp }
}

async function lookFor(page: Page, id: string, words: string): Promise<void> {
    await box(page, id).click()
    await page.keyboard.type(`@${words}`)
    await page.waitForTimeout(700)
}

test('T2081 a file looked for in one Chat is found also when the other Chat looks for one meanwhile, and a search left behind ends', async () => {
    test.setTimeout(120_000)
    const { page, helpersOfApp } = await openTwoChats()
    await lookFor(page, THREAD_PARENT, 'alpha-find')
    await lookFor(page, THREAD_CHILD, 'bravo-find')
    const end = openDoor()
    try {
        const found = (id: string, name: string): Locator => pane(page, id).getByTestId('chat-complete-row').filter({ hasText: name })
        await expect(found(THREAD_CHILD, 'bravo-find.txt')).toBeVisible({ timeout: 10_000 })
        await expect(found(THREAD_PARENT, 'alpha-find.txt')).toBeVisible({ timeout: 10_000 })
    } finally {
        fs.closeSync(end)
    }

    for (const id of [THREAD_PARENT, THREAD_CHILD]) await box(page, id).fill('')
    await expect.poll(() => helpersOfApp().length, { timeout: 10_000 }).toBeLessThanOrEqual(1)
    await lookFor(page, THREAD_CHILD, 'charlie')
    await lookFor(page, THREAD_PARENT, 'x')
    expect(helpersOfApp().length, 'one for each Chat').toBe(2)
    for (const id of [THREAD_PARENT, THREAD_CHILD]) await box(page, id).fill('')
    await expect.poll(() => helpersOfApp().length, { message: 'nobody waits for either', timeout: 5000 }).toBe(0)
})
