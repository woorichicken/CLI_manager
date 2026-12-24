import { test, expect, type CDPSession, type ElectronApplication, type Page, type Route } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, closeApp, launchAppWithWorkspaces, resizeMainWindow, waitForBufferText, type LaunchResult } from './helpers'

/**
 * T1032 — the Mac's inbox on a 344×746 touch phone: one bell with a count in the list's head (alerts moved into the
 * inbox), a mark on the session screen's drawer button, a row that opens its session and stays unread, ✓, Mark all read,
 * Read (n) and Clear read as on the Mac, the alert a new request sends, and a view-only device that only reads.
 *
 * Fails on the code before: the bell is the alerts menu and the inbox panel is empty. Also: one read at a time, a late
 * failure says nothing over a newer list, «Mark all read» leaves what the phone had not shown, and a session the lists leave out. T1032_SHOTS=<dir> saves
 * `<label>-<screen>-<light|dark>.png` (T1032_LABEL, default after); T1032_BEFORE=1 only captures, for the old build.
 */
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const OWNER = 'owner-t1032@example.com'
const SHOTS = process.env.T1032_SHOTS
const LABEL = process.env.T1032_LABEL ?? 'after'
const KEYS = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' }
const SHOP = 'bbbbbbbb-1032-4000-8000-000000000001'
const EVENTS = 'bbbbbbbb-1032-4000-8000-000000000002'
const DRAFT = 'bbbbbbbb-1032-4000-8000-000000000003'
const SIZE = { width: 344, height: 746 }

let ctx: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
})

async function openPhone(app: ElectronApplication, url: string, partition: string, owner: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        if (o.owner) {
            session.fromPartition(o.partition).webRequest.onBeforeSendHeaders((details, callback) =>
                callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
        }
        const win = new BrowserWindow({ ...o.size, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition, owner, size: SIZE })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function shot(phone: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const theme of ['dark', 'light']) {
        await phone.evaluate((t) => {
            document.documentElement.dataset.phoneTheme = t
            document.documentElement.classList.toggle('dark', t === 'dark')
        }, theme)
        await phone.waitForTimeout(350)
        await phone.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}-${theme}.png`) })
    }
}

test('T1032 the inbox on the phone', async () => {
    test.setTimeout(200_000)
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t1032-')))
    const statusFile = path.join(home, 'tailscale-status.json')
    const pushLog = path.join(home, 'push.log')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const record = (id: string) => path.join(home, 'claude/projects/x', `${id.replace('bbbbbbbb', '00000000')}.jsonl`)
    fs.mkdirSync(path.dirname(record(SHOP)), { recursive: true })
    for (const id of [SHOP, EVENTS]) fs.writeFileSync(record(id), '')
    ctx = await launchAppWithWorkspaces([{
        id: 'w-1032', name: '작업실', path: home,
        sessions: ([[SHOP, '쿠팡 주문 정리'], [EVENTS, '이벤트 신청 돌리기 — 12월 넷째 주']] as const).map(([id, name]) => ({
            id, name, cliSessionId: path.basename(record(id), '.jsonl'), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${record(id)} --work-ms 200`
        }))
    }, { id: 'w-play', name: 'Playground', path: home, isPlayground: true, sessions: [{ id: DRAFT, name: '연습장' }] }], {
        settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
        env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'clim'), CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_PHONE_PUSH_LOG: pushLog }
    })
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    for (const id of [SHOP, EVENTS]) await waitForBufferText(page, id, 'Claude Code (mock)', 25_000)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    await app.evaluate(() => { (globalThis as { __phoneMacInUse?: boolean }).__phoneMacInUse = false })
    const base = `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}`
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'clim/control-api.json'), 'utf-8')) as { url: string; token: string }
    const ask = async (sessionId: string, kind: string, text: string, url?: string): Promise<string> => {
        const res = await fetch(`${discovery.url}/v1/inbox`, { method: 'POST', headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, kind, text, ...(url ? { url } : {}) }) })
        return ((await res.json()) as { request: { id: string } }).request.id
    }
    const subscribed = await fetch(`${base}/api/phone/push/subscribe`, { method: 'POST', headers: { 'Tailscale-User-Login': OWNER, 'X-Forwarded-For': '100.101.102.103', 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: { endpoint: 'https://push.example/t1032', keys: KEYS } }) })
    expect(subscribed.status).toBe(200)

    const LONG = '쿠팡 로그인이 풀렸습니다. 맥북에서 로그인한 뒤 이 세션에 「됐어」라고 적어 주세요. 주문 3건이 기다리고 있고 오늘 자정에 장바구니가 비워집니다.'
    const login = await ask(SHOP, 'login', LONG, 'https://www.coupang.com/np/login?from=orders')
    await ask(EVENTS, 'review', '리뷰 페이지를 봐 주세요', 'file:///Users/someone/review.html')
    await ask(EVENTS, 'question', '신청 7건 가운데 주소가 필요한 2건도 넣을까요?')
    const { phone, cdp } = await openPhone(app, `${base}/`, 't1032-phone', OWNER)
    const tap = async (selector: string, on = phone, by = cdp): Promise<void> => {
        const target = on.locator(selector).first()
        await target.scrollIntoViewIfNeeded()
        const box = (await target.boundingBox())!
        const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        await by.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
        await on.waitForTimeout(50)
        await by.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    const id = (name: string) => `[data-testid="${name}"]`
    await expect(phone.locator(id('phone-session-row')).first()).toBeVisible({ timeout: 20_000 })
    if (process.env.T1032_BEFORE === '1') {
        await phone.waitForTimeout(3_500)
        await shot(phone, 'list')
        await tap(id('phone-list-more'))
        await tap(id('phone-inbox-entry'))
        await shot(phone, 'inbox')
        await phone.goto(`${base}/?session=${SHOP}&view=chat`)
        await expect(phone.locator(id('phone-menu-button'))).toBeVisible({ timeout: 15_000 })
        await phone.waitForTimeout(1_500)
        return shot(phone, 'session')
    }

    // one bell, with the count the list already carries
    const badge = phone.locator(id('phone-inbox-badge'))
    await expect(badge).toHaveText('3', { timeout: 10_000 })
    await expect(phone.locator('.phone-sidebar-head').locator(id('phone-alerts-button'))).toHaveCount(0)
    const inside = async (selector: string, least = 44): Promise<void> => {
        for (const box of await phone.locator(selector).evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))) {
            expect(box.height, selector).toBeGreaterThanOrEqual(least)
            expect(box.width, selector).toBeGreaterThanOrEqual(least)
            expect(box.x, selector).toBeGreaterThanOrEqual(0)
            expect(box.x + box.width, selector).toBeLessThanOrEqual(SIZE.width)
        }
    }
    await inside(id('phone-inbox-button'))
    await inside(id('phone-list-more'))
    await shot(phone, 'list')

    await tap(id('phone-inbox-button'))
    const panel = phone.locator(id('phone-inbox-panel'))
    const rows = panel.locator(id('phone-inbox-row'))
    await expect(rows).toHaveCount(3)
    expect(await rows.evaluateAll((all) => all.map((el) => el.getAttribute('data-kind')))).toEqual(['question', 'review', 'login'])
    const first = panel.locator(`[data-request-id="${login}"]`)
    await expect(first.locator(id('phone-inbox-words'))).toHaveText(LONG)
    await expect(first).toContainText('쿠팡 주문 정리')
    await expect(first).toContainText('Sign in')
    await expect(first.locator(id('phone-inbox-link'))).toHaveAttribute('href', 'https://www.coupang.com/np/login?from=orders')
    await expect(panel.locator('[data-kind="review"]').locator(id('phone-inbox-link'))).toHaveCount(0)
    await expect(panel.locator('[data-kind="review"]').locator(id('phone-inbox-link-hidden'))).toBeVisible()
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(SIZE.width)
    expect(await panel.evaluate((el) => Array.from(el.querySelectorAll('*')).filter((child) => child.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).length)).toBe(0)
    for (const button of ['phone-inbox-open', 'phone-inbox-mark-read', 'phone-inbox-link', 'phone-inbox-mark-all', 'phone-inbox-close', 'phone-alerts-button']) await inside(id(button))
    await shot(phone, 'inbox')

    // alerts live in here now
    await tap(id('phone-alerts-button'))
    const menu = phone.locator(id('phone-alerts-menu'))
    await expect(menu).toContainText('a request in the inbox')
    const menuBox = (await menu.boundingBox())!
    expect(menuBox.x).toBeGreaterThanOrEqual(0)
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(SIZE.width)
    await tap(id('phone-alerts-test'))
    await expect(phone.locator(id('phone-alerts-result'))).toBeVisible()
    await shot(phone, 'alerts')
    await tap('.phone-dock-title')
    await expect(menu).toHaveCount(0)

    // a row opens its session, which reads nothing; Back is the inbox again
    await tap(`[data-request-id="${login}"] ${id('phone-inbox-open')}`)
    await expect.poll(() => new URL(phone.url()).searchParams.get('session')).toBe(SHOP)
    expect(new URL(phone.url()).searchParams.get('view')).toBe('chat')
    await expect(panel).toHaveCount(0)
    await expect(phone.locator(id('phone-menu-inbox'))).toBeVisible()
    await expect(phone.locator(id('phone-menu-badge'))).toHaveCount(0)
    await expect(phone.locator(id('phone-menu-button'))).toHaveAttribute('aria-label', 'Sessions — 3 in the inbox')
    await phone.waitForTimeout(800)
    await shot(phone, 'session')
    await phone.evaluate(() => window.history.back())
    await expect(rows).toHaveCount(3)

    // ✓ reads that one, on the Mac too
    const macBell = page.getByTestId('inbox-button').first()
    await expect(macBell).toHaveAttribute('data-unread', '3')
    await tap(`[data-request-id="${login}"] ${id('phone-inbox-mark-read')}`)
    await expect(panel.locator(id('phone-inbox-unread')).locator(id('phone-inbox-row'))).toHaveCount(2)
    await expect(macBell).toHaveAttribute('data-unread', '2')
    await expect(panel.locator(id('phone-inbox-read-toggle'))).toHaveText('Read (1)')
    await tap(id('phone-inbox-read-toggle'))
    await expect(first).toHaveAttribute('data-read', 'true')
    await expect(first.locator(id('phone-inbox-mark-read'))).toHaveCount(0)
    await inside(id('phone-inbox-clear-read'))
    await shot(phone, 'read')

    // one that comes while it is open, and its alert: once, however often it is asked
    const alerts = (): string[] => (fs.existsSync(pushLog) ? fs.readFileSync(pushLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line).payload.title as string) : []).filter((title) => title.endsWith('asks you'))
    expect(alerts().sort(), 'two requests of one session within the minute are one alert now').toEqual(['이벤트 신청 돌리기 — 12월 넷째 주 asks you', '쿠팡 주문 정리 asks you'])
    for (let i = 0; i < 2; i++) await ask(SHOP, 'other', '한 가지 더 봐 주세요')
    await expect(panel.locator(id('phone-inbox-unread')).locator(id('phone-inbox-row')).first()).toContainText('한 가지 더 봐 주세요', { timeout: 10_000 })

    // a view-only device reads the same list, with nothing to press but the rows
    await page.locator('[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-phone').click()
    await page.getByTestId('phone-pair-watch').click()
    const code = (await page.getByTestId('phone-pair-code-mac').textContent())!.replace(/\D/g, '')
    await page.keyboard.press('Escape')
    const { phone: watch, cdp: watchCdp } = await openPhone(app, `${base}/`, 't1032-watch', '')
    await watch.getByTestId('phone-pair-code').fill(code)
    await watch.getByTestId('phone-pair-submit').click()
    await expect(watch.locator(id('phone-inbox-badge'))).toHaveText('3', { timeout: 20_000 })
    await tap(id('phone-inbox-button'), watch, watchCdp)
    await expect(watch.locator(id('phone-inbox-row'))).toHaveCount(3)
    for (const button of ['phone-inbox-mark-read', 'phone-inbox-mark-all', 'phone-inbox-clear-read']) await expect(watch.locator(id(button))).toHaveCount(0)

    // one read at a time, and one that fails after a newer list came says nothing over it
    const inboxPath = '**/api/phone/inbox'
    const held: Route[] = []
    let holding = true
    // unrouting would let the held ones through
    await phone.route(inboxPath, (route) => (holding ? void held.push(route) : route.continue()))
    await expect.poll(() => held.length, { timeout: 10_000 }).toBe(1)
    await phone.waitForTimeout(6_000)
    expect(held, 'the next waits for this one').toHaveLength(1)
    holding = false
    const newer = phone.waitForResponse((res) => res.url().endsWith('/api/phone/inbox') && res.ok())
    await tap(id('phone-inbox-mark-read'))
    await newer
    await held[0].abort()
    await expect(panel.locator(id('phone-inbox-unread')).locator(id('phone-inbox-row'))).toHaveCount(2)
    await phone.waitForTimeout(200)
    expect(await panel.locator(id('phone-inbox-failed')).count(), 'read at once: the next good read would clear it').toBe(0)
    await phone.unroute(inboxPath)

    // «Mark all read» is what the person sees: one that came while the phone could not read stays
    await phone.route(inboxPath, (route) => route.abort())
    await expect(panel.locator(id('phone-inbox-failed'))).toContainText('This is the last list.', { timeout: 10_000 })
    await ask(EVENTS, 'question', '그사이에 온 요청')
    await expect(macBell).toHaveAttribute('data-unread', '3')
    await tap(id('phone-inbox-mark-all'))
    await expect(macBell).toHaveAttribute('data-unread', '1')
    await phone.unroute(inboxPath)
    await expect(panel.locator(id('phone-inbox-unread')).locator(id('phone-inbox-words'))).toHaveText(['그사이에 온 요청'], { timeout: 10_000 })
    await expect(panel.locator(id('phone-inbox-failed'))).toHaveCount(0)

    // a session the Mac's lists leave out (Show Playground is off)
    await ask(DRAFT, 'other', '목록에 없는 세션에서')
    const unlisted = panel.locator(id('phone-inbox-row')).filter({ hasText: '목록에 없는 세션에서' })
    await expect(unlisted).toBeVisible({ timeout: 10_000 })
    const here = phone.url()
    await tap(`[data-request-id="${await unlisted.getAttribute('data-request-id')}"] ${id('phone-inbox-open')}`)
    await expect(unlisted.locator(id('phone-inbox-said'))).toContainText('Show Playground is off on the Mac')
    expect(phone.url()).toBe(here)
    await shot(phone, 'not-listed')

    await tap(id('phone-inbox-mark-all'))
    await expect(panel.locator(id('phone-inbox-unread'))).toHaveCount(0)
    await expect(panel.locator(id('phone-inbox-empty'))).toBeVisible()
    await tap(id('phone-inbox-clear-read'))
    await expect(rows).toHaveCount(0)
    await expect(macBell).toHaveAttribute('data-unread', '0')
    await shot(phone, 'empty')
    await tap(id('phone-inbox-close'))
    await expect(panel).toHaveCount(0)
    await expect(phone.locator(id('phone-inbox-button'))).toBeVisible()
    await expect(badge).toHaveCount(0)
    expect(await phone.evaluate(() => window.history.state)).not.toBe('phone-inbox')
})
