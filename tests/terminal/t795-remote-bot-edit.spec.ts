import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, chooseSidebarView, resizeMainWindow, type LaunchResult } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/**
 * T795 — a bot on another Mac tells which Mac, and is edited from here (decision 0027 round 2; the person: 「다른 맥
 * 기기에 있을때, 표시로 알수는 있어야함」). Two real apps as T792, the Mini reached by a fake ssh whose `-W` reaches its
 * Control API. The Mini's name stands as a host mark beside the bot's name, on its row in the list and in the sidebar,
 * with «On Mini — connected» under the name — all red, with the reason, once the Mini's app is gone, and Edit is off.
 * MEMORY.md is saved in the Mini's file: a hidden line kept, a change made there not written over. Open in editor is off
 * and says where the file is.
 *
 * No bot is woken, so no shell is needed (T792 covers the menu, Wake and the jobs there).
 *
 * Fails on the code before this change: the header has no mark and the detail no `[data-bot-edit]`.
 * T795_SHOTS=<folder> saves <screen>-<width>.png at 1280 and 900.
 */

const SHOTS = process.env.T795_SHOTS ?? ''
const WIDTHS = [1280, 900] as const

type Api = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>

async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't795' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

async function shot(ctx: LaunchResult, name: string, open: (page: Page) => Promise<void>, close?: (page: Page) => Promise<void>): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const width of WIDTHS) {
        await resizeMainWindow(ctx.app, width, 800)
        await ctx.page.waitForTimeout(300)
        await open(ctx.page)
        await ctx.page.waitForTimeout(300)
        await ctx.page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) })
        if (close) await close(ctx.page)
    }
    await resizeMainWindow(ctx.app, 1280, 800)
}

test.describe('T795 a bot on another Mac: which Mac, and edits saved there', () => {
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

    test('the Mac by name and connection in three places; MEMORY.md saved there; the Mini gone', async () => {
        test.setTimeout(180_000)
        box = sandbox({ tmux: false, apiForward: true })
        const miniApiHome = path.join(box.home, '.climanager')
        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('climanager-t795-mini-ws-'), name: 'Mini work', sessions: [{ id: 'mini-seed', name: 'Mini seed' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: box.home, CLIMANAGER_HOME: miniApiHome }
        })
        apps.push(mini)
        const miniCall = await controlApi(miniApiHome)
        expect((await miniCall('POST', '/v1/bots', { name: 'event', soul: 'You are event. You plan the meetups.' })).status).toBe(201)
        fs.writeFileSync(path.join(miniApiHome, 'bots', 'event', 'MEMORY.md'), '- 2026-12-20 the venue holds 40\n')
        expect((await miniCall('POST', '/v1/crons', { name: 'Event Monday poll', schedule: '0 10 * * 1', mode: 'bot', bot: 'event', prompt: 'Send the poll.' })).status).toBe(201)

        const macApi = temp('climanager-t795-mac-api-')
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t795-mac-ws-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: temp('climanager-t795-mac-home-'), CLIMANAGER_HOME: macApi, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'fakehost', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        const { page } = mac
        const own = await controlApi(macApi)
        expect((await own('POST', '/v1/bots', { name: 'scout' })).status).toBe(201)
        await resizeMainWindow(mac.app, 1280, 800)
        await chooseSidebarView(page, 'folders')
        const remoteRow = page.locator('[data-sidebar-remote-bot="h-mini/event"]')
        await expect(remoteRow).toHaveCount(1, { timeout: 30_000 })
        await shot(mac, 'sidebar-remote-bot', async () => { await expect(remoteRow).toBeVisible() })

        await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:bots', title: 'Bots' } })))
        await page.locator('[data-bots-page-row="h-mini/event"]').click()
        const detail = page.locator('[data-bot-detail="h-mini/event"]')
        const marks = [
            detail.locator('h2 [data-session-host="fakehost"]'),
            page.locator('[data-bots-page-row="h-mini/event"] [data-session-host="fakehost"]'),
            remoteRow.locator('[data-session-host="fakehost"]')
        ]
        for (const mark of marks) {
            await expect(mark).toHaveText('Mini')
            await expect(mark).toHaveAttribute('data-remote-state', 'connected')
        }
        await expect(detail.locator('[data-bot-detail-host]')).toHaveText('On Mini — connected')
        await expect(page.locator('[data-bots-page-row="scout"] [data-session-host]')).toHaveCount(0)
        await expect(detail.locator('[data-bot-text="memory"]')).toContainText('the venue holds 40', { timeout: 20_000 })
        await shot(mac, 'bots-screen-remote', async () => { await expect(detail).toBeVisible() })

        // MEMORY.md edited here, saved on the Mini
        const miniMemory = path.join(miniApiHome, 'bots', 'event', 'MEMORY.md')
        const secret = ['sk', 'ant', 'Q7w8E9r0T1y2U3i4O5p6'].join('-')
        fs.writeFileSync(miniMemory, `- 2026-12-20 the venue holds 40\n- door token: ${secret}\n`)
        await detail.locator('[data-bot-refresh]').click()
        const memory = detail.locator('[data-bot-file="memory"]')
        await expect(memory.locator('[data-bot-text="memory"]')).toContainText('[REDACTED ', { timeout: 20_000 })
        await expect(memory.locator('[data-bot-open-editor="memory"]')).toBeDisabled()
        await expect(memory.locator('span[title^="The file is on Mini"]')).toHaveCount(1)
        await memory.locator('[data-bot-edit="memory"]').click()
        const editBox = memory.locator('[data-bot-edit-text="memory"]')
        await editBox.fill((await editBox.inputValue()).replace('holds 40', 'holds 60'))
        await editBox.press('Meta+s')
        await expect(memory.locator('[data-bot-edit-message]')).toHaveText('Saved.', { timeout: 20_000 })
        expect(fs.readFileSync(miniMemory, 'utf-8')).toBe(`- 2026-12-20 the venue holds 60\n- door token: ${secret}\n`)
        await memory.locator('[data-bot-edit="memory"]').click()
        await editBox.fill((await editBox.inputValue()).replace('holds 60', 'holds 80'))
        fs.appendFileSync(miniMemory, '- event wrote this meanwhile\n')
        await editBox.press('Meta+s')
        await expect(memory.locator('[data-bot-edit-changed]')).toBeVisible({ timeout: 20_000 })
        expect(fs.readFileSync(miniMemory, 'utf-8')).toContain('holds 60')
        await memory.locator('[data-bot-edit-read-again]').click()
        await expect(editBox).toHaveValue(/event wrote this meanwhile/)
        await memory.locator('[data-bot-edit-cancel]').click()

        // the Mini goes away
        await closeApp(mini)
        apps.splice(apps.indexOf(mini), 1)
        await detail.locator('[data-bot-refresh]').click()
        await expect(detail.locator('[data-bot-detail-host]')).toHaveAttribute('data-connection', 'failing', { timeout: 40_000 })
        await expect(detail.locator('[data-bot-detail-host]')).toContainText('On Mini — cannot be read')
        for (const mark of marks) await expect(mark).toHaveAttribute('data-remote-state', 'failing')
        await expect(memory.locator('[data-bot-edit="memory"]')).toBeDisabled()
        await shot(mac, 'bots-screen-remote-off', async (p) => { await expect(p.locator('[data-bot-detail="h-mini/event"]')).toBeVisible() })
    })
})
