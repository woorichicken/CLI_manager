import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { chat, conversation, isInView, mockAgent, relaunch, resize, rows, showChat, starOf, starsFile, storedStars, turnWith, writeClaude } from './fixtures/starred'

/**
 * T851 — a message starred in Chat, found again from the sidebar (2f128ff1 · c899d111, person 12-22).
 *
 *  1. The star under an answer and under the person's bubble goes on and off; on, it shows without the pointer. A
 *     double-click is one press. It is on disk at once (0600), with a secret in the message masked.
 *  2. The sidebar's ★ lists them in both views, newest star first; a row shows that message in its session and lights
 *     it — also one said before the 200 turns a chat reads first — and the list stays.
 *  3. A star taken off in the list can be put back until the list is left.
 *  4. The session closed: its row says Closed; pressing it asks; Cancel opens nothing; «Open again» resumes the same
 *     conversation in one new session, at the message, on its folder, not marked as an AI's.
 *  5. Its record deleted: the window says so and shows the kept text; nothing opens.
 *  6. After a restart the stars are there.
 *
 * T851_SHOTS=<dir> saves the approved mockup's scenes. Before this change: no star button.
 */

const SHOTS = process.env.T851_SHOTS
const LONG = '85100000-0000-4000-8000-00000000a001'
const COUPON = '85100000-0000-4000-8000-00000000a002'
const DEPLOY = '85100000-0000-4000-8000-00000000a003'
const LONG_ANSWER = `Clear the image cache first. ${'Otherwise the old logo stays for a day. '.repeat(4).trim()}`
const SECRET = ['sk', 'a1B2c3D4e5F6g7H8i9J0k1L2'].join('-')

let result: LaunchResult | null = null
let home = ''
test.beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t851-'))) })
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    fs.rmSync(home, { recursive: true, force: true })
})

async function shot(name: string): Promise<void> {
    if (!SHOTS || !result) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await result.page.waitForTimeout(300)
    await result.page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

test('T851: star, list, go there, reopen a closed session, keep the text when its record is gone', async () => {
    test.setTimeout(180_000)
    const claudeDir = path.join(home, 'claude')
    const shop = path.join(home, 'shop-web')
    const docs = path.join(home, 'docs')
    fs.mkdirSync(shop)
    fs.mkdirSync(docs)
    const talk = Array.from({ length: 230 }, (_, k) => (k % 2 ? `Answer ${k} about the parser.` : `Question ${k} about the parser?`))
    talk[1] = 'The very first answer: **cache** goes first.'
    talk[228] = `Use this key for staging: ${SECRET}`
    const files = [
        writeClaude(claudeDir, shop, conversation(1), talk),
        writeClaude(claudeDir, shop, conversation(2), ['How do coupons stack?', 'Member discount first, then the coupon.']),
        writeClaude(claudeDir, docs, conversation(3), ['Before we deploy?', LONG_ANSWER])
    ]
    const session = (id: string, name: string, n: number) => ({ id, name, cliSessionId: conversation(n), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin', String(n)), files[n - 1]) })
    const workspaces = [
        { id: 'w-shop', name: 'shop-web', path: shop, sessions: [session(LONG, 'Parser', 1), session(COUPON, 'Coupons', 2)] },
        { id: 'w-docs', name: 'docs', path: docs, sessions: [session(DEPLOY, 'Deploy check', 3)] }
    ]
    const env = { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
    result = await launchAppWithWorkspaces(workspaces, { env, settings: { showSessionStatus: false } })
    let { app, page } = result
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as never })
    await resize(app, 1200, 800)
    await chooseSidebarView(page, 'list')

    await showChat(page, DEPLOY)
    await starOf(page, 'Clear the image cache').click()
    await showChat(page, COUPON)
    await starOf(page, 'Member discount first').dblclick()
    await expect(starOf(page, 'Member discount first')).toHaveAttribute('aria-pressed', 'true')
    await showChat(page, LONG)
    await expect(starOf(page, 'Answer 229')).toHaveCSS('opacity', '1')
    const secretStar = starOf(page, 'Use this key')
    await secretStar.click()
    await expect(secretStar).toHaveAttribute('aria-pressed', 'true')
    await page.mouse.move(5, 5)
    await expect(turnWith(page, 'Use this key').locator('.chat-copy-mine')).toHaveCSS('opacity', '1')
    await expect(turnWith(page, 'Answer 229').locator('.chat-copy-answer').first()).toHaveCSS('opacity', '0')
    await secretStar.click()
    await expect(secretStar).toHaveAttribute('aria-pressed', 'false')
    await secretStar.click()
    await expect.poll(() => storedStars(result!).length).toBe(3)
    expect(fs.statSync(starsFile(result)).mode & 0o777).toBe(0o600)
    expect(fs.readFileSync(starsFile(result), 'utf8')).not.toContain(SECRET)
    expect(storedStars(result)[0].text).toBe('Use this key for staging: [REDACTED]')

    await chat(page).getByTestId('chat-show-earlier').click()
    await expect(turnWith(page, 'The very first answer')).toHaveCount(1)
    await turnWith(page, 'The very first answer').scrollIntoViewIfNeeded()
    await starOf(page, 'The very first answer').click()
    await shot('m1-mark')

    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(rows(page)).toHaveCount(4)
    expect(storedStars(result).map((star) => star.starredAt)).toEqual(storedStars(result).map((star) => star.starredAt).sort((a, b) => b - a))
    await expect(page.getByTestId('sidebar-starred-words')).toHaveText(['The very first answer: cache goes first.', 'Use this key for staging: [REDACTED]', 'Member discount first, then the coupon.', LONG_ANSWER])
    const lines = await page.getByTestId('sidebar-starred-words').evaluateAll((all) => all.map((words) => Math.round(words.clientHeight / parseFloat(getComputedStyle(words).lineHeight))))
    expect(Math.max(...lines)).toBe(2)
    await expect(page.getByTestId('sidebar-starred-where').nth(0)).toHaveText('Claude · Parser · shop-web')
    await expect(page.getByTestId('sidebar-starred-where').nth(1)).toHaveText('You · Parser · shop-web')
    await expect(page.locator('[data-closed]')).toHaveCount(0)
    await chooseSidebarView(page, 'folders')
    await expect(rows(page)).toHaveCount(0)
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(rows(page)).toHaveCount(4)

    await rows(page).nth(2).click()
    await expect(turnWith(page, 'Member discount first')).toHaveClass(/chat-turn-found/)
    await expect(rows(page)).toHaveCount(4)
    await rows(page).nth(1).click()
    await expect(turnWith(page, 'Use this key')).toHaveClass(/chat-turn-found/)
    expect(await isInView(page, 'Use this key')).toBe(true)

    result = await relaunch(result, env, 3)
    ;({ app, page } = result)
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as never })
    await resize(app, 1200, 800)
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(rows(page)).toHaveCount(4)
    await rows(page).nth(0).click()
    await expect(turnWith(page, 'The very first answer')).toHaveClass(/chat-turn-found/, { timeout: 20_000 })
    expect(await isInView(page, 'The very first answer')).toBe(true)
    await shot('m3-jump')

    const first = page.getByTestId('sidebar-starred-star').nth(0)
    await first.click()
    await expect.poll(() => storedStars(result!).length).toBe(3)
    await expect(rows(page)).toHaveCount(4)
    await expect(starOf(page, 'The very first answer')).toHaveAttribute('aria-pressed', 'false')
    await first.click()
    await expect.poll(() => storedStars(result!).map((star) => star.preview)[0]).toBe('The very first answer: cache goes first.')
    expect(storedStars(result)).toHaveLength(4)

    await page.evaluate(async ([a, b]) => {
        const api = (window as any).api
        await api.removeSession('w-shop', a)
        await api.removeSession('w-docs', b)
    }, [COUPON, DEPLOY])
    await page.reload()
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(page.locator('[data-closed]')).toHaveCount(2)
    await shot('m2-list')

    const sessions = (): Array<Record<string, any>> => JSON.parse(fs.readFileSync(path.join(result!.userDataDir, 'config.json'), 'utf8')).workspaces.filter((w: any) => w.id.startsWith('w-')).flatMap((w: any) => w.sessions)
    await rows(page).nth(2).click()
    const window_ = page.getByTestId('star-window')
    await expect(window_).toContainText('This session is closed')
    await expect(window_).toContainText('Open «Coupons» again? The conversation continues in a new session, at this message.')
    await expect(window_.getByTestId('star-window-open')).toBeFocused()
    await shot('m4-closed')
    await window_.getByRole('button', { name: 'Cancel' }).click()
    await expect(window_).toHaveCount(0)
    expect(sessions()).toHaveLength(1)
    await rows(page).nth(2).click()
    await window_.getByTestId('star-window-open').dblclick()
    await expect(window_).toHaveCount(0, { timeout: 30_000 })
    await expect(turnWith(page, 'Member discount first')).toHaveClass(/chat-turn-found/, { timeout: 20_000 })
    const reopened = sessions().filter((s) => s.cliSessionId === conversation(2))
    expect(reopened).toHaveLength(1)
    expect(reopened[0]).toMatchObject({ name: 'Coupons', cwd: shop, cliToolName: 'claude' })
    expect(reopened[0].aiControl).toBeUndefined()
    await expect.poll(() => page.evaluate((id) => (window as any).__termDebug.text(id), reopened[0].id)).toContain(`--resume ${conversation(2)}`)
    await expect(page.locator('[data-closed]')).toHaveCount(1)

    await rows(page).nth(3).click()
    await expect(window_).toHaveAttribute('data-kind', 'reopen')
    fs.rmSync(files[2])
    await window_.getByTestId('star-window-open').click()
    await expect(window_).toHaveAttribute('data-why', 'no-record')
    await page.keyboard.press('Escape')
    await expect(window_).toHaveCount(0)
    await rows(page).nth(3).click()
    await expect(window_).toHaveAttribute('data-why', 'no-record')
    await expect(window_).toContainText('This conversation can’t be opened again')
    await expect(window_.getByTestId('star-window-text')).toHaveText(LONG_ANSWER)
    await shot('m5-gone')
    await page.keyboard.press('Escape')
    await expect(window_).toHaveCount(0)
    expect(sessions()).toHaveLength(2)
    await rows(page).nth(3).click()
    await window_.getByTestId('star-window-remove').click()
    await expect.poll(() => storedStars(result!).length).toBe(3)
    expect(result.pageErrors).toEqual([])
})
