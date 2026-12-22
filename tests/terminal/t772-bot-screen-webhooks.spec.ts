import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T772 — the bot screen's Webhooks section (decisions 0027 and 0031): it shows the hooks that wake the picked bot, the
 * same ones `GET /v1/bots/:name/webhooks` lists, and follows a change made elsewhere without being reopened. No shell is
 * needed: nothing is delivered with a valid key.
 *
 * Hooks made over the API while the receiver is off → scout shows its own only, «off», a path and no address; watcher
 * none. The receiver on → the address, and it answers there (401 without a key). Another hook → its row; deleted → gone.
 * Its port taken → the reason, and a bot with no webhook still says so. A bot folder replaced → after Refresh «missing or has changed», no address. Manage… → Settings on Bots; one made there is on the
 * screen, its secret is not.
 *
 * A settings file that cannot be read → the screen says so, not «No webhook wakes scout».
 *
 * Fails on the build before the section was wired: it always says «No webhook wakes scout».
 * T772_SHOTS=<folder> saves <screen>-<width>.png at 1280 and 900.
 */

const SHOTS = process.env.T772_SHOTS ?? ''

async function shot(ctx: LaunchResult, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const width of [1280, 900]) {
        await resizeMainWindow(ctx.app, width, 800)
        await ctx.page.locator('[data-bot-section="webhooks"]').scrollIntoViewIfNeeded()
        await ctx.page.waitForTimeout(300)
        await ctx.page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) })
    }
    await resizeMainWindow(ctx.app, 1280, 800)
}

function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const probe = net.createServer()
        probe.once('error', reject)
        probe.listen(0, '127.0.0.1', () => {
            const { port } = probe.address() as net.AddressInfo
            probe.close(() => resolve(port))
        })
    })
}

test('T772 the bot screen shows the webhooks that wake the bot, and follows a change', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t772-')))
    let ctx: LaunchResult | undefined
    try {
        const home = path.join(root, 'manager')
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T772WS', path: root, sessions: [] }], {
            settings: { controlApi: { enabled: true, port: 0 }, keepSessionsAcrossRestarts: false },
            env: { HOME: root, CLIMANAGER_HOME: home, CLIMANAGER_TEST_PTY_DAEMON: '0' }
        })
        const { page } = ctx
        await resizeMainWindow(ctx.app, 1280, 800)
        const discovery = path.join(home, 'control-api.json')
        await expect.poll(() => fs.existsSync(discovery), { timeout: 15_000 }).toBe(true)
        const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf8')) as { url: string; token: string }
        const api = async (method: string, route: string, body?: unknown) => {
            const response = await fetch(url + route, {
                method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't772' },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            return { status: response.status, json: await response.json() }
        }
        const change = async (body: unknown) => {
            const result = await api('POST', '/v1/webhooks', body)
            expect(result.status, JSON.stringify(result.json)).toBe(200)
            return result.json.hooks as Array<{ id: string; name: string; bot: string }>
        }
        for (const name of ['scout', 'keeper', 'watcher']) expect((await api('POST', '/v1/bots', { name })).status).toBe(201)
        await change({ action: 'create', name: 'Release notes', bot: 'scout', auth: 'github' })
        const [release, mail] = await change({ action: 'create', name: 'Mail', bot: 'keeper', auth: 'header' })

        const row = page.locator('[data-sidebar-bot="scout"] [data-sidebar-bot-row]')
        await expect(row).toBeVisible({ timeout: 15_000 })
        await row.click({ button: 'right' })
        await page.locator('[data-sidebar-bot-menu="scout"] [data-sidebar-bot-settings]').click()
        const section = (bot: string) => page.locator(`[data-bot-detail="${bot}"] [data-bot-section="webhooks"]`)
        const pick = (bot: string) => page.locator(`[data-bots-page-row="${bot}"]`).click()
        const scout = section('scout')

        await expect(scout.locator('[data-bot-webhook]')).toHaveCount(1)
        await expect(scout.locator('[data-bot-webhook-name]')).toHaveText('Release notes')
        await expect(scout.locator(`[data-bot-webhook="${release.id}"]`)).toContainText('X-Hub-Signature-256 · 256 KiB · 10 requests/min')
        await expect(scout.locator('[data-bot-webhooks-receiver]')).toHaveText('Webhooks are off on this Mac — nothing is received until they are turned on.')
        await expect(scout.getByTestId('bot-webhook-url')).toHaveCount(0)
        await expect(scout).toContainText(`/hooks/${release.id}`)
        await shot(ctx, 'bot-webhooks-off')

        const port = await freePort()
        await change({ action: 'configure', enabled: true, port })
        const endpoint = `http://127.0.0.1:${port}/hooks/${release.id}`
        await expect(scout.getByTestId('bot-webhook-url')).toHaveText(endpoint)
        await expect(scout.locator('[data-bot-webhooks-receiver]')).toHaveText(`Listening on this Mac only — port ${port}.`)
        expect((await fetch(endpoint, { method: 'POST', body: '{}' })).status).toBe(401)
        await shot(ctx, 'bot-webhooks-on')

        const more = await change({ action: 'create', name: 'Nightly', bot: 'scout', auth: 'header' })
        await expect(scout.locator('[data-bot-webhook-name]')).toHaveText(['Release notes', 'Nightly'])
        const listed = (await api('GET', '/v1/bots/scout/webhooks')).json.hooks as Array<{ id: string }>
        expect(await scout.locator('[data-bot-webhook]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-bot-webhook')))).toEqual(listed.map((hook) => hook.id))
        await change({ action: 'delete', id: more[2].id })
        await expect(scout.locator('[data-bot-webhook-name]')).toHaveText('Release notes')

        await pick('watcher')
        await expect(section('watcher').locator('[data-bot-webhooks-empty]')).toContainText('No webhook wakes watcher.')
        await expect(section('watcher').locator('[data-bot-webhook]')).toHaveCount(0)

        const taken = net.createServer()
        const takenPort = await new Promise<number>((resolve) => taken.listen(0, '127.0.0.1', () => resolve((taken.address() as net.AddressInfo).port)))
        try {
            await change({ action: 'configure', enabled: true, port: takenPort })
            const watcher = section('watcher')
            await expect(watcher.locator('[data-bot-webhooks-receiver="off"]')).toHaveText('Cannot listen on this port. Choose another port and try again.')
            await expect(watcher.locator('[data-bot-webhooks-empty]')).toBeVisible()
        } finally {
            taken.close()
        }
        await change({ action: 'configure', enabled: true, port })

        const keeperHome = path.join(home, 'bots', 'keeper')
        fs.cpSync(keeperHome, `${keeperHome}-copy`, { recursive: true })
        fs.rmSync(keeperHome, { recursive: true })
        fs.renameSync(`${keeperHome}-copy`, keeperHome)
        await pick('keeper')
        const keeper = section('keeper')
        await page.locator('[data-bot-detail="keeper"] [data-bot-refresh]').click()
        await expect(keeper.locator(`[data-bot-webhook="${mail.id}"] [data-bot-webhook-unavailable]`)).toContainText('missing or has changed')
        await expect(keeper.getByTestId('bot-webhook-url')).toHaveCount(0)

        await pick('scout')
        await scout.locator('[data-bot-webhooks-settings]').click()
        const settings = page.getByTestId('bot-webhook-settings')
        await expect(settings).toBeVisible()
        await settings.getByLabel('Webhook name').fill('Made here')
        await settings.getByLabel('Local bot').selectOption('scout')
        await settings.getByRole('button', { name: 'Create webhook' }).click()
        const secret = ((await page.getByTestId('webhook-secret').textContent()) ?? '').trim()
        expect(secret).toMatch(/^[0-9a-f]{64}$/)
        await settings.getByRole('button', { name: 'Dismiss secret' }).click()
        await closeSettings(page)
        await expect(scout.locator('[data-bot-webhook-name]')).toHaveText(['Release notes', 'Made here'])
        expect((await page.locator('body').textContent())?.includes(secret)).toBe(false)
        expect(ctx.pageErrors).toEqual([])
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('T772 a webhook settings file that cannot be read is said, not shown as no webhooks', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t772-bad-')))
    let ctx: LaunchResult | undefined
    try {
        const home = path.join(root, 'manager')
        const bot = path.join(home, 'bots', 'scout')
        fs.mkdirSync(bot, { recursive: true })
        fs.writeFileSync(path.join(bot, 'SOUL.md'), '# scout\n')
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T772WS', path: root, sessions: [] }], {
            settings: { keepSessionsAcrossRestarts: false },
            env: { HOME: root, CLIMANAGER_HOME: home, CLIMANAGER_TEST_PTY_DAEMON: '0' },
            userDataFiles: { 'bot-webhooks/settings.json': '{ not json' }
        })
        const { page } = ctx
        await page.locator('[data-sidebar-bot="scout"] [data-sidebar-bot-row]').click({ button: 'right' })
        await page.locator('[data-sidebar-bot-menu="scout"] [data-sidebar-bot-settings]').click()
        const scout = page.locator('[data-bot-detail="scout"] [data-bot-section="webhooks"]')
        await expect(scout.locator('[data-bot-webhooks-receiver="off"]')).toContainText('Cannot read webhook settings.')
        await expect(scout.locator('[data-bot-webhooks-empty]')).toHaveCount(0)
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
})

async function closeSettings(page: Page): Promise<void> {
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('bot-webhook-settings')).toHaveCount(0)
}
