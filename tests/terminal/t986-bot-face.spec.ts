import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'
import { FACE_SVG, facePng } from './fixtures/bot-pictures'
import { faceGif, noiseGif } from './fixtures/gif'

/**
 * T986 — a bot's shown name and picture on this Mac (55b297f1, decision 0027). Two bots with a session each (seeded, no
 * agent) and one asleep, never renamed. `event` is given 「이벤트 담당」 and a picture on the bot screen, `content` over the
 * API and MCP: both stand in the sidebar's Bots row, the All sessions row, the tab, the header path, the Map, the Board
 * and the phone's list and Map — one component — with the real name in the tooltip and on the bot screen. The session's
 * stored name, the folder, the routes and `bot:<name>` stay. A session the person renames shows their name. Taking both
 * out brings back the icon and the real name.
 *
 * A moving GIF (second test): picked on the bot screen under a .png name, it moves in the sidebar, on the bot screen and in
 * the phone's Bots group, and stands on its first frame in the tab, the list, the Map, the Board and the phone's sessions;
 * one past the limits says why and changes nothing; under «Reduce motion» it stands everywhere, and moves again after.
 * BOT_GIF_PERF=1 measures the CPU of 12 bots with still pictures, GIFs, and GIFs at the limit (about a minute, in a window
 * shown without the focus: a hidden one paints nothing) → results/<METRICS_LABEL>/t986-gif-cpu.json.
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

/** The app with bots `names`, the first ones with a session each. */
async function launchBots(names: string[], withSessions: number) {
    const home = temp('climanager-t986-home-')
    const person = temp('climanager-t986-person-')
    fs.writeFileSync(path.join(person, '.zshrc'), "PROMPT='$ '\n")
    for (const name of names) {
        fs.mkdirSync(path.join(home, 'bots', name), { recursive: true })
        fs.writeFileSync(path.join(home, 'bots', name, 'SOUL.md'), `# ${name}\n`)
        fs.writeFileSync(path.join(home, 'bots', name, 'MEMORY.md'), '- 2026-12-20 장소는 40명까지\n')
    }
    const status = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    ctx = await launchAppWithWorkspaces([
        { id: 'ws-work', name: 'Website', path: temp('climanager-t986-work-'), sessions: [{ id: 't986-lead', name: '홈페이지 팀장', role: 'lead' }] },
        ...names.slice(0, withSessions).map((name) => ({ id: `ws-${name}`, name, path: path.join(home, 'bots', name), sessions: [{ id: `t986-${name}`, name, bot: name, role: 'lead' }] }))
    ] as never, {
        settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false, previewSessionTabs: false, portMonitorEnabled: false },
        env: { HOME: person, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: home, CLIMANAGER_PHONE_TAILSCALE_STATUS: status }
    } as never)
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as { url: string; token: string }
    const api = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
        const res = await fetch(discovery.url + route, { method, headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
        return { status: res.status, json: await res.json().catch(() => null) }
    }
    await chooseSidebarView(page, 'folders')
    await expect(page.locator(`[data-sidebar-bot="${names[0]}"]`)).toBeVisible({ timeout: 20_000 })
    return { app, page, home, api }
}

const gifUrl = (gif: Buffer): string => `data:image/gif;base64,${gif.toString('base64')}`

/** Pictures taken over a cycle, for the review page's GIF. */
async function film(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(path.join(SHOTS, name), { recursive: true })
    const from = Date.now()
    const count = 24
    for (let i = 0; i < count; i++) {
        await page.screenshot({ path: path.join(SHOTS, name, `${String(i).padStart(2, '0')}.png`) })
        await page.waitForTimeout(Math.max(0, from + (i + 1) * 100 - Date.now()))
    }
    fs.writeFileSync(path.join(SHOTS, name, 'interval-ms'), String(Math.round((Date.now() - from) / count)))
}

test('T986 a moving GIF: where it moves, where it stands, what is refused, and «Reduce motion»', async () => {
    test.setTimeout(180_000)
    const { app, page, home, api } = await launchBots(['event', 'scout'], 1)
    const gif = faceGif()
    const face = (within: string) => page.locator(`${within} [data-bot-face="event"]`).first()
    const kind = (within: string) => face(within).evaluate((el) => (el as HTMLImageElement).src.slice(0, 14))
    /** Whether what is painted there changes: six pictures over more than a cycle. */
    const moves = async (within: string): Promise<boolean> => {
        const seen = new Set<string>()
        for (let i = 0; i < 6; i++) {
            seen.add((await face(within).screenshot()).toString('base64'))
            await page.waitForTimeout(230)
        }
        return seen.size > 1
    }

    await openPage(page, 'app:bots', 'Bots')
    await page.locator('[data-bots-page-row="event"]').click()
    const detail = page.locator('[data-bot-detail="event"]')
    await detail.locator('[data-bot-edit="profile"]').click()
    await detail.locator('[data-bot-display-name-input]').fill('이벤트 담당')
    const pick = detail.locator('[data-bot-picture-input]')
    await pick.setInputFiles({ name: 'big.gif', mimeType: 'image/gif', buffer: noiseGif(600, 2, 100) })
    await expect(detail.locator('[data-bot-profile-problem]')).toContainText('600×600px. Use one up to 512×512px, 2 MB and 300 frames. Nothing was changed.')
    await expect(detail.locator('[data-bot-picture-picked]')).toHaveCount(0)
    await shot(page, 'gif-refused')
    // told by its bytes: a GIF saved under another name
    await pick.setInputFiles({ name: 'face.png', mimeType: 'image/png', buffer: gif })
    await expect(detail.locator('[data-bot-picture-picked]')).toHaveAttribute('src', /^data:image\/gif;/)
    await expect(detail.locator('[data-bot-profile-problem]')).toHaveCount(0)
    await detail.locator('[data-bot-profile-save]').click()
    await expect(detail.locator('[data-bot-detail-name]')).toHaveText('이벤트 담당', { timeout: 10_000 })
    expect(fs.readFileSync(path.join(home, 'bots', 'event', 'avatar.gif')).equals(gif)).toBe(true)
    await expect(face('[data-sidebar-bot="event"]')).toBeVisible({ timeout: 15_000 })
    expect(await moves('[data-bot-detail="event"]')).toBe(true)
    expect(await moves('[data-sidebar-bot="event"]')).toBe(true)
    await film(page, 'gif-bot-screen')

    // among sessions it stands on its first frame
    await page.locator('[data-sidebar-bot="event"] [data-sidebar-bot-row]').click()
    const tab = '[data-session-tab="t986-event"]'
    await expect(face(tab)).toBeVisible()
    expect(await kind(tab)).toBe('data:image/png')
    expect(await moves(tab)).toBe(false)
    await openPage(page, 'app:map', 'Map')
    await expect(face('[data-map-node="t986-event"]')).toBeVisible()
    expect(await kind('[data-map-node="t986-event"]')).toBe('data:image/png')
    await openPage(page, 'app:board', 'Board')
    await expect.poll(() => page.locator('[data-bot-face="event"]').evaluateAll((all) => all.filter((el) => (el as HTMLImageElement).src.startsWith('data:image/gif')).length)).toBeLessThanOrEqual(2)
    await chooseSidebarView(page, 'list')
    expect(await kind('[data-session-item="t986-event"]')).toBe('data:image/png')
    await chooseSidebarView(page, 'folders')

    // «Reduce motion», turned on and off while the app runs
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(() => kind('[data-sidebar-bot="event"]')).toBe('data:image/png')
    expect(await moves('[data-sidebar-bot="event"]')).toBe(false)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect.poll(() => kind('[data-sidebar-bot="event"]')).toBe('data:image/gif')

    // read back over REST and MCP
    const read = (await api('GET', '/v1/bots/event/picture')).json
    expect(read).toMatchObject({ type: 'gif', width: 192, height: 192, frames: 12, bytes: gif.length, file: path.join(home, 'bots', 'event', 'avatar.gif'), picture: gifUrl(gif) })
    const mcp = async (name: string, args: unknown): Promise<any> => JSON.parse((await api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).json.result.content[0].text)
    const { picture: _bytes, ...kept } = read
    expect((await mcp('bot_picture', { name: 'event' })).picture).toEqual(kept)
    expect((await mcp('bot_picture', { name: 'scout' })).picture).toBeNull()

    // the phone: the Bots group moves, a session's row stands
    const phone = await openPhone(app, `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}/`)
    const inGroup = phone.locator('[data-testid="phone-bot-row"][data-bot="event"]').getByTestId('phone-bot-face')
    await expect(inGroup).toHaveAttribute('src', /\/picture\?v=/, { timeout: 15_000 })
    expect(await phone.evaluate(async (src) => (await fetch(src!)).headers.get('content-type'), await inGroup.getAttribute('src'))).toBe('image/gif')
    await expect(phone.locator('[data-testid="phone-session-row"][data-session-id="t986-event"]').getByTestId('phone-bot-face')).toHaveAttribute('src', /^data:image\/png/)
    await film(phone, 'gif-phone')
    await phone.emulateMedia({ reducedMotion: 'reduce' })
    await expect(inGroup).toHaveAttribute('src', /^data:image\/png/)

    await api('POST', '/v1/bots/event/profile', { picture: null })
    await expect(page.locator('[data-bot-face="event"]')).toHaveCount(0, { timeout: 15_000 })
    expect(fs.readdirSync(path.join(home, 'bots', 'event')).filter((name) => name.startsWith('avatar'))).toEqual([])
})

test('T986 perf: twelve bots that move', async () => {
    test.skip(process.env.BOT_GIF_PERF !== '1', 'BOT_GIF_PERF=1')
    test.setTimeout(240_000)
    const names = Array.from({ length: 12 }, (_, i) => `bot-${String(i + 1).padStart(2, '0')}`)
    const { app, page, api } = await launchBots(names, 0)
    await page.evaluate(() => localStorage.setItem('sidebar-bots-height', '560'))
    await page.reload()
    await expect(page.locator('[data-sidebar-bot="bot-12"]')).toBeVisible({ timeout: 20_000 })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive())
    const atLimit = noiseGif(512, 24, 20)
    expect(atLimit.length).toBeLessThanOrEqual(2 * 1024 * 1024)
    // bytes past the end of a GIF are not drawn: every bot has a picture of its own, so none shares another's decoding
    const ownGif = (gif: Buffer, i: number): string => gifUrl(Buffer.concat([gif, Buffer.from([i])]))
    const cases: Array<[string, (i: number) => string]> = [
        ['still', () => still],
        ['gif 192px 10fps', (i) => ownGif(faceGif(), i)],
        ['gif 512px 50fps, 2 MB', (i) => ownGif(atLimit, i)]
    ]
    const still = await facePng(page, 'event')
    const cpu = (): Promise<Record<string, number>> => app.evaluate(({ app: electron }) => {
        const by: Record<string, number> = {}
        for (const metric of electron.getAppMetrics()) by[metric.type] = (by[metric.type] ?? 0) + (metric.cpu.cumulativeCPUUsage ?? 0)
        return by
    })
    const rows: Record<string, unknown>[] = []
    for (const [label, pictureOf] of cases) {
        for (const [i, name] of names.entries()) expect((await api('POST', `/v1/bots/${name}/profile`, { picture: pictureOf(i) })).status).toBe(200)
        const wanted = label === 'still' ? 'data:image/png' : 'data:image/gif'
        await expect.poll(() => page.locator('[data-bot-face]').evaluateAll((all, start) => all.filter((el) => (el as HTMLImageElement).src.startsWith(start)).length, wanted), { timeout: 20_000 }).toBeGreaterThanOrEqual(12)
        await page.waitForTimeout(3000)
        const samples: Record<string, number>[] = []
        for (let round = 0; round < 3; round++) {
            const [before, from] = [await cpu(), Date.now()]
            await page.waitForTimeout(5000)
            const [after, seconds] = [await cpu(), (Date.now() - from) / 1000]
            samples.push(Object.fromEntries(Object.keys(after).map((type) => [type, ((after[type] - (before[type] ?? 0)) / seconds) * 100])))
        }
        const middle = (type: string): number => Number(samples.map((s) => s[type] ?? 0).sort((a, b) => a - b)[1].toFixed(2))
        const memoryMb = await app.evaluate(({ app: electron }) => Math.round(electron.getAppMetrics().filter((m) => m.type === 'Tab').reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024))
        const [onScreen, different] = await page.locator('[data-sidebar-bot] [data-bot-face]').evaluateAll((all) => {
            const bottom = all[0].closest('[data-sidebar-bots], section, aside, body')!.getBoundingClientRect().bottom
            const seen = all.filter((el) => { const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + 4, r.top + 4); return r.bottom <= bottom && (top === el || el.parentElement!.contains(top)) })
            return [seen.length, new Set(seen.map((el) => (el as HTMLImageElement).src)).size]
        })
        rows.push({ label, renderer: middle('Tab'), gpu: middle('GPU'), main: middle('Browser'), memoryMb, onScreen, different })
    }
    const out = path.join(__dirname, 'results', process.env.METRICS_LABEL ?? 'current', 't986-gif-cpu.json')
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, JSON.stringify(rows, null, 2))
    console.log(`T986 CPU % of a core: ${JSON.stringify(rows)}`)
})
