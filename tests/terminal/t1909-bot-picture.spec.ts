import { expect, test, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { FACE_SVG } from './fixtures/bot-pictures'
import { sandbox } from './fixtures/fake-ssh-host'

const apps: LaunchResult[] = []
const roots: string[] = []
const displayName = 'Event coordinator'

test.afterEach(async () => {
    for (const app of apps.splice(0).reverse()) await closeApp(app)
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

function seedBot(home: string): string {
    const bot = path.join(home, '.climanager', 'bots', 'event')
    fs.mkdirSync(bot, { recursive: true })
    fs.writeFileSync(path.join(bot, 'SOUL.md'), 'Plan team events.')
    fs.writeFileSync(path.join(bot, 'MEMORY.md'), '')
    fs.writeFileSync(path.join(bot, 'bot.json'), JSON.stringify({ displayName }))
    return bot
}

async function openApp(home: string, ssh?: string): Promise<Page> {
    const ctx = await launchAppWithWorkspaces([{ id: 'events', name: 'Events', path: home, sessions: [] }], {
        noTerminals: true,
        settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false, portMonitorEnabled: false, keepSessionsAcrossRestarts: false },
        env: { HOME: home, CLIMANAGER_HOME: path.join(home, '.climanager'), CLIMANAGER_TEST_PTY_DAEMON: '0', ...(ssh && { CLIMANAGER_TEST_SSH: ssh }) },
        config: ssh ? { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'fakehost', enabled: true, runsCliManager: true, createdAt: 1 }] } : {}
    })
    apps.push(ctx)
    await chooseSidebarView(ctx.page, 'folders')
    return ctx.page
}

async function expectPicture(row: Locator, src: string): Promise<void> {
    const face = row.locator('[data-bot-face="event"]')
    await expect(face).toHaveAttribute('src', src, { timeout: 20000 })
    await expect(face).toBeVisible()
    await expect(row.locator('[data-sidebar-bot-name]')).toHaveText(displayName)
}

async function choosePicture(page: Page, key: string, bot: string, file: string): Promise<string> {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:bots', title: 'Bots' } })))
    await page.locator(`[data-bots-page-row="${key}"]`).click()
    const detail = page.locator(`[data-bot-detail="${key}"]`)
    await expect(detail.locator('[data-bot-detail-name]')).toHaveText(displayName)
    await expect(detail.locator('[data-bot-text="soul"]')).toContainText('Plan team events.', { timeout: 20000 })
    const button = detail.getByRole('button', { name: 'Choose a picture', exact: true })
    await expect(button).toBeVisible()
    fs.writeFileSync(file, FACE_SVG.event)
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()])
    await expect(detail.locator('[data-bot-profile-form]')).toHaveCount(0)
    await chooser.setFiles(file)
    const avatar = path.join(bot, 'avatar.png')
    await expect.poll(() => fs.existsSync(avatar), { timeout: 20000 }).toBe(true)
    const src = 'data:image/png;base64,' + fs.readFileSync(avatar, 'base64')
    await expect(detail.locator('[data-bot-face="event"]')).toHaveAttribute('src', src, { timeout: 20000 })
    await expect(detail.locator('[data-bot-profile-form]')).toHaveCount(0)
    await expect(detail.locator('[data-bot-detail-name]')).toHaveText(displayName)
    expect(JSON.parse(fs.readFileSync(path.join(bot, 'bot.json'), 'utf8'))).toEqual({ displayName })
    return src
}

test('T1909 choosing a picture on the bot header saves it immediately and updates the sidebar', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't1909-'))
    roots.push(home)
    const bot = seedBot(home)
    const page = await openApp(home)
    const src = await choosePicture(page, 'event', bot, path.join(home, 'face.svg'))
    await expectPicture(page.locator('[data-sidebar-bot="event"]'), src)
})

test('T1909 choosing a picture for a bot on another Mac saves it there and updates both sidebars', async () => {
    const box = sandbox({ tmux: false, apiForward: true })
    roots.push(box.root)
    const bot = seedBot(box.home)
    const mini = await openApp(box.home)
    await expect.poll(() => fs.existsSync(path.join(box.home, '.climanager', 'control-api.json')), { timeout: 15000 }).toBe(true)
    const home = path.join(box.root, 'mac')
    fs.mkdirSync(home)
    const page = await openApp(home, path.join(box.bin, 'ssh'))
    const row = page.locator('[data-sidebar-remote-bot="h-mini/event"]')
    await expect(row).toBeVisible({ timeout: 30000 })
    const src = await choosePicture(page, 'h-mini/event', bot, path.join(home, 'face.svg'))
    await expectPicture(row, src)
    await expectPicture(mini.locator('[data-sidebar-bot="event"]'), src)
    expect(fs.existsSync(path.join(home, '.climanager', 'bots', 'event', 'avatar.png'))).toBe(false)
})
