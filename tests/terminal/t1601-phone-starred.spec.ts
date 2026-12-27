import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, waitForBufferText, type LaunchResult } from './helpers'
import { mockAgent, rows as macRows, showChat, starOf, writeClaude } from './fixtures/starred'
import type { StoredStar } from '../../src/main/StarStore'

/**
 * T1601 — the starred messages on a 390×844 touch phone, one that can type and one that only watches: list ⋯ › Starred, the
 * kept words of one, its session's Chat, and Back through all of it. A star taken off on the Mac leaves the phone's list; the
 * phone changes none; one whose session is hidden there goes from the screen as well. What it is not given is counted: Show
 * Playground is off, one ran on another Mac, one is closed and was made before the app kept where.
 * A star moved on the Mac is read on its new message, and one whose session's end can still be undone goes by the list as
 * End was pressed. Fails on the code before: the menu has no Starred. T1601_SHOTS · T1601_LABEL save captures; T1601_BEFORE=1 the menu only.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const OWNER = 'owner-t1601@example.com'
const SHOTS = process.env.T1601_SHOTS
const LABEL = process.env.T1601_LABEL ?? 'after'
const SIZE = { width: 390, height: 844 }
const OPEN = 'bbbbbbbb-1601-4000-8000-000000000001'
const PLAY = 'bbbbbbbb-1601-4000-8000-000000000002'
const conversation = (id: string): string => id.replace('bbbbbbbb', '00000000')
const HOUR = 3_600_000

let ctx: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
})

async function openPhone(app: ElectronApplication, url: string, partition: string, owner: string): Promise<{ phone: Page; tap: (testId: string, nth?: number) => Promise<void> }> {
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
    const cdp: CDPSession = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    const tap = async (testId: string, nth = 0): Promise<void> => {
        const target = phone.getByTestId(testId).nth(nth)
        await target.scrollIntoViewIfNeeded()
        const box = (await target.boundingBox())!
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
        await phone.waitForTimeout(50)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    return { phone, tap }
}

/** What the app asks Tailscale for: this Mac's owner, whose phone needs no code. */
function tailscale(dir: string): string {
    const file = path.join(dir, 'tailscale-status.json')
    fs.writeFileSync(file, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    return file
}

async function shot(phone: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const theme of ['light', 'dark']) {
        await phone.evaluate((t) => {
            document.documentElement.dataset.phoneTheme = t
            document.documentElement.classList.toggle('dark', t === 'dark')
        }, theme)
        await phone.waitForTimeout(300)
        await phone.screenshot({ path: path.join(SHOTS, `stars-${name}-390-${theme}-${LABEL}.png`) })
    }
    await phone.evaluate(() => {
        document.documentElement.dataset.phoneTheme = 'light'
        document.documentElement.classList.remove('dark')
    })
}

const LONG = ['배포 전에 이미지 캐시를 먼저 비워야 합니다. 순서가 바뀌면 옛 로고가 하루 남습니다.', '', '1. CDN 에서 `/logo/*` 를 비웁니다.', '2. 새 이미지를 올립니다.', '3. 화면을 새로 고쳐 봅니다.', '', ...Array.from({ length: 30 }, (_, index) => `확인 ${index + 1} — 화면마다 로고가 새 것인지 봅니다.`)].join('\n')

test('T1601 the starred messages, read on the phone', async () => {
    test.setTimeout(180_000)
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1601-')))
    const [shop, play] = ['shop-web', 'play'].map((name) => path.join(home, name))
    for (const dir of [shop, play]) fs.mkdirSync(dir)
    const statusFile = tailscale(home)
    const record = (id: string) => path.join(home, 'claude/projects/x', `${conversation(id)}.jsonl`)
    fs.mkdirSync(path.dirname(record(OPEN)), { recursive: true })
    for (const id of [OPEN, PLAY]) fs.writeFileSync(record(id), '')
    const now = Date.now()
    const star = (id: string, hours: number, text: string, more: Partial<StoredStar> = {}): StoredStar => ({
        id, starredAt: now - hours * HOUR, agent: 'claude', conversationId: `gone-${id}`, role: 'assistant', turnTs: null, turnIndex: 0, words: { hash: 1, length: text.length },
        saidAt: new Date(now - hours * HOUR).toISOString(), preview: text.split('\n')[0], text, sessionId: `was-${id}`, sessionName: '배포 점검', workspaceName: 'shop-web', workspaceId: 'w-shop', listedWhenClosed: true, cwd: shop, ...more
    })
    const stars = [
        star('st-open', 2, 'payment_id 에 유니크 제약을 거는 쪽을 권합니다. 같은 알림이 동시에 들어와도 DB 가 한 건만 받습니다.', { conversationId: conversation(OPEN), sessionId: OPEN, sessionName: '결제 오류 조사' }),
        star('st-mine', 30, '쿠폰은 회원 할인을 먼저 빼고 나서 적용하는 걸로 하자', { role: 'user', sessionName: '쿠폰 계산', note: '다음 주 회의에서 다시 확인' }),
        star('st-play', 40, 'only on the Mac: the playground', { conversationId: conversation(PLAY), sessionId: PLAY, workspaceId: 'w-play', cwd: play }),
        star('st-mini', 50, 'only on the Mac: another Mac', { remoteHost: 'mini', cwd: undefined }),
        star('st-before', 60, 'only on the Mac: made by an older app, closed since', { workspaceId: undefined, listedWhenClosed: undefined }),
        star('st-long', 24 * 19, LONG)
    ]
    ctx = await launchAppWithWorkspaces([{
        id: 'w-shop', name: 'shop-web', path: shop,
        sessions: [{ id: OPEN, name: '결제 오류 조사', cliSessionId: conversation(OPEN), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${record(OPEN)} --work-ms 200` }]
    }, {
        id: 'w-play', name: 'Playground', path: play, isPlayground: true,
        sessions: [{ id: PLAY, name: '연습장', cliSessionId: conversation(PLAY), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${record(PLAY)} --work-ms 200` }]
    }], {
        settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
        userDataFiles: { 'starred-messages.json': JSON.stringify({ version: 1, stars }) },
        env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'clim'), CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile }
    })
    const { app, page, userDataDir } = ctx
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, OPEN, 'Claude Code (mock)', 25_000)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const base = `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}`
    const starFile = path.join(userDataDir, 'starred-messages.json')

    const { phone, tap } = await openPhone(app, `${base}/`, 't1601-phone', OWNER)
    const at = (testId: string) => phone.getByTestId(testId)
    await expect(at('phone-session-row').first()).toBeVisible({ timeout: 20_000 })
    await tap('phone-list-more')
    await expect(at('phone-list-more-menu')).toBeVisible()
    await shot(phone, '1-menu')
    if (process.env.T1601_BEFORE === '1') return

    await tap('phone-stars-entry')
    const rows = at('phone-star-row')
    await expect(rows).toHaveCount(3)
    expect(await rows.evaluateAll((all) => all.map((row) => [row.getAttribute('data-star-id'), row.getAttribute('data-closed')]))).toEqual([['st-open', null], ['st-mine', 'true'], ['st-long', 'true']])
    await expect(at('phone-stars-left-out')).toHaveText('Only on the Mac: 3 starred messages of sessions that this phone does not list.')
    await expect(at('phone-stars-panel')).not.toContainText('only on the Mac: ')
    await expect(at('phone-star-note')).toHaveText('다음 주 회의에서 다시 확인')
    for (const row of await rows.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))) {
        expect(row.height).toBeGreaterThanOrEqual(44)
        expect(row.x + row.width).toBeLessThanOrEqual(SIZE.width)
    }
    await shot(phone, '2-list')

    // a closed session's words: whole, inside the screen, and nothing to change them with
    await tap('phone-star-row', 2)
    await expect(at('phone-star-text')).toHaveAttribute('data-whole', 'true')
    expect(await at('phone-star-text').textContent()).toBe(LONG)
    await expect(at('phone-star-closed-note')).toBeVisible()
    await expect(at('phone-star-open')).toHaveCount(0)
    const sheet = (await at('phone-star-sheet').boundingBox())!
    expect(sheet.y).toBeGreaterThanOrEqual(0)
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(SIZE.height)
    expect(await at('phone-star-sheet').locator('button').allTextContents()).toEqual(['Copy text', 'Close'])
    for (const button of await at('phone-star-sheet').locator('button').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height))) expect(button).toBeGreaterThanOrEqual(44)
    await shot(phone, '3-kept-long')
    await tap('phone-star-close')
    await expect(at('phone-star-sheet')).toHaveCount(0)
    await tap('phone-star-row', 1)
    await expect(at('phone-star-text')).toHaveText('쿠폰은 회원 할인을 먼저 빼고 나서 적용하는 걸로 하자')
    await shot(phone, '4-kept-note')
    await phone.goBack()
    await expect(at('phone-star-sheet')).toHaveCount(0)
    await expect(rows).toHaveCount(3)

    // an open session's: its Chat, and Back to the star, the list, the sessions
    await tap('phone-star-row', 0)
    await expect(at('phone-star-text')).toHaveAttribute('data-whole', 'true')
    await shot(phone, '5-open-session')
    await tap('phone-star-open')
    await expect(at('phone-stars-panel')).toHaveCount(0)
    await expect.poll(() => new URL(phone.url()).searchParams.get('session')).toBe(OPEN)
    await phone.goBack()
    await expect(at('phone-star-sheet')).toBeVisible()
    await phone.goBack()
    await expect(at('phone-star-sheet')).toHaveCount(0)
    await expect(rows).toHaveCount(3)
    await tap('phone-stars-close')
    await expect(at('phone-stars-panel')).toHaveCount(0)

    // a view-only phone reads the same
    await page.locator('[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-phone').click()
    await page.getByTestId('phone-pair-watch').click()
    const code = (await page.getByTestId('phone-pair-code-mac').textContent())!.replace(/\D/g, '')
    await page.keyboard.press('Escape')
    const { phone: watch, tap: tapWatch } = await openPhone(app, `${base}/`, 't1601-watch', '')
    await watch.getByTestId('phone-pair-code').fill(code)
    await watch.getByTestId('phone-pair-submit').click()
    await expect(watch.getByTestId('phone-session-row').first()).toBeVisible({ timeout: 20_000 })
    await tapWatch('phone-list-more')
    await tapWatch('phone-stars-entry')
    await expect(watch.getByTestId('phone-star-row')).toHaveCount(3)
    await tapWatch('phone-star-row', 2)
    await expect(watch.getByTestId('phone-star-text')).toHaveAttribute('data-whole', 'true')
    expect(await watch.getByTestId('phone-star-text').textContent()).toBe(LONG)

    // neither can change one, whatever it sends
    const kept = fs.readFileSync(starFile, 'utf8')
    for (const on of [phone, watch]) {
        const statuses = await on.evaluate(async () => Promise.all(['POST', 'PATCH', 'DELETE'].flatMap((method) => ['', '/st-mine'].map((route) => fetch(`/api/phone/stars${route}`, { method, body: '{}' }).then((answer) => answer.status)))))
        expect(statuses).toEqual(statuses.map(() => 403))
    }
    expect(fs.readFileSync(starFile, 'utf8')).toBe(kept)

    // taken off on the Mac: gone from the list, and what is being read goes too
    await page.evaluate(() => window.api.unstarMessage('st-long'))
    await expect(watch.locator('[data-star-id="st-long"]')).toHaveCount(0, { timeout: 15_000 })
    await expect(watch.getByTestId('phone-star-text')).toHaveText('', { timeout: 15_000 })
    await tapWatch('phone-star-close')

    // hidden on the Mac while its words are on screen: they go, and stay gone
    await tapWatch('phone-star-row', 0)
    await expect(watch.getByTestId('phone-star-text')).toContainText('payment_id')
    await expect(watch.getByTestId('phone-star-text')).toHaveAttribute('data-whole', 'true')
    await page.evaluate((id) => window.api.setSessionsPutAway([id], id), OPEN)
    await expect(watch.getByTestId('phone-star-problem')).toHaveText('This phone is not given this message any more.', { timeout: 15_000 })
    await expect(watch.getByTestId('phone-star-sheet')).not.toContainText(/payment_id|결제 오류/)
    await expect(watch.getByTestId('phone-star-copy')).toBeDisabled()
    await expect(watch.locator('[data-star-id="st-open"]')).toHaveCount(0)
    await tapWatch('phone-star-close')

    // shown again, then closed: given, on the record the app made as it closed
    await page.evaluate((id) => window.api.setSessionsPutAway([id], null), OPEN)
    await expect(watch.locator('[data-star-id="st-open"]:not([data-closed])')).toHaveCount(1, { timeout: 15_000 })
    await page.evaluate(([workspace, id]) => window.api.removeSession(workspace, id), ['w-shop', OPEN] as const)
    await expect(watch.locator('[data-star-id="st-open"][data-closed]')).toHaveCount(1, { timeout: 15_000 })
    expect((JSON.parse(fs.readFileSync(starFile, 'utf8')) as { stars: StoredStar[] }).stars.find((kept) => kept.id === 'st-open')).toMatchObject({ workspaceId: 'w-shop', listedWhenClosed: true })
    await page.evaluate(() => window.api.unstarMessage('st-open'))
    for (const id of ['st-mine', 'st-play', 'st-mini', 'st-before']) await page.evaluate((star) => window.api.unstarMessage(star), id)
    await expect(watch.getByTestId('phone-stars-empty')).toBeVisible({ timeout: 15_000 })
    await shot(watch, '6-empty')
})

const SAID = ['which order?', 'Member first, then the coupon.', 'the other way round', 'Changed: the coupon goes first now.']

test('T1601 a star moved in the app is read where it is now, and an end that waits counts the list as End was pressed', async () => {
    test.setTimeout(150_000)
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1601-')))
    const [shop, play] = ['shop-web', 'play'].map((name) => path.join(home, name))
    for (const dir of [shop, play]) fs.mkdirSync(dir)
    const claudeDir = path.join(home, 'claude')
    const session = (id: string, name: string, cwd: string) => ({
        id, name, cliSessionId: conversation(id), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin', name), writeClaude(claudeDir, cwd, conversation(id), SAID))
    })
    const inPlay: StoredStar = {
        id: 'st-play', starredAt: Date.now() - HOUR, agent: 'claude', conversationId: conversation(PLAY), role: 'assistant', turnTs: null, turnIndex: 1, words: { hash: 1, length: 1 },
        saidAt: null, preview: 'said in the playground', text: 'said in the playground', sessionId: PLAY, sessionName: 'play', workspaceName: 'Playground', workspaceId: 'w-play', cwd: play
    }
    ctx = await launchAppWithWorkspaces([
        { id: 'w-shop', name: 'shop-web', path: shop, sessions: [session(OPEN, 'rules', shop)] },
        { id: 'w-play', name: 'Playground', path: play, isPlayground: true, sessions: [session(PLAY, 'play', play)] }
    ], {
        settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false, showPlayground: false, undoSessionEnd: true },
        userDataFiles: { 'starred-messages.json': JSON.stringify({ version: 1, stars: [inPlay] }) },
        env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'clim'), CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: tailscale(home), CLIMANAGER_TEST_UNDO_END_MS: '15000' }
    })
    const { app, page, userDataDir } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    await chooseSidebarView(page, 'list')
    await showChat(page, OPEN)
    await starOf(page, 'Member first').click()

    const base = `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}`
    const { phone, tap } = await openPhone(app, `${base}/`, 't1601-moved', OWNER)
    const row = phone.getByTestId('phone-star-row')
    await expect(phone.getByTestId('phone-session-row').first()).toBeVisible({ timeout: 20_000 })
    await tap('phone-list-more')
    await tap('phone-stars-entry')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText(SAID[1])
    await tap('phone-star-row')
    await expect(phone.getByTestId('phone-star-text')).toHaveText(SAID[1])

    // moved with the list's own button, while the phone reads it
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(macRows(page).first()).toContainText(SAID[1])
    await macRows(page).first().hover()
    await page.getByTestId('sidebar-starred-latest').first().click()
    await expect(page.getByTestId('sidebar-starred-move')).toContainText('Moved to the latest')
    await expect(phone.getByTestId('phone-star-text')).toHaveText(SAID[3], { timeout: 15_000 })
    await tap('phone-star-close')
    await expect(row).toContainText(SAID[3])
    await page.getByTestId('sidebar-starred-undo-move').click()
    await expect(row).toContainText(SAID[1], { timeout: 15_000 })

    const waiting = (): number => (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).endedSessions ?? []).length
    const noted = (): Array<[string, boolean]> => (JSON.parse(fs.readFileSync(path.join(userDataDir, 'starred-messages.json'), 'utf8')) as { stars: StoredStar[] }).stars.map((star) => [star.conversationId, star.listedWhenClosed === true])
    // ended while Show Playground is off, which goes on as the end waits; and one that the phone's list has
    expect(await page.evaluate(([workspace, id]) => window.api.endSessionWithUndo(workspace, id), ['w-play', PLAY] as const)).toBe(true)
    expect(await page.evaluate(([workspace, id]) => window.api.endSessionWithUndo(workspace, id), ['w-shop', OPEN] as const)).toBe(true)
    await page.evaluate(async () => window.api.saveSettings({ ...(await window.api.getSettings()), showPlayground: true }))
    expect(waiting()).toBe(2)
    await expect(row, 'neither is in a list as it waits').toHaveCount(0, { timeout: 12_000 })
    await expect.poll(waiting, { timeout: 40_000 }).toBe(0)
    await expect(row).toHaveCount(1, { timeout: 15_000 })
    await expect(row).toHaveAttribute('data-closed', 'true')
    await expect(row).toContainText(SAID[1])
    expect(noted().sort()).toEqual([[conversation(OPEN), true], [conversation(PLAY), false]].sort())
    await expect(phone.getByTestId('phone-stars-left-out')).toContainText('1 starred message')
    expect(await phone.evaluate(() => fetch('/api/phone/stars/st-play').then((answer) => answer.status))).toBe(404)
})
