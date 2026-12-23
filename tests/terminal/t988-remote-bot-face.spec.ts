import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { facePng } from './fixtures/bot-pictures'

/**
 * T988 — a bot on another Mac looks the same here (55b297f1, decision 0027). Two real apps as T795: the Mini's `event`
 * and `content` have a shown name and a picture in their homes there; the MacBook's sidebar and bot screen draw both,
 * the Mini's mark and the real name kept. Changed on the MacBook's bot screen, it is saved in the Mini's home and the
 * Mini's own sidebar follows.
 *
 * Fails on the code before this change: `POST /v1/bots/:name/profile` is 404 there.
 * T988_SHOTS=<folder> + T988_LABEL save <screen>-<label>.png; T988_BEFORE=1 only takes them (an older build).
 */

const SHOTS = process.env.T988_SHOTS ?? ''
const LABEL = process.env.T988_LABEL ?? 'after'
const BEFORE = process.env.T988_BEFORE === '1'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

const apps: LaunchResult[] = []
const temps: string[] = []
let box: Sandbox | undefined
const temp = (prefix: string): string => {
    const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    temps.push(made)
    return made
}
test.afterEach(async () => {
    for (const ctx of apps.splice(0)) await closeApp(ctx).catch(() => undefined)
    if (box) fs.rmSync(box.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    box = undefined
    for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('T988 another Mac\'s bots by their shown name and picture; changed from here, saved there', async () => {
    test.setTimeout(150_000)
    box = sandbox({ tmux: false, apiForward: true })
    const miniHome = path.join(box.home, '.climanager')
    const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('climanager-t988-mini-ws-'), name: 'Mini work', sessions: [{ id: 'mini-seed', name: 'Mini seed' }] }], {
        settings: { controlApi: { enabled: true, port: 0 }, portMonitorEnabled: false, showHomeWorkspace: false },
        env: { HOME: box.home, CLIMANAGER_HOME: miniHome }
    })
    apps.push(mini)
    await expect.poll(() => fs.existsSync(path.join(miniHome, 'control-api.json')), { timeout: 15_000 }).toBe(true)
    const there = JSON.parse(fs.readFileSync(path.join(miniHome, 'control-api.json'), 'utf-8')) as { url: string; token: string }
    const post = async (route: string, body: unknown): Promise<number> =>
        (await fetch(there.url + route, { method: 'POST', headers: { Authorization: `Bearer ${there.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status
    for (const [name, displayName] of [['content', '콘텐츠 담당'], ['event', '이벤트 담당']] as const) {
        expect(await post('/v1/bots', { name })).toBe(201)
        expect(await post(`/v1/bots/${name}/profile`, { displayName, picture: await facePng(mini.page, name) })).toBe(BEFORE ? 404 : 200)
    }

    const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t988-mac-ws-'), name: 'Website', sessions: [{ id: 'mac-own', name: '홈페이지 팀장' }] }], {
        settings: { controlApi: { enabled: true, port: 0 }, portMonitorEnabled: false, showHomeWorkspace: false },
        env: { HOME: temp('climanager-t988-mac-home-'), CLIMANAGER_HOME: temp('climanager-t988-mac-api-'), CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') },
        config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'fakehost', enabled: true, runsCliManager: true, createdAt: 1 }] }
    })
    apps.push(mac)
    const { page } = mac
    await resizeMainWindow(mac.app, 1200, 800)
    await chooseSidebarView(page, 'folders')
    const row = page.locator('[data-sidebar-remote-bot="h-mini/event"]')
    await expect(row).toBeVisible({ timeout: 30_000 })
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:bots', title: 'Bots' } })))
    await page.locator('[data-bots-page-row="h-mini/event"]').click()
    const detail = page.locator('[data-bot-detail="h-mini/event"]')
    await expect(detail.locator('[data-bot-detail-host]')).toHaveText('On Mini — connected')
    await expect(detail.locator('[data-bot-text="soul"]')).toBeVisible({ timeout: 20_000 })
    if (BEFORE) return shot(page, 'remote-bots')

    await expect(row.locator('[data-sidebar-bot-name]')).toHaveText('이벤트 담당')
    await expect(row.locator('[data-bot-face="event"]')).toBeVisible({ timeout: 15_000 })
    await expect(row.locator('[data-session-host="fakehost"]')).toHaveText('Mini')
    await expect(row.locator('[data-sidebar-bot-row]')).toHaveAttribute('title', /^이벤트 담당 — bot: event is asleep on Mini/)
    await expect(detail.locator('[data-bot-detail-name]')).toHaveText('이벤트 담당')
    await expect(detail.locator('[data-bot-real-name]')).toHaveText('event')
    await expect(detail.locator('[data-bot-face="event"]')).toBeVisible()
    await shot(page, 'remote-bots')

    await detail.locator('[data-bot-edit="profile"]').click()
    await detail.locator('[data-bot-display-name-input]').fill('연말 모임 담당')
    await detail.locator('[data-bot-picture-remove]').click()
    await detail.locator('[data-bot-profile-save]').click()
    await expect(detail.locator('[data-bot-detail-name]')).toHaveText('연말 모임 담당', { timeout: 20_000 })
    await expect(detail.locator('[data-bot-face]')).toHaveCount(0)
    const homeThere = path.join(miniHome, 'bots', 'event')
    expect(JSON.parse(fs.readFileSync(path.join(homeThere, 'bot.json'), 'utf-8'))).toEqual({ displayName: '연말 모임 담당' })
    expect(fs.existsSync(path.join(homeThere, 'avatar.png'))).toBe(false)
    await chooseSidebarView(mini.page, 'folders')
    await expect(mini.page.locator('[data-sidebar-bot="event"] [data-sidebar-bot-name]')).toHaveText('연말 모임 담당', { timeout: 15_000 })
})
