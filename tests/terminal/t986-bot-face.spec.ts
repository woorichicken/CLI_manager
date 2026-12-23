import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'
import { FACE_SVG, facePng } from './fixtures/bot-pictures'

/**
 * T986 — a bot's shown name and picture on this Mac (55b297f1, decision 0027). Two bots with a session each (seeded, no
 * agent) and one asleep, never renamed. `event` is given 「이벤트 담당」 and a picture on the bot screen, `content` over the
 * API and MCP: both stand in the sidebar's Bots row, the All sessions row, the tab, the header path, the Map, the Board
 * and the phone's list and Map — one component — with the real name in the tooltip and on the bot screen. The session's
 * stored name, the folder, the routes and `bot:<name>` stay. A session the person renames shows their name. Taking both
 * out brings back the icon and the real name.
 *
 * Fails on the code before this change: there is no `[data-bot-edit="profile"]` and the routes are 404.
 * T986_SHOTS=<folder> + T986_LABEL save <place>-<label>.png; T986_BEFORE=1 only takes them (an older build).
 */

const SHOTS = process.env.T986_SHOTS ?? ''
const LABEL = process.env.T986_LABEL ?? 'after'
const BEFORE = process.env.T986_BEFORE === '1'
const OWNER = 'owner-t986@example.com'

let ctx: LaunchResult | null = null
const temps: string[] = []
const temp = (prefix: string): string => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
    temps.push(dir)
    return dir
}
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

async function openPhone(app: ElectronApplication, url: string): Promise<Page> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        session.fromPartition('t986-phone').webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: 't986-phone', backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return phone
}

const openPage = (page: Page, id: string, title: string): Promise<void> =>
    page.evaluate((detail) => { window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail })) }, { id, title })

test('T986 a bot\'s shown name and picture stand everywhere it is drawn; its real name stays', async () => {
    test.setTimeout(180_000)
    const home = temp('climanager-t986-home-')
    const work = temp('climanager-t986-work-')
    // captures show no name of this machine
    const person = temp('climanager-t986-person-')
    fs.writeFileSync(path.join(person, '.zshrc'), "PROMPT='$ '\n")
    const bots = path.join(home, 'bots')
    for (const name of ['content', 'event', 'scout']) {
        fs.mkdirSync(path.join(bots, name), { recursive: true })
        fs.writeFileSync(path.join(bots, name, 'SOUL.md'), `# ${name}\n`)
        fs.writeFileSync(path.join(bots, name, 'MEMORY.md'), '- 2026-12-20 장소는 40명까지\n')
    }
    const status = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    ctx = await launchAppWithWorkspaces([
        { id: 'ws-work', name: 'Website', path: work, sessions: [{ id: 't986-lead', name: '홈페이지 팀장', role: 'lead' }, { id: 't986-task', name: '메인 화면 문구', role: 'work' }] },
        { id: 'ws-event', name: 'event', path: path.join(bots, 'event'), sessions: [{ id: 't986-event', name: 'event', bot: 'event', role: 'lead' }] },
        { id: 'ws-content', name: 'content', path: path.join(bots, 'content'), sessions: [{ id: 't986-content', name: 'content', bot: 'content', role: 'lead' }] }
    ] as never, {
        settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false, previewSessionTabs: false, portMonitorEnabled: false },
        env: { HOME: person, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: home, CLIMANAGER_PHONE_TAILSCALE_STATUS: status },
        config: { sessionRelations: [{ from: 't986-lead', to: 't986-task', kind: 'opened', at: 1 }] }
    } as never)
    const { app, page, userDataDir } = ctx
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as { url: string; token: string }
    const api = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
        const res = await fetch(discovery.url + route, { method, headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
        return { status: res.status, json: await res.json().catch(() => null) }
    }
    await chooseSidebarView(page, 'folders')
    const row = (name: string) => page.locator(`[data-sidebar-bot="${name}"]`)
    await expect(row('event')).toBeVisible({ timeout: 20_000 })

    const places = async (): Promise<void> => {
        await page.locator('[data-session-item="t986-lead"]').first().click()
        await row('content').locator('[data-sidebar-bot-row]').click()
        await expect(page.locator('[data-session-tab="t986-content"]')).toBeVisible()
        await row('event').locator('[data-sidebar-bot-row]').click()
        await expect(page.locator('[data-session-tab="t986-event"]')).toBeVisible()
        await shot(page, 'sidebar')
        await openPage(page, 'app:map', 'Map')
        await expect(page.locator('[data-map-node="t986-event"]')).toBeVisible()
        await shot(page, 'map')
        await openPage(page, 'app:board', 'Board')
        await expect(page.locator('[data-board-page], [data-board-lane-name], [data-board-card]').first()).toBeVisible()
        await shot(page, 'board')
        await chooseSidebarView(page, 'list')
        await shot(page, 'list')
        await chooseSidebarView(page, 'folders')
    }
    const phoneState = await page.evaluate(() => window.api.getPhoneState())
    const botScreen = async (): Promise<void> => {
        await openPage(page, 'app:bots', 'Bots')
        await page.locator('[data-bots-page-row="event"]').click()
        await expect(page.locator('[data-bot-detail="event"] [data-bot-text="memory"]')).toContainText('40명', { timeout: 15_000 })
    }

    if (BEFORE) {
        await places()
        await botScreen()
        await shot(page, 'bot-screen')
        const phone = await openPhone(app, `http://127.0.0.1:${phoneState.port}/`)
        await expect(phone.getByTestId('phone-bots')).toBeVisible({ timeout: 15_000 })
        await shot(phone, 'phone')
        return
    }

    // event: on the bot screen
    await botScreen()
    const detail = page.locator('[data-bot-detail="event"]')
    await expect(detail.locator('[data-bot-detail-name]')).toHaveText('event')
    await detail.locator('[data-bot-edit="profile"]').click()
    const save = detail.locator('[data-bot-profile-save]')
    await expect(save).toBeDisabled()
    await detail.locator('[data-bot-display-name-input]').fill('이벤트 담당')
    await detail.locator('[data-bot-picture-input]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
    await expect(detail.locator('[data-bot-profile-problem]')).toContainText('PNG, JPEG')
    await detail.locator('[data-bot-picture-input]').setInputFiles({ name: 'face.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(FACE_SVG.event) })
    await expect(detail.locator('[data-bot-picture-picked]')).toBeVisible()
    await shot(page, 'bot-screen-edit')
    await save.click()
    await expect(detail.locator('[data-bot-detail-name]')).toHaveText('이벤트 담당', { timeout: 10_000 })
    await expect(detail.locator('[data-bot-real-name]')).toHaveText('event')
    await expect(detail.locator('[data-bot-face="event"]')).toBeVisible()
    expect(JSON.parse(fs.readFileSync(path.join(bots, 'event', 'bot.json'), 'utf-8'))).toEqual({ displayName: '이벤트 담당' })
    expect(fs.statSync(path.join(bots, 'event', 'avatar.png')).size).toBeLessThan(64 * 1024)

    // content: a large picture over the API (made small by the app), the name over MCP
    const big = path.join(work, 'big.png')
    fs.writeFileSync(big, Buffer.from((await facePng(page, 'content', 700)).split(',')[1], 'base64'))
    const pictured = await api('POST', '/v1/bots/content/profile', { picturePath: big })
    expect(pictured.status).toBe(200)
    const mcp = await api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bot_set_profile', arguments: { name: 'content', display_name: '콘텐츠 담당' } } })
    expect(mcp.json.result.isError ?? false, JSON.stringify(mcp.json)).toBe(false)
    const listed = (await api('GET', '/v1/bots')).json.bots.find((bot: any) => bot.name === 'content')
    expect(listed).toMatchObject({ name: 'content', displayName: '콘텐츠 담당', picture: expect.any(String), sessionId: 't986-content' })
    const picture = (await api('GET', '/v1/bots/content/picture')).json
    expect(picture.revision).toBe(listed.picture)
    expect(await page.evaluate(async (src) => {
        const image = new Image()
        image.src = src
        await image.decode()
        return [image.naturalWidth, image.naturalHeight]
    }, picture.picture as string)).toEqual([96, 96])
    expect((await api('POST', '/v1/bots/nobody/profile', { displayName: 'x' })).status).toBe(404)
    expect((await api('POST', '/v1/bots/content/profile', { displayName: 'x'.repeat(41) })).status).toBe(400)
    await shot(page, 'bot-screen')

    // the Bots row: name, picture, the real name in the tooltip; an untouched bot as it was
    await expect(row('content').locator('[data-sidebar-bot-name]')).toHaveText('콘텐츠 담당', { timeout: 15_000 })
    await expect(row('content').locator('[data-bot-face="content"]')).toBeVisible()
    await expect(row('content').locator('[data-sidebar-bot-row]')).toHaveAttribute('title', /^콘텐츠 담당 — bot: content/)
    await expect(row('scout').locator('[data-sidebar-bot-name]')).toHaveText('scout')
    await expect(row('scout').locator('[data-bot-face]')).toHaveCount(0)

    await places()
    const tab = page.locator('[data-session-tab="t986-event"]')
    await expect(tab.locator('[data-session-tab-name]')).toHaveText('이벤트 담당')
    await expect(tab.locator('[data-bot-face="event"]')).toBeVisible()
    await expect(tab).toHaveAttribute('title', /bot: event/)
    const pill = page.locator('[data-map-node="t986-event"]')
    await expect(pill).toContainText('이벤트 담당')
    await expect(pill.locator('[data-bot-face="event"]')).toHaveCount(1)
    await expect(page.locator('[data-board-page], main, body').first().locator('[data-bot-face="event"]').first()).toBeAttached()
    await chooseSidebarView(page, 'list')
    const listRow = page.locator('[data-session-item="t986-event"]').first()
    await expect(listRow).toContainText('이벤트 담당')
    await expect(listRow.locator('[data-session-bot="event"]')).toBeVisible()
    await chooseSidebarView(page, 'folders')
    await tab.click()
    await expect(page.locator('[data-session-breadcrumb] [data-crumb="session"]').first()).toHaveText('이벤트 담당')

    // the phone
    const phone = await openPhone(app, `http://127.0.0.1:${phoneState.port}/`)
    const phoneBot = phone.locator('[data-testid="phone-bot-row"][data-bot="event"]')
    await expect(phoneBot).toContainText('이벤트 담당', { timeout: 15_000 })
    const face = phoneBot.getByTestId('phone-bot-face')
    await expect.poll(() => face.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(96)
    await expect(phone.locator('[data-testid="phone-session-row"][data-session-id="t986-event"]')).toContainText('이벤트 담당')
    await shot(phone, 'phone')
    expect(await phone.evaluate(async () => [(await fetch('/api/phone/bots/scout/picture')).status, (await fetch('/api/phone/bots/nobody/picture')).status])).toEqual([404, 404])

    // the stored session is untouched, and one the person renames shows theirs
    const stored = (): any => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.id === 't986-event')
    expect(stored()).toMatchObject({ name: 'event', bot: 'event' })
    expect((await api('POST', '/v1/sessions/t986-event/rename', { name: '연말 모임' })).status).toBe(200)
    await expect(tab.locator('[data-session-tab-name]')).toHaveText('연말 모임')
    await expect(tab.locator('[data-bot-face="event"]')).toBeVisible()

    // taken out again
    expect((await api('POST', '/v1/bots/content/profile', { displayName: null, picture: null })).status).toBe(200)
    await expect(row('content').locator('[data-sidebar-bot-name]')).toHaveText('content', { timeout: 15_000 })
    await expect(row('content').locator('[data-bot-face]')).toHaveCount(0)
    expect(fs.existsSync(path.join(bots, 'content', 'avatar.png'))).toBe(false)
})
