import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { rowsStandStill } from './fixtures/phone-rows'
import { closeApp, fakeAgentShell, REPO_ROOT, writeToTerminal, launchAppWithWorkspaces, type LaunchResult, resizeMainWindow } from './helpers'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import { endWarning } from '../../src/renderer/src/phone/PhoneEndSheet'
import http from 'http'

/**
 * T165 — f683eafe round 2 (person, 11-23: 「나는 넣었으면 좋겠고」): the phone's row ⋯ menu ends a session.
 *
 *  Unit (a real PhoneServer, devices paired in a temp folder): POST /api/phone/end/<id> — a view-only
 *  device 403 (nothing ended), no cookie or a revoked device 401, an unknown or broken id 404, a drive
 *  device 200 and the Mac's close is called once.
 *  App (CDP touch 390×844, scale 3, let in as the Mac's owner): ⋯ → End session → a sheet with the
 *  session's name, Cancel focused; Cancel keeps it; End closes it on the Mac the way the sidebar and the
 *  Control API do — gone from the Mac sidebar, config.json and its relations, and from the phone's list.
 *
 * T165_SHOTS=<dir> + T165_LABEL save captures before the checks (the old build's «before»).
 */

const LABEL = process.env.T165_LABEL ?? 'run'
const OWNER = 'owner-t165@example.com'
const ENDED = 't165-ended-0-4000-8000-000000000001'
const KEPT = 't165-kept-00-4000-8000-000000000002'
const VIEWED = 't165-viewed-4000-8000-000000000003'
const GONE = 't165-gone-00-4000-8000-000000000004'

test.describe('T165 phone server: POST /api/phone/end/<id>', () => {
    let server: PhoneServer
    let base = ''
    let devices: PhoneDevices
    const ended: string[] = []
    const endedBy: string[] = []
    const pairAs = (role: 'drive' | 'watch', label: string): { cookie: string; id: string } => {
        const { code } = devices.startPairing(role)
        const paired = devices.pair(code, label)
        if ('error' in paired) throw new Error(paired.error)
        return { cookie: `climanager_phone=${paired.token}`, id: paired.device.id }
    }
    const end = (id: string, cookie?: string, body: object = {}) =>
        fetch(`${base}/api/phone/end/${id}`, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), origin: base, 'content-type': 'application/json' }, body: JSON.stringify(body) })

    test.beforeAll(async () => {
        const data = fs.mkdtempSync(path.join(os.tmpdir(), 't165-server-'))
        devices = new PhoneDevices(path.join(data, 'devices.json'))
        server = new PhoneServer({
            devices,
            push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined } as never,
            tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null } as never,
            staticDir: data,
            onStateChange: () => undefined,
            statusPoller: { start: () => undefined, stop: () => undefined },
            listSessions: () => ({ sessions: [] }) as never,
            sessionExists: (id: string) => id === 's1' || id === 'unread',
            conversation: {} as never,
            saveAttachment: () => ({ status: 'attached', path: '/tmp/x' }) as never,
            maskLine: (text: string) => text,
            recordPhoneInput: () => undefined,
            terminals: {} as never,
            subscribeConversation: () => () => undefined,
            endLoss: async (id: string) => {
                if (id === 'unread') return { draft: 'unread', queued: true }
                return id === 's1' ? { draft: true, queued: true } : null
            },
            endSession: (id: string, by: string) => {
                if (id !== 's1' && id !== 'unread') return false
                ended.push(id)
                endedBy.push(by)
                return true
            }
        } as never)
        const state = await server.apply({ enabled: true, port: 0 } as never)
        base = `http://127.0.0.1:${state.port}`
    })
    test.afterAll(() => server.stop())

    test('view-only 403, no cookie or revoked 401, unknown 404, drive ends it once', async () => {
        const watch = pairAs('watch', 'Watcher')
        const watchRes = await end('s1', watch.cookie)
        expect(watchRes.status).toBe(403)
        expect(((await watchRes.json()) as { error: string }).error).toBe('view_only')

        expect((await end('s1')).status).toBe(401)
        const gone = pairAs('drive', 'Lost phone')
        devices.revoke(gone.id)
        expect((await end('s1', gone.cookie)).status).toBe(401)

        const drive = pairAs('drive', 'Phone')
        expect((await end('nope', drive.cookie)).status).toBe(404)
        expect((await end('%E0%A4', drive.cookie)).status).toBe(404)
        // another site's page may not end anything
        const foreign = await fetch(`${base}/api/phone/end/s1`, { method: 'POST', headers: { cookie: drive.cookie, origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' })
        expect(foreign.status).toBe(403)
        expect(ended).toEqual([])

        const ok = await end('s1', drive.cookie)
        expect(ok.status).toBe(200)
        expect(await ok.json()).toEqual({ status: 'ended' })
        expect(ended).toEqual(['s1'])
        expect(endedBy).toEqual(['Phone'])
    })

    test('T2199 only the reported loss is confirmed, and older pages can still end', async () => {
        const phone = pairAs('drive', 'T2199 phone')
        const before = ended.length
        const check = await end('s1', phone.cookie, { confirmedLoss: null })
        expect(check.status).toBe(409)
        const loss = await check.json()
        expect(loss.message).toMatch(/draft.*queued/)
        expect((await end('s1', phone.cookie, { confirmedLoss: 'end_loss_draft' })).status).toBe(409)
        expect(ended).toHaveLength(before)
        expect((await end('s1', phone.cookie, { confirmedLoss: loss.error })).status).toBe(200)
        expect((await end('s1', phone.cookie)).status).toBe(200)
        expect(ended).toHaveLength(before + 2)
    })

    test('T2199 an unchecked terminal screen is explained alongside queued Chat messages', async () => {
        const phone = pairAs('drive', 'T2199 unchecked screen')
        const reply = await end('unread', phone.cookie, { confirmedLoss: 'end_loss_queue' })
        expect(reply.status).toBe(409)
        expect(await reply.json()).toEqual({
            error: 'end_loss_draft_queue',
            message: 'The Mac couldn’t check the terminal screen. Ending may discard queued Chat messages.'
        })
        expect((await end('unread', phone.cookie, { confirmedLoss: 'end_loss_draft_queue' })).status).toBe(200)
    })

    test('a device disconnected while its request is still sending the body ends nothing (401)', async () => {
        const device = pairAs('drive', 'Slow phone')
        const before = ended.length
        const port = Number(new URL(base).port)
        const body = JSON.stringify({ pad: 'x'.repeat(64) })
        const result = await new Promise<{ status: number }>((resolve, reject) => {
            const req = http.request(
                { host: '127.0.0.1', port, path: '/api/phone/end/s1', method: 'POST', headers: { cookie: device.cookie, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), origin: base } },
                (res) => {
                    res.resume()
                    res.on('end', () => resolve({ status: res.statusCode ?? 0 }))
                }
            )
            req.on('error', reject)
            const half = Math.floor(body.length / 2)
            req.write(body.slice(0, half))
            // the headers were judged when they arrived; the revoke comes while the rest is on its way
            setTimeout(() => {
                devices.revoke(device.id)
                setTimeout(() => req.end(body.slice(half)), 100)
            }, 200)
        })
        expect(result.status).toBe(401)
        expect(ended.length).toBe(before)
    })
})

test('T165 the sheet says what ending interrupts, from the list state', () => {
    expect(endWarning({ agent: 'claude', state: 'working' })).toBe('Claude is still working — it will be stopped.')
    expect(endWarning({ agent: 'codex', state: 'working' })).toBe('Codex is still working — it will be stopped.')
    expect(endWarning({ agent: null, state: 'working' })).toBe('Something is still running — it will be stopped.')
    expect(endWarning({ agent: 'claude', state: 'waiting' })).toBe('Claude is waiting for your answer — ending drops the question.')
    for (const state of ['idle', 'stopped', 'exited'] as const) expect(endWarning({ agent: 'claude', state })).toBeNull()
})

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T165_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `r2-${LABEL}-${name}.png`) })
}

/** a 390×844 touch phone let in as `tailscale serve` lets the Mac's owner in */
async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't165-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

/** a short CDP touch on the middle of the element — a finger, not a mouse */
async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

const storedIds = (userDataDir: string): string[] =>
    (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces as Array<{ sessions: Array<{ id: string }> }>)
        .flatMap((w) => w.sessions.map((s) => s.id))
const storedRelations = (userDataDir: string): Array<{ from: string; to: string }> =>
    JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).sessionRelations ?? []

test('T165 app: ⋯ → End session → a sheet; Cancel keeps it, End closes it on the Mac', async () => {
    test.setTimeout(120_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t165-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project, { recursive: true })
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'ws-t165', name: 'T165 project', path: project, sessions: [{ id: ENDED, name: 'T165 to end' }, { id: KEPT, name: 'T165 kept' }, { id: VIEWED, name: 'T165 viewed' }, { id: GONE, name: 'T165 gone' }] }],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            config: { sessionRelations: [{ from: KEPT, to: ENDED, kind: 'opened', at: 1 }] },
            env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page, userDataDir } = result
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    await expect(page.locator(`[data-session-item="${ENDED}"]`).first()).toBeVisible({ timeout: 15_000 })

    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    const row = (id: string) => `[data-testid="phone-session-row"][data-session-id="${id}"]`
    const more = (id: string) => `[data-testid="phone-row-more"][data-session-id="${id}"]`
    await expect(phone.locator(row(ENDED))).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, more(ENDED))
    const menu = phone.locator(`[data-testid="phone-row-menu"][data-session-id="${ENDED}"]`)
    await expect(menu).toBeVisible()
    await shot(phone, 'menu-390')

    // the menu has End session, last, apart from what only changes a label
    await expect(menu.getByRole('menuitem')).toHaveText(['Rename', 'Pin to Top', 'Copy Session ID', 'Memo', 'End session'])
    await tap(cdp, phone, '[data-testid="phone-row-menu-end"]')
    const sheet = phone.getByTestId('phone-end-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet).toContainText('T165 to end')
    await expect(sheet).toContainText('The terminal closes and the session leaves the list.')
    await expect(phone.getByTestId('phone-end-cancel')).toBeFocused()
    const endButton = phone.getByTestId('phone-end-confirm')
    expect(await endButton.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(/^rgb\((2[0-9]{2}), [0-9]{1,2}, [0-9]{1,2}\)$/)
    const box = (await sheet.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    await shot(phone, 'sheet-390')

    // Cancel: nothing happens on the Mac
    await tap(cdp, phone, '[data-testid="phone-end-cancel"]')
    await expect(sheet).toHaveCount(0)
    await phone.waitForTimeout(500)
    expect(storedIds(userDataDir)).toEqual([ENDED, KEPT, VIEWED, GONE])
    await expect(page.locator(`[data-session-item="${ENDED}"]`).first()).toBeVisible()

    // End: closed on the Mac like the sidebar's delete — sidebar, store, relations; and the phone's list
    await tap(cdp, phone, more(ENDED))
    await tap(cdp, phone, '[data-testid="phone-row-menu-end"]')
    await tap(cdp, phone, '[data-testid="phone-end-confirm"]')
    await expect.poll(() => storedIds(userDataDir), { timeout: 10_000 }).toEqual([KEPT, VIEWED, GONE])
    expect(storedRelations(userDataDir)).toEqual([])
    // the Mac's trace: the row went with no click there, so the sidebar says who did it
    await expect(page.getByTestId('sidebar-drop-notice')).toHaveText(`Ended from phone (${OWNER}): T165 to end`)
    await expect(page.locator(`[data-session-item="${ENDED}"]`)).toHaveCount(0, { timeout: 10_000 })
    await expect(page.locator(`[data-session-item="${KEPT}"]`).first()).toBeVisible()
    await expect(phone.locator(row(ENDED))).toHaveCount(0, { timeout: 10_000 })
    await expect(phone.locator(row(KEPT))).toBeVisible()
    await shot(phone, 'after-end-390')

    // Already closed elsewhere: End finds it gone (404) — the sheet closes and the row goes, no error.
    await rowsStandStill(phone)
    await tap(cdp, phone, more(GONE))
    await tap(cdp, phone, '[data-testid="phone-row-menu-end"]')
    await expect(sheet).toBeVisible()
    expect(await phone.evaluate(async (id) => (await fetch(`/api/phone/end/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, GONE)).toBe(200)
    await tap(cdp, phone, '[data-testid="phone-end-confirm"]')
    await expect(sheet).toHaveCount(0)
    await expect(phone.getByTestId('phone-end-error')).toHaveCount(0)
    await expect(phone.locator(row(GONE))).toHaveCount(0)

    // The session the phone is showing: ended from the drawer, the phone goes back to the list.
    await phone.goto(`http://127.0.0.1:${port}/?session=${VIEWED}&view=terminal`)
    await expect(phone.getByTestId('phone-session-rename')).toHaveText('T165 viewed', { timeout: 15_000 })
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await tap(cdp, phone, more(VIEWED))
    await tap(cdp, phone, '[data-testid="phone-row-menu-end"]')
    await tap(cdp, phone, '[data-testid="phone-end-confirm"]')
    await expect.poll(() => storedIds(userDataDir), { timeout: 10_000 }).toEqual([KEPT])
    await expect(phone.getByTestId('phone-session-rename')).toHaveCount(0)
    await expect(phone.locator(row(KEPT))).toBeVisible()
})

test('T1784 a host-owned session stays running, other remote sessions still warn', () => {
    const work = { agent: 'claude', state: 'working', host: 'studio' } as const
    expect(endWarning(work)).toContain('will be stopped')
    expect(endWarning({ ...work, hostOwned: true })).not.toMatch(/stopped/)
    expect(endWarning({ ...work, hostOwned: true, state: 'waiting' })).not.toMatch(/drops/)
})

test('T1784 app: end from Chat, cancel, rejected request, replace history and watch-only', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't1784-'))
    tempDirs.push(home)
    const status = path.join(home, 'status.json')
    fs.writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'studio.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const project = path.join(home, 'Forest')
    const conv = '00000000-0000-4000-8000-000000001784'
    const dir = path.join(home, 'claude', 'projects', project.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(project)
    fs.mkdirSync(dir, { recursive: true })
    const transcript = path.join(dir, conv + '.jsonl')
    fs.writeFileSync(transcript, '')
    result = await launchAppWithWorkspaces([{
        id: 'forest', name: 'Forest', path: project, sessions: [
            { id: ENDED, name: 'Lake trail', cliToolName: 'claude', cliSessionId: conv, cliCommand: `node ${path.resolve(__dirname, '../../scripts/mock-cli/chat-mock.cjs')} --transcript ${transcript}` },
            { id: KEPT, name: 'Forest notes' }
        ]
    }], {
        settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
        env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: status, CLIMANAGER_HOME: path.join(home, 'app'), CLAUDE_CONFIG_DIR: path.join(home, 'claude') }
    })
    const { app, page, userDataDir } = result
    await expect.poll(() => page.evaluate(async () => (await window.api.getPhoneState()).running)).toBe(true)
    const base = `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}/`
    const { phone, cdp } = await openPhone(app, base)
    const press = async (id: string) => {
        await expect(phone.getByTestId(id)).toBeVisible()
        await tap(cdp, phone, `[data-testid="${id}"]`)
    }
    const capture = async (name: string) => {
        const folder = process.env.T1784_SHOTS
        if (!folder) return
        fs.mkdirSync(folder, { recursive: true })
        await phone.waitForTimeout(280)
        await phone.screenshot({ path: path.join(folder, name + '.png'), scale: 'css' })
    }
    const sheet = phone.getByTestId('phone-end-sheet')
    const menu = phone.getByTestId('phone-session-more-menu')
    const row = `[data-testid="phone-session-row"][data-session-id="${ENDED}"]`
    await phone.addInitScript(() => {
        const read = window.fetch.bind(window)
        window.fetch = async (...args) => {
            const mode = sessionStorage.getItem('phone-test')
            const response = await read(...args)
            const url = new URL(response.url)
            if (mode === 'watch' && url.pathname === '/api/phone/me') return Response.json({ ...await response.json(), role: 'watch' })
            if (mode === 'host' && url.pathname === '/api/phone/sessions') {
                const list = await response.json()
                Object.assign(list.sessions[0], { hostOwned: true, host: 'studio', state: 'working' })
                return Response.json(list)
            }
            return response
        }
    })
    const role = async (mode: string) => {
        await phone.evaluate(value => sessionStorage.setItem('phone-test', value), mode)
        await phone.goto(base)
        await expect(phone.locator(row)).toBeVisible()
        await tap(cdp, phone, row)
        await expect(phone.getByTestId('phone-session')).toBeVisible()
        await press('phone-session-more')
        await expect(menu).toBeVisible()
    }
    await role('watch')
    await expect(menu.getByText('End session')).toHaveCount(0)
    await role('host')
    await expect(menu.getByRole('menuitem').last()).toHaveText('End session')
    await press('phone-session-end')
    await expect(sheet).toContainText('keeps running on studio')
    await expect(sheet).not.toContainText('will be stopped')
    await capture('host-owned')
    await press('phone-end-cancel')
    for (const theme of ['dark', 'light']) {
        for (const width of [344, 390]) {
            await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 344 ? 758 : 844, deviceScaleFactor: 1, mobile: true })
            await phone.evaluate(value => localStorage.setItem('phone-theme', value), theme)
            await role('drive')
            await expect(phone.locator('html')).toHaveAttribute('data-phone-theme', theme)
            await expect(menu.getByRole('menuitem').last()).toHaveText('End session')
            expect((await menu.boundingBox())!.x).toBeGreaterThanOrEqual(0)
            await capture(`${theme}-${width}-menu`)
            await press('phone-session-end')
            await expect(phone.getByTestId('phone-end-cancel')).toBeFocused()
            await expect(sheet).toContainText('Lake trail')
            await capture(`${theme}-${width}-sheet`)
            await press('phone-end-cancel')
            await expect(sheet).toHaveCount(0)
            expect(storedIds(userDataDir)).toContain(ENDED)
        }
    }
    await press('phone-session-more')
    await press('phone-session-end')
    await phone.route('**/api/phone/end/*', route => route.fulfill({ status: 401, json: { status: 'rejected', error: 'revoked' } }), { times: 1 })
    await press('phone-end-confirm')
    await expect(phone.getByTestId('phone-end-error')).toContainText('disconnected')
    expect(storedIds(userDataDir)).toContain(ENDED)
    await capture('error')
    await press('phone-end-confirm')
    await expect.poll(() => storedIds(userDataDir)).toEqual([KEPT])
    await expect(phone.getByTestId('phone-session-list')).toBeVisible()
    await expect(phone.locator(row)).toHaveCount(0)
    await expect(phone).toHaveURL(base)
    await capture('returned')
    await phone.goBack()
    await expect(phone).toHaveURL(base)
    await expect(phone.getByTestId('phone-session')).toHaveCount(0)
})

for (const scenario of ['working', 'queued', 'draft', 'less loss', 'shell left'] as const) {
    test(`T2199 End checks the current session before closing: ${scenario}`, async () => {
        const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2199-')))
        tempDirs.push(home)
        const fake = fakeAgentShell(home)
        const manager = path.join(home, 'manager')
        const project = path.join(home, 'project')
        const claude = path.join(home, 'claude')
        const transcripts = path.join(claude, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'))
        fs.mkdirSync(project)
        fs.mkdirSync(transcripts, { recursive: true })
        const agent = path.join(fake.bin, 'claude')
        const mock = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
        fs.writeFileSync(agent, `#!/bin/sh\nexec '${process.execPath}' '${mock}' --transcript '${transcripts}/seed.jsonl' --copy-transcript --registry --work-ms 60000 "$@"\n`)
        const tailscale = path.join(home, 'tailscale.json')
        fs.writeFileSync(tailscale, JSON.stringify({
            BackendState: 'Running', Self: { UserID: 42, DNSName: 'fake.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] },
            User: { '42': { LoginName: OWNER } }
        }))
        result = await launchAppWithWorkspaces([{ id: 'ws', name: 'T2199', path: project, sessions: [{ id: KEPT, name: 'Keep' }] }], {
            settings: { newSessionView: 'chat', showHomeWorkspace: false, showSessionStatus: true, phone: { enabled: true, port: 0 }, controlApi: { enabled: true, port: 0 } },
            env: { ...fake.env, HOME: home, CODEX_HOME: path.join(home, 'codex'), CLAUDE_CONFIG_DIR: claude, CLIMANAGER_HOME: manager, CLIMANAGER_PHONE_TAILSCALE_STATUS: tailscale }
        })
        const { app, page, userDataDir } = result
        const discovery = path.join(manager, 'control-api.json')
        await expect.poll(() => fs.existsSync(discovery)).toBe(true)
        const { url, token, pid } = JSON.parse(fs.readFileSync(discovery, 'utf8'))
        expect(pid).toBe(app.process().pid)
        const api = async (route: string, body?: object) => {
            const response = await fetch(url + '/v1/sessions' + route, {
                method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            })
            expect(response.status).toBe(200)
            return response.json()
        }
        const id: string = (await api('', { workspaceId: 'ws', name: 'T2199 target', command: agent, focus: true })).session.id
        const output = async () => (await api('/' + id + '/output?mode=tail&lines=100')).lines.join('\n')
        await expect.poll(output, { timeout: 15000 }).toContain('Claude Code (mock)')
        const port = (await page.evaluate(() => window.api.getPhoneState())).port
        const { phone, cdp } = await openPhone(app, 'http://127.0.0.1:' + port)
        const touch = async (selector: string) => {
            await expect(phone.locator(selector)).toBeVisible()
            await tap(cdp, phone, selector)
        }
        const more = `[data-testid="phone-row-more"][data-session-id="${id}"]`
        const openSheet = async () => {
            await touch(more)
            await touch('[data-testid="phone-row-menu-end"]')
            await expect(phone.getByTestId('phone-end-sheet')).toContainText('T2199 target')
        }
        const end = async () => {
            const reply = phone.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/api/phone/end/' + id))
            await touch('[data-testid="phone-end-confirm"]')
            return reply
        }
        await openSheet()
        const warning = phone.getByTestId('phone-end-warning')
        await expect(warning).toHaveCount(0)
        const words = 'T2199-private-words'
        if (scenario === 'draft' || scenario === 'shell left') {
            await writeToTerminal(page, id, words)
            await expect.poll(output).toContain(words)
        } else {
            await api('/' + id + '/input', { text: 'start work' })
            await expect(phone.locator(`[data-testid="phone-session-row"][data-session-id="${id}"]`)).toHaveAttribute('data-state', 'working', { timeout: 12000 })
            if (scenario === 'working') await expect(warning).toHaveAttribute('data-state', 'working')
            else {
                const reply = await page.evaluate(([id, words]) => window.api.sendChatMessage(id, words), [id, words])
                expect(reply.status).toBe('queued')
                if (scenario === 'less loss') {
                    const draft = 'T2199-terminal-draft'
                    await writeToTerminal(page, id, draft)
                    await expect.poll(output).toContain(draft)
                }
            }
        }
        if (scenario === 'shell left') {
            await writeToTerminal(page, id, '\x03')
            await writeToTerminal(page, id, "printf '\\nT2199-shell-%s\\n' alive\r")
            await expect.poll(output, { timeout: 10000 }).toContain('T2199-shell-alive')
        } else if (scenario === 'less loss') {
            const first = await end()
            expect(first.status()).toBe(409)
            expect(await first.json()).toMatchObject({ error: 'end_loss_draft_queue' })
            await expect(phone.getByTestId('phone-end-confirm')).toHaveText('End anyway')
            await page.evaluate(id => window.api.cancelQueuedChat(id), id)
        } else if (scenario !== 'working') {
            const first = await end()
            expect(first.status()).toBe(409)
            expect(await first.text()).not.toContain(words)
            await expect(phone.getByTestId('phone-end-sheet')).toContainText(scenario === 'draft' ? /draft/i : /queued/i)
            expect(storedIds(userDataDir)).toContain(id)
            await shot(phone, 't2199-' + scenario)
            await touch('[data-testid="phone-end-cancel"]')
            await openSheet()
            expect((await end()).status()).toBe(409)
            await expect(phone.getByTestId('phone-end-confirm')).toHaveText('End anyway')
        }
        expect((await end()).status()).toBe(200)
        await expect(phone.getByTestId('phone-end-sheet')).toHaveCount(0)
        await expect.poll(() => storedIds(userDataDir)).toEqual([KEPT])
    })
}
