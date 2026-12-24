import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { sandbox } from './fixtures/fake-ssh-host'
import { controlApi } from './fixtures/two-macs'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T1034 — two real apps, June (whose phone page is open) and the MacBook: what a MacBook session asks is in the phone's
 * inbox with that Mac's name; read here is read there; a tap opens the session on the MacBook's own phone page, or says
 * why not once that Mac is off June's Mac order. Fails on the code before: the phone has no inbox.
 * T1034_SHOTS=<dir> saves captures.
 */
const OWNER = 'owner-t1034@example.com'
const LEAD = '10340000-0000-4000-8000-000000000001'
const REFUSAL = JSON.stringify({ t: 'hello', ok: false, protocol: 3, pid: 0, generation: '', error: 'daemon-too-old' })
const SIZE = { width: 344, height: 746 }

async function freePort(): Promise<number> {
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo
    await new Promise((resolve) => server.close(resolve))
    return port
}

test('T1034 another Mac\'s request on the phone', async () => {
    test.setTimeout(200_000)
    const apps: LaunchResult[] = []
    const box = sandbox({ tmux: false, apiForward: true })
    const temps = [box.root]
    const temp = (name: string): string => {
        temps.push(fs.mkdtempSync(path.join(os.tmpdir(), `climanager-t1034-${name}-`)))
        return temps.at(-1)!
    }
    const launch = async (name: string, home: string, sessions: Array<Record<string, unknown>>, settings: Record<string, unknown>, env: Record<string, string>, config: Record<string, unknown> = {}): Promise<LaunchResult> => {
        const status = path.join(temp('ts'), 'status.json')
        fs.writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, HostName: name, DNSName: `${name.toLowerCase()}.tail1234.ts.net.`, OS: 'macOS', Online: true }, User: { '42': { LoginName: OWNER } } }))
        const folder = temp('ws')
        const app = await launchAppWithWorkspaces([{ id: `ws-${name}`, name: '작업실', path: folder, sessions: [] }], {
            settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false, ...settings },
            env: { HOME: home, CLIMANAGER_HOME: path.join(home, '.climanager'), CLIMANAGER_TEST_MAC_NAME: name, CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '1000', CLIMANAGER_PHONE_TAILSCALE_STATUS: status, ...env },
            config: { workspaces: [{ id: `ws-${name}`, name: '작업실', path: folder, createdAt: 1, sessions: sessions.map((s) => ({ cwd: folder, type: 'regular', createdAt: 1, ...s })) }], ...config }
        })
        apps.push(app)
        return app
    }
    try {
        const [bookPort, junePort] = [await freePort(), await freePort()]
        const bookPhone = `http://localhost:${bookPort}/`
        const juneHome = temp('june')
        const [june] = await Promise.all([
            launch('June', juneHome, [{ id: 's-june', name: 'june 메모' }], { phone: { enabled: true, port: junePort, macOrder: [{ url: bookPhone, name: 'MacBook', enabled: true }] } },
                { CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_TEST_REMOTE_BRIDGE: `printf '%s\\n' '${REFUSAL}'; sleep 1` },
                { remoteHosts: [{ id: 'h-book', name: 'MacBook', target: 'macbook', enabled: true, runsCliManager: true, createdAt: 1 }] }),
            launch('MacBook', box.home, [{ id: LEAD, name: '이벤트 팀장', role: 'lead' }], { phone: { enabled: true, port: bookPort } }, { CLIMANAGER_TEST_PHONE_URL: bookPhone })
        ])
        const book = await controlApi(path.join(box.home, '.climanager'))
        expect((await book('POST', '/v1/inbox', { sessionId: LEAD, kind: 'login', text: '네이버 로그인이 필요합니다', url: 'https://nid.naver.com/' })).status).toBeLessThan(300)
        const review = (await book('POST', '/v1/inbox', { sessionId: LEAD, kind: 'review', text: '신청 결과를 봐 주세요' })).json.request.id as string

        const opened = june.app.waitForEvent('window')
        await june.app.evaluate(({ BrowserWindow, session }, o) => {
            session.fromPartition('t1034').webRequest.onBeforeSendHeaders((details, callback) =>
                callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
            const win = new BrowserWindow({ ...o.size, useContentSize: true, show: false, webPreferences: { partition: 't1034', backgroundThrottling: false } })
            void win.loadURL(o.url)
        }, { url: `http://127.0.0.1:${junePort}/`, owner: OWNER, size: SIZE })
        const phone: Page = await opened
        await phone.waitForLoadState('domcontentloaded')
        const id = (name: string) => `[data-testid="${name}"]`
        const shot = async (name: string): Promise<void> => {
            if (!process.env.T1034_SHOTS) return
            fs.mkdirSync(process.env.T1034_SHOTS, { recursive: true })
            await phone.waitForTimeout(300)
            await phone.screenshot({ path: path.join(process.env.T1034_SHOTS, `after-${name}-light.png`) })
        }
        await expect(phone.locator(id('phone-inbox-badge'))).toHaveText('2', { timeout: 40_000 })
        await phone.locator(id('phone-inbox-button')).click()
        const row = phone.locator(`[data-request-id="${review}"]`)
        await expect(row).toContainText('이벤트 팀장')
        await expect(row.locator(id('phone-inbox-mac'))).toHaveText('MacBook')

        // read here is read there
        await phone.locator(`[data-kind="login"] ${id('phone-inbox-mark-read')}`).click()
        await expect(phone.locator(id('phone-inbox-read-toggle'))).toHaveText('Read (1)')
        await expect.poll(async () => (await book('GET', '/v1/inbox?unread=1')).json.unreadCount, { timeout: 30_000 }).toBe(1)

        // off the Mac order: the row says so and nothing is opened
        await june.page.evaluate((url) => window.api.setPhoneMacOrder([{ url, name: 'MacBook', enabled: false }]), bookPhone)
        await phone.waitForTimeout(5_000)
        await row.locator(id('phone-inbox-open')).click()
        await expect(row.locator(id('phone-inbox-said'))).toHaveText("MacBook is not in this Mac's Mac order (Settings › Phone).")
        await shot('other-mac')
        await june.page.evaluate((url) => window.api.setPhoneMacOrder([{ url, name: 'MacBook', enabled: true }]), bookPhone)
        await phone.waitForTimeout(5_000)
        await row.locator(id('phone-inbox-open')).click()
        await row.locator(id('phone-inbox-open')).click()
        await expect.poll(() => phone.url(), { timeout: 15_000 }).toBe(`${bookPhone}?session=${LEAD}&view=chat`)
        await expect(phone.getByText('이벤트 팀장').first()).toBeVisible({ timeout: 20_000 })
        expect((await book('GET', '/v1/inbox?unread=1')).json.unreadCount, 'opened is not read').toBe(1)
    } finally {
        await Promise.all(apps.map((app) => closeApp(app).catch(() => undefined)))
        for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
})
