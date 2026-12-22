import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, waitForBufferText, type LaunchResult } from './helpers'
import { COPIED_PAIRS, COPIED_TURNS, LONG_THREAD_SAID, THREAD_CHILD, THREAD_PARENT, THREAD_SAID, threadFixture } from './fixtures/thread-session'

/**
 * T842 — 72bfaead: a reply thread opened as a session shows only what was said since it split off, under a line
 * naming its parent. «Show what came before» brings the copied turns back above what is being read, and hides them
 * again. A new message goes below the thread's own. The parent's chat is whole, as before. The line being read, what
 * was unfolded in an answer and the unfolded copy itself all stay as they were; a turn with no time is shown.
 *
 * T842_SHOTS=<dir> + T842_LABEL save captures; T842_BEFORE=1 only takes them (the old build).
 */

const LABEL = process.env.T842_LABEL ?? 'run'
const BEFORE = process.env.T842_BEFORE === '1'

let result: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const out = process.env.T842_SHOTS
    if (!out) return
    fs.mkdirSync(out, { recursive: true })
    await page.mouse.move(700, 300)
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(out, `${name}-${LABEL}.png`) })
}

const chat = (page: Page, id: string): Locator => page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:not([data-thread-embedded]):visible`)
const turns = (view: Locator): Locator => view.getByTestId('chat-turn')

async function openChat(page: Page, name: string, id: string): Promise<Locator> {
    await page.getByTestId('sidebar-search-toggle').click()
    await page.getByPlaceholder('Search projects and sessions').fill(name)
    await page.locator(`[data-testid="sidebar-search-results"] [data-session-item="${id}"]`).first().click()
    await page.getByTestId('sidebar-search-toggle').click()
    await page.getByTestId('view-toggle-chat').click()
    const view = chat(page, id)
    await expect(turns(view).last()).toBeVisible({ timeout: 20_000 })
    return view
}

test('T842 72bfaead: a thread opened as a session starts where it split off', async () => {
    test.setTimeout(150_000)
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t842-'))
    const { workspaces, options } = threadFixture(home)
    result = await launchAppWithWorkspaces(workspaces, options)
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    for (const id of [THREAD_PARENT, THREAD_CHILD]) await waitForBufferText(page, id, 'Claude Code (mock)', 30_000)

    const thread = await openChat(page, '공모전 팀장 · thread', THREAD_CHILD)
    if (BEFORE) {
        await thread.getByTestId('chat-scroll').evaluate((el) => { el.scrollTop = 0 })
        await shot(page, '1-thread-session')
        return
    }
    const own = THREAD_SAID.length * 2
    const origin = thread.getByTestId('chat-thread-origin')
    await expect(turns(thread)).toHaveCount(own)
    await expect(origin).toContainText('Thread from 공모전 팀장')
    await expect(thread.getByText(`팀장 답 ${COPIED_PAIRS}:`)).toHaveCount(0)
    await expect(thread.getByTestId('chat-older-note')).toHaveCount(0)
    await shot(page, '1-thread-session')

    const firstOwn = turns(thread).filter({ hasText: THREAD_SAID[0][0] })
    const toggle = thread.getByTestId('chat-thread-origin-toggle')
    await resizeMainWindow(app, 1280, 420)
    await thread.getByTestId('chat-scroll').evaluate((el) => { el.scrollTop = 0 })
    await page.waitForTimeout(300)
    const yBefore = (await firstOwn.boundingBox())!.y
    await toggle.click()
    await expect(turns(thread)).toHaveCount(COPIED_TURNS + own)
    expect(Math.abs((await firstOwn.boundingBox())!.y - yBefore), 'the line being read stays put').toBeLessThanOrEqual(2)
    const movedBy = async (from: number): Promise<number> => Math.abs((await firstOwn.boundingBox())!.y - from)
    const yShown = (await firstOwn.boundingBox())!.y
    await expect(toggle).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(turns(thread)).toHaveCount(own)
    await expect(toggle).toHaveText('Show what came before')
    expect(await movedBy(yShown), 'hidden from the keyboard: the line being read stays put').toBeLessThanOrEqual(2)

    await toggle.click()
    await expect(turns(thread)).toHaveCount(COPIED_TURNS + own)
    await thread.getByTestId('chat-scroll').evaluate((el) => { el.scrollTop = 0 })
    await toggle.click()
    await expect(turns(thread)).toHaveCount(own)
    expect(await movedBy(yShown), 'hidden from the top: back to where it started').toBeLessThanOrEqual(2)

    await toggle.click()
    await expect(turns(thread)).toHaveCount(COPIED_TURNS + own)
    await resizeMainWindow(app, 1280, 800)
    await shot(page, '2-thread-session-all')
    await thread.getByTestId('chat-scroll').evaluate((el) => { el.scrollTop = 0 })
    await toggle.click()
    await expect(turns(thread)).toHaveCount(own)

    const box = thread.locator('textarea')
    await box.fill('고마워')
    await box.press('Enter')
    await expect(turns(thread)).toHaveCount(own + 2, { timeout: 20_000 })
    await expect(turns(thread).last()).toContainText('Echo: 고마워')

    await thread.getByTestId('chat-thread-origin-parent').click()
    const parent = chat(page, THREAD_PARENT)
    await expect(page.locator('[data-crumb="session"]:visible')).toHaveText('공모전 팀장')
    await page.getByTestId('view-toggle-chat').click()
    await expect(turns(parent)).toHaveCount(COPIED_TURNS, { timeout: 20_000 })
    await expect(parent.getByTestId('chat-thread-origin')).toHaveCount(0)
})

test('T842 #464 review: a turn with no time shows, unfolded work stays open, and another session and back changes nothing', async () => {
    test.setTimeout(150_000)
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t842-'))
    const { workspaces, options } = threadFixture(home, LONG_THREAD_SAID)
    result = await launchAppWithWorkspaces(workspaces, options)
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    for (const id of [THREAD_PARENT, THREAD_CHILD]) await waitForBufferText(page, id, 'Claude Code (mock)', 30_000)

    const thread = await openChat(page, '공모전 팀장 · thread', THREAD_CHILD)
    const own = LONG_THREAD_SAID.length * 2
    await expect.soft(turns(thread), 'the undated pair is there').toHaveCount(own)

    const firstAnswer = turns(thread).filter({ hasText: '스레드 답 1:' })
    const work = firstAnswer.getByTestId('chat-work-block')
    await work.locator('.chat-work-head').click()
    await expect(work).toHaveAttribute('data-open', 'true')
    const scroll = thread.getByTestId('chat-scroll')
    await scroll.evaluate((el) => { el.scrollTop = 0 })
    await thread.getByTestId('chat-thread-origin-toggle').click()
    await expect(turns(thread)).toHaveCount(COPIED_TURNS + own)
    await expect.soft(work, 'what was unfolded in an answer stays unfolded').toHaveAttribute('data-open', 'true')

    // folded by hand: any chat folds an answer's work again when it is left, and the line would move by its height
    await work.locator('.chat-work-head').click()
    const read = turns(thread).filter({ hasText: '스레드 질문 9' })
    await read.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(300)
    const y = (await read.boundingBox())!.y
    await openChat(page, '공모전 팀장', THREAD_PARENT)
    await openChat(page, '공모전 팀장 · thread', THREAD_CHILD)
    await expect.soft(turns(thread), 'still showing what came before').toHaveCount(COPIED_TURNS + own)
    expect(Math.abs((await read.boundingBox())!.y - y), 'the line being read is where it was').toBeLessThanOrEqual(2)
})
