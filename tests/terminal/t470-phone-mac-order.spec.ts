import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

const OWNER = 'owner-t470@example.com'

async function openPhone(
    hostApp: ElectronApplication,
    url: string,
    partition: string,
    ownerHeader: string | null
): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = hostApp.waitForEvent('window')
    await hostApp.evaluate(
        ({ BrowserWindow, session }, o) => {
            const jar = session.fromPartition(o.partition)
            const login = o.ownerHeader
            if (login) {
                jar.webRequest.onBeforeSendHeaders((details, callback) => {
                    callback({
                        requestHeaders: {
                            ...details.requestHeaders,
                            'Tailscale-User-Login': login,
                            'X-Forwarded-For': '100.101.102.103'
                        }
                    })
                })
            }
            const win = new BrowserWindow({
                width: 390,
                height: 844,
                useContentSize: true,
                show: false,
                webPreferences: { partition: o.partition, backgroundThrottling: false }
            })
            void win.loadURL(o.url)
        },
        { url, partition, ownerHeader }
    )
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 3,
        mobile: true,
        screenOrientation: { type: 'portraitPrimary', angle: 0 }
    })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

test.describe('T470 phone Mac order two-app failover and cross-origin measurements', () => {
    const apps: LaunchResult[] = []
    const temps: string[] = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }

    test.afterEach(async () => {
        for (const ctx of apps.splice(0)) {
            const closed = await Promise.race([
                closeApp(ctx).then(() => true, () => false),
                new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 15_000))
            ])
            if (!closed) {
                try {
                    ctx.app.process().kill('SIGKILL')
                } catch {
                    // already exited
                }
                fs.rmSync(ctx.userDataDir, { recursive: true, force: true })
            }
        }
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('Settings Mac order default & edit, live banner failover, SW offline failover, and per-origin cookies/push', async () => {
        test.setTimeout(240_000)
        const home = temp('climanager-t470-')

        const tsMini = path.join(home, 'ts-mini.json')
        fs.writeFileSync(
            tsMini,
            JSON.stringify({
                BackendState: 'Running',
                Self: { UserID: 42, HostName: 'Mac mini', DNSName: 'macmini-1.taile83671.ts.net.', OS: 'macOS', Online: true },
                User: { '42': { LoginName: OWNER } },
                Peer: {
                    p1: { UserID: 42, HostName: 'MacBook Pro', DNSName: 'macbook-pro.taile83671.ts.net.', OS: 'macOS', Online: true }
                }
            })
        )

        const tsMacBook = path.join(home, 'ts-macbook.json')
        fs.writeFileSync(
            tsMacBook,
            JSON.stringify({
                BackendState: 'Running',
                Self: { UserID: 42, HostName: 'MacBook Pro', DNSName: 'macbook-pro.taile83671.ts.net.', OS: 'macOS', Online: true },
                User: { '42': { LoginName: OWNER }, '99': { LoginName: 'teammate@example.com' } },
                Peer: {
                    p1: { UserID: 42, HostName: 'Mac mini', DNSName: 'macmini-1.taile83671.ts.net.', OS: 'macOS', Online: true },
                    p2: { UserID: 99, HostName: 'Teammate Mac', DNSName: 'teammate.taile83671.ts.net.', OS: 'macOS', Online: true },
                    p3: { UserID: 42, HostName: 'My iPhone', DNSName: 'iphone.taile83671.ts.net.', OS: 'iOS', Online: true }
                }
            })
        )

        // Launch App B ("Mac mini") first so it hosts the phone BrowserWindows even after App A shuts down
        const mini = await launchAppWithWorkspaces(
            [{ id: 'ws-mini', name: 'Mini project', path: temp('climanager-t470-wsb-'), sessions: [{ id: 'mini-sess-1', name: 'Mini Session' }] }],
            {
                settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
                env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: tsMini, CLIMANAGER_HOME: path.join(home, 'clim-b') }
            }
        )
        apps.push(mini)
        await expect.poll(() => mini.page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
        const portB = (await mini.page.evaluate(() => window.api.getPhoneState())).port!
        const urlB = `http://localhost:${portB}/`

        // Launch App A ("MacBook Pro")
        const macbook = await launchAppWithWorkspaces(
            [{ id: 'ws-mac', name: 'MacBook project', path: temp('climanager-t470-wsa-'), sessions: [{ id: 'mac-sess-1', name: 'MacBook Session' }] }],
            {
                settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
                env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: tsMacBook, CLIMANAGER_HOME: path.join(home, 'clim-a') }
            }
        )
        apps.push(macbook)
        await resizeMainWindow(macbook.app, 1280, 800)
        await expect.poll(() => macbook.page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
        const portA = (await macbook.page.evaluate(() => window.api.getPhoneState())).port!
        const urlA = `http://127.0.0.1:${portA}/`

        // 1. Settings › Phone «Mac order»: default shows only this Mac + same-user macOS peer (excludes teammate & iOS)
        await macbook.page.locator('button[title^="Settings"]').first().click()
        await macbook.page.getByTestId('settings-category-phone').click()
        const orderSection = macbook.page.getByTestId('phone-mac-order')
        await expect(orderSection).toBeVisible({ timeout: 10_000 })
        await expect(orderSection.locator('[data-preview-mark]')).toHaveCount(1)
        const rows = orderSection.getByTestId('phone-mac-row')
        await expect(rows).toHaveCount(2)
        await expect(rows.nth(0).getByTestId('phone-mac-name')).toHaveText('MacBook Pro')
        await expect(rows.nth(1).getByTestId('phone-mac-name')).toHaveText('Mac mini')

        // Reorder + toggle persists to config.json
        await rows.nth(1).getByTestId('phone-mac-up').click()
        await expect(rows.nth(0).getByTestId('phone-mac-name')).toHaveText('Mac mini')
        await rows.nth(0).getByTestId('phone-mac-toggle').click()
        await expect(rows.nth(0)).toHaveAttribute('data-mac-enabled', 'false')
        await expect
            .poll(() => JSON.parse(fs.readFileSync(path.join(macbook.userDataDir, 'config.json'), 'utf8')).settings?.phone?.macOrder?.[0] ?? null)
            .toMatchObject({ url: 'https://macmini-1.taile83671.ts.net/', enabled: false })

        // Close Settings and configure App A's macOrder: [App A, unreachable Mac, App B] (distinct origins: 127.0.0.1 vs localhost)
        await macbook.page.keyboard.press('Escape')
        const deadUrl = 'http://127.0.0.1:1/'
        await macbook.page.evaluate(
            (entries) => window.api.setPhoneMacOrder(entries),
            [
                { name: 'MacBook Pro', url: urlA, enabled: true },
                { name: 'Sleeping Mac', url: deadUrl, enabled: true },
                { name: 'Mac mini', url: urlB, enabled: true }
            ]
        )

        // 2. Measure per-origin pairing cookie & VAPID keys on a paired device (no Tailscale owner headers)
        const pairingState = await macbook.page.evaluate(() => window.api.startPhonePairing('drive'))
        const code = pairingState.pairing!.code
        const pairedPartition = 'persist:t470-paired'
        const { phone: pairedPhone } = await openPhone(mini.app, urlA, pairedPartition, null)
        await expect(pairedPhone.getByTestId('phone-pair-code')).toBeVisible({ timeout: 15_000 })
        await pairedPhone.getByTestId('phone-pair-code').fill(code)
        await pairedPhone.getByTestId('phone-pair-submit').click()
        await expect(pairedPhone.locator('[data-testid="phone-session-row"][data-session-id="mac-sess-1"]')).toBeVisible({ timeout: 15_000 })

        const cookiesOnA = await mini.app.evaluate(
            async ({ session }, o) => (await session.fromPartition(o.partition).cookies.get({ url: o.url })).map((c) => c.name),
            { partition: pairedPartition, url: urlA }
        )
        const cookiesOnB = await mini.app.evaluate(
            async ({ session }, o) => (await session.fromPartition(o.partition).cookies.get({ url: o.url })).map((c) => c.name),
            { partition: pairedPartition, url: urlB }
        )
        expect(cookiesOnA).toContain('climanager_phone')
        expect(cookiesOnB).toEqual([])

        // Paired device landing on App B gets pairing_required (cookie is per-origin, devices.json is per-Mac)
        await pairedPhone.goto(urlB)
        await expect(pairedPhone.getByTestId('phone-pair-code')).toBeVisible({ timeout: 15_000 })
        const pairedMeOnB = await pairedPhone.evaluate(async () => (await fetch('/api/phone/me')).json())
        expect(pairedMeOnB).toEqual({ access: 'none', reason: 'pairing_required' })
        await pairedPhone.close()

        // 3. Owner phone (Tailscale headers) opens App A, caches SW + mac list, then App A shuts down
        const ownerPartition = 'persist:t470-owner'
        const { phone, cdp } = await openPhone(mini.app, urlA, ownerPartition, OWNER)
        await expect(phone.locator('[data-testid="phone-session-row"][data-session-id="mac-sess-1"]')).toBeVisible({ timeout: 15_000 })

        // Verify /me mac list stored in localStorage and SW activated + controlling this page before shutting App A down
        await expect
            .poll(
                () =>
                    phone.evaluate(async () => {
                        const reg = await navigator.serviceWorker.ready
                        return Boolean(reg.active?.state === 'activated' && navigator.serviceWorker.controller)
                    }),
                { timeout: 15_000 }
            )
            .toBe(true)

        const originAState = await phone.evaluate(async () => {
            const me = await (await fetch('/api/phone/me')).json()
            const reg = await navigator.serviceWorker.ready
            const sub = await reg.pushManager.getSubscription()
            const cacheKeys = await caches.keys()
            const offlineCached = Boolean(await caches.match('/phone/offline.html')) && Boolean(await caches.match('/phone/offline.js'))
            const stored = window.localStorage.getItem('climanager-phone-macs')
            return {
                macName: me.macName,
                macs: me.macs,
                vapidKey: me.push?.publicKey ?? null,
                swScope: reg.scope,
                swState: reg.active?.state ?? null,
                hasController: Boolean(navigator.serviceWorker.controller),
                pushSub: sub,
                cacheKeys,
                offlineCached,
                stored: stored ? JSON.parse(stored) : null
            }
        })
        expect(originAState.macName).toBe('MacBook Pro')
        expect(originAState.stored.macs.some((m: { url: string }) => m.url === urlB)).toBe(true)
        expect(originAState.swScope).toBe(urlA)
        expect(originAState.swState).toBe('activated')
        expect(originAState.hasController).toBe(true)
        expect(originAState.offlineCached).toBe(true)
        expect(originAState.cacheKeys).toContain('climanager-phone-v1')
        expect(originAState.vapidKey).not.toBeNull()
        expect(originAState.pushSub).toBeNull()

        // Open a session on the narrow 390px phone so the drawer closes (banner must still appear on the session screen)
        await tap(cdp, phone, '[data-testid="phone-session-row"][data-session-id="mac-sess-1"]')
        await expect(phone.getByTestId('phone-session')).toBeVisible({ timeout: 15_000 })

        // control: while App A answers there is no banner
        await phone.waitForTimeout(1_500)
        await expect(phone.getByTestId('phone-mac-fallback-banner')).toHaveCount(0)

        // Shut down App A completely (simulating MacBook power off)
        await closeApp(macbook)
        apps.splice(apps.indexOf(macbook), 1)
        // App A really refuses now (connection refused — not tailscale serve's 502, which only the unit test covers)
        await expect(fetch(urlA).then(() => 'answered', () => 'refused')).resolves.toBe('refused')

        // (a) Page already open on App A (inside session, drawer closed): skips Dead Mac -> banner offers Mac mini -> tap lands on App B
        const banner = phone.getByTestId('phone-mac-fallback-banner')
        await expect(banner).toBeVisible({ timeout: 20_000 })
        await expect(banner).toContainText("MacBook Pro doesn't answer")
        await expect(phone.getByTestId('phone-open-next-mac')).toHaveText('Open Mac mini')
        await tap(cdp, phone, '[data-testid="phone-open-next-mac"]')
        await expect(phone.locator('[data-testid="phone-session-row"][data-session-id="mini-sess-1"]')).toBeVisible({ timeout: 20_000 })
        expect(phone.url()).toBe(`${urlB}?session=mac-sess-1&view=terminal`)

        // Measure per-origin push & VAPID key on origin B
        const originBState = await phone.evaluate(async () => {
            const me = await (await fetch('/api/phone/me')).json()
            const reg = await navigator.serviceWorker.ready
            const sub = await reg.pushManager.getSubscription()
            return {
                via: me.via,
                vapidKey: me.push?.publicKey ?? null,
                swScope: reg.scope,
                pushSub: sub
            }
        })
        expect(originBState.via).toBe('tailscale')
        expect(originBState.swScope).toBe(urlB)
        expect(originBState.vapidKey).not.toBeNull()
        expect(originBState.vapidKey).not.toBe(originAState.vapidKey)
        expect(originBState.pushSub).toBeNull()

        // (b) Cold open of App A's URL while App A is STILL dead: SW offline page probes and redirects to App B
        await phone.goto(urlA)
        await expect.poll(() => phone.url(), { timeout: 20_000 }).toBe(urlB)
        await expect(phone.locator('[data-testid="phone-session-row"][data-session-id="mini-sess-1"]')).toBeVisible({ timeout: 20_000 })

        await phone.close()
    })
})
