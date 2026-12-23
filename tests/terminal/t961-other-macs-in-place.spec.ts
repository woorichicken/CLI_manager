import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import type { SessionRelation } from '../../src/shared/types'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T961 — the person (2026-12-23): «on another Mac every session under the lead is missing — show them dark rather than
 * not at all». Three real apps, June looking at two Macs: the «MacBook» (a lead, its leads and their workers; its daemon
 * from before its app's update — the bridge's own refusal, word for word) and the «Studio» (off the network).
 *  ① Tree: the MacBook's sessions sit under their lead, dimmed; a session June's lead opened there sits under June's lead;
 *    one the MacBook's lead opened on June sits under that lead and still opens;
 *  ② why they do not open, with the Mac's name; the Studio as of its last answer; List, Folders and search have them too;
 *  ③ the phone: the same trees, and a tap goes to the MacBook's own phone page — or says why not.
 * Fails on the code before: a flat «OTHER MACS» list, no reason, nothing on the phone. `T961_SHOTS=<dir>` saves screens
 * (`T961_BEFORE=1`: an older build, captured only).
 */

const SHOTS = process.env.T961_SHOTS
const LABEL = process.env.T961_LABEL ?? 'after'
const BEFORE = process.env.T961_BEFORE === '1'
const OWNER = 'owner-t961@example.com'

const id = (n: number): string => `96100000-0000-4000-8000-${String(n).padStart(12, '0')}`
const HQ = id(1), EVENTS = id(2), CONTEST = id(3), E1 = id(4), E2 = id(5), C1 = id(6), C2 = id(7), NOTE = id(8), REVIEW = id(9)
const JUNE_LEAD = id(21), JUNE_WORK = id(22), JUNE_GUEST = id(23), JUNE_NOTE = id(24)
const S_LEAD = id(31), S_A = id(32), S_B = id(33)

const opened = (from: string, to: string, at: number): SessionRelation => ({ from, to, kind: 'opened', at })
const refusal = JSON.stringify({ t: 'hello', ok: false, protocol: 3, pid: 0, generation: '', error: 'daemon-too-old' })

async function freePort(): Promise<number> {
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo
    await new Promise((resolve) => server.close(resolve))
    return port
}

async function api(home: string): Promise<(method: string, route: string, body?: unknown) => Promise<number>> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => (await fetch(url + route, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't961' },
        body: body === undefined ? undefined : JSON.stringify(body)
    })).status
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

async function openPhone(host: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const created = host.waitForEvent('window')
    await host.evaluate(({ BrowserWindow, session }, o) => {
        session.fromPartition('persist:t961').webRequest.onBeforeSendHeaders((details, callback) =>
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: 'persist:t961', backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, owner: OWNER })
    const phone = await created
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

test.describe.serial('T961 another Mac’s sessions in their places', () => {
    const apps: LaunchResult[] = []
    const temps: string[] = []
    let june: LaunchResult
    let book: LaunchResult
    let macbook: Sandbox
    let studio: Sandbox
    let junePhone = ''
    let bookPhone = ''
    const temp = (name: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), `climanager-t961-${name}-`))
        temps.push(made)
        return made
    }
    const tailscale = (name: string): string => {
        const file = path.join(temp(`ts-${name}`), 'status.json')
        fs.writeFileSync(file, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, HostName: name, DNSName: `${name}.tail1234.ts.net.`, OS: 'macOS', Online: true }, User: { '42': { LoginName: OWNER } } }))
        return file
    }
    const launch = async (options: {
        name: string; home: string; sessions: Array<Record<string, unknown>>; relations: SessionRelation[]
        env?: Record<string, string>; config?: Record<string, unknown>; settings?: Record<string, unknown>
    }): Promise<LaunchResult> => {
        const folder = temp('ws')
        const app = await launchAppWithWorkspaces([{ id: `ws-${options.name}`, name: '작업실', path: folder, sessions: [] }], {
            settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false, showSessionStatus: true, portMonitorEnabled: false, ...options.settings },
            env: {
                HOME: options.home, CLIMANAGER_HOME: path.join(options.home, '.climanager'), CLIMANAGER_TEST_MAC_NAME: options.name,
                CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '1000', CLIMANAGER_PHONE_TAILSCALE_STATUS: tailscale(options.name.toLowerCase()), ...options.env
            },
            config: {
                workspaces: [{ id: `ws-${options.name}`, name: '작업실', path: folder, createdAt: 1, sessions: options.sessions.map((s) => ({ cwd: folder, type: 'regular', createdAt: 1, ...s })) }],
                sessionRelations: options.relations,
                ...options.config
            }
        })
        apps.push(app)
        return app
    }

    test.beforeAll(async () => {
        test.setTimeout(180_000)
        macbook = sandbox({ tmux: false, apiForward: true })
        studio = sandbox({ tmux: false, apiForward: true })
        temps.push(macbook.root, studio.root)
        const [juneApi, bookPort, junePort] = [temp('june-home'), await freePort(), await freePort()]
        bookPhone = `http://localhost:${bookPort}/`
        junePhone = `http://127.0.0.1:${junePort}/`
        const bin = temp('ssh')
        // one ssh for both hosts: each goes to its own fake Mac
        fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\ncase " $* " in *" studio "*) exec '${studio.bin}/ssh' "$@" ;; *) exec '${macbook.bin}/ssh' "$@" ;; esac\n`, { mode: 0o755 })
        ;[book, june] = await Promise.all([
            launch({
                name: 'MacBook', home: macbook.home,
                sessions: [
                    { id: HQ, name: '본부 팀장', role: 'lead' }, { id: EVENTS, name: '이벤트 팀장', role: 'lead' }, { id: CONTEST, name: '공모전 팀장', role: 'lead' },
                    { id: E1, name: '이벤트 신청 돌리기', role: 'work' }, { id: E2, name: '당첨 확인', role: 'work' },
                    { id: C1, name: '요강 정리', role: 'work' }, { id: C2, name: '포스터 시안', role: 'work' },
                    { id: NOTE, name: '스탠드업 대화', role: 'talk' },
                    { id: REVIEW, name: 'june 이 맡긴 검수', role: 'work', fromOtherMac: { from: 'June', openedBy: { id: JUNE_LEAD, name: '피드백 팀장' } } }
                ],
                relations: [opened(HQ, EVENTS, 1), opened(HQ, CONTEST, 2), opened(EVENTS, E1, 3), opened(EVENTS, E2, 4), opened(CONTEST, C1, 5), opened(CONTEST, C2, 6)],
                settings: { phone: { enabled: true, port: bookPort } },
                env: { CLIMANAGER_TEST_PHONE_URL: bookPhone }
            }),
            launch({
                name: 'June', home: juneApi,
                sessions: [
                    { id: JUNE_LEAD, name: '피드백 팀장', role: 'lead' }, { id: JUNE_WORK, name: '피드백 수정', role: 'work' },
                    { id: JUNE_GUEST, name: '영상 렌더', role: 'work', fromOtherMac: { from: 'MacBook', openedBy: { id: HQ, name: '본부 팀장' } } }, { id: JUNE_NOTE, name: 'june 메모' }
                ],
                relations: [opened(JUNE_LEAD, JUNE_WORK, 1)],
                settings: { phone: { enabled: true, port: junePort, macOrder: [{ url: bookPhone, name: 'MacBook', enabled: true }] } },
                env: { CLIMANAGER_TEST_SSH: path.join(bin, 'ssh'), CLIMANAGER_TEST_REMOTE_BRIDGE: `printf '%s\\n' '${refusal}'; sleep 1` },
                config: {
                    remoteHosts: [
                        { id: 'h-book', name: 'MacBook', target: 'macbook', enabled: true, runsCliManager: true, createdAt: 1 },
                        { id: 'h-studio', name: 'Studio', target: 'studio', enabled: true, runsCliManager: true, createdAt: 2 }
                    ]
                }
            }),
            launch({
                name: 'Studio', home: studio.home,
                sessions: [{ id: S_LEAD, name: '렌더 팀장', role: 'lead' }, { id: S_A, name: '장면 렌더 A' }, { id: S_B, name: '장면 렌더 B' }],
                relations: [opened(S_LEAD, S_A, 1), opened(S_LEAD, S_B, 2)]
            })
        ])
        await resizeMainWindow(june.app, 1200, 800)
        const call = await api(path.join(macbook.home, '.climanager'))
        const lines: Array<[string, string]> = [
            [HQ, '팀장 둘에게 오늘 할 일을 나눴습니다'], [EVENTS, '신청 7건 끝, 당첨 확인 중'], [CONTEST, '요강 3건 비교표를 냈습니다'],
            [E1, '신청 7/12 — 다음: 설문'], [E2, '당첨 발표 4건 확인'], [C1, '요강 정리 끝'], [NOTE, '스탠드업 초안 v3']
        ]
        const say = (ask: typeof call, sessionId: string, line: string) => ask('POST', `/v1/sessions/${sessionId}/input`, { text: `clear; echo '${line}'; sleep 600`, submit: true })
        const studioCall = await api(path.join(studio.home, '.climanager'))
        await Promise.all([
            ...lines.map(([sessionId, line]) => say(call, sessionId, line)),
            ...([[S_LEAD, '장면 24개 중 11개 렌더'], [S_A, '장면 11 렌더 중'], [S_B, '장면 12 대기']] as const).map(([sessionId, line]) => say(studioCall, sessionId, line)),
            call('POST', `/v1/sessions/${C2}/input`, { text: `clear; printf 'Do you want to proceed?\\n❯ 1. Yes\\n  2. No\\n\\nEsc to cancel\\n'; sleep 600`, submit: true })
        ])
    })

    test.afterAll(async () => {
        await Promise.all(apps.splice(0).map((app) => closeApp(app).catch(() => undefined)))
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    })

    const row = (sessionId: string) => june.page.locator(`[data-host-catalog-row="${sessionId}"]`)
    const rowOrder = (): Promise<string[]> => june.page.locator('[data-testid="sidebar-session-tree"]').locator('[data-host-catalog-row], [data-session-item]').evaluateAll((rows) =>
        rows.map((el) => `${'-'.repeat(Number(el.getAttribute('data-tree-depth') ?? 0))}${(el.getAttribute('data-host-catalog-row') ?? el.getAttribute('data-session-item'))!.slice(-2)}${el.hasAttribute('data-host-catalog-row') ? '*' : ''}`))

    test('① Tree: every session in its place, dimmed when this Mac cannot open it', async () => {
        test.setTimeout(90_000)
        await chooseSidebarView(june.page, 'tree')
        if (BEFORE) {
            await june.page.waitForTimeout(20_000)
            await shot(june.page, 'tree')
            return
        }
        await expect(row(C2)).toBeVisible({ timeout: 40_000 })
        await expect(row(S_B)).toBeVisible({ timeout: 40_000 })
        await expect.poll(rowOrder).toEqual(['21', '-22', '-09*', '24', '01*', '-02*', '--04*', '--05*', '-03*', '--06*', '--07*', '-23', '08*', '31*', '-32*', '-33*'])
        await expect(row(C2).locator('[data-host-catalog-state="waiting"]')).toBeVisible({ timeout: 20_000 })
        await expect(row(E1).locator('[data-host-catalog-line]')).toContainText('신청 7/12', { timeout: 20_000 })
        await shot(june.page, 'tree')
        await row(E1).locator('button').last().click()
        await expect(row(E1).locator('[data-host-catalog-note]')).toContainText('CLI Manager on MacBook was updated')
        await expect(row(E1).locator('[data-host-catalog-note]')).toContainText('신청 7/12')
        await shot(june.page, 'tree-note')
        await row(E1).locator('button').last().click()
        // the one the MacBook's lead opened here still opens
        await june.page.locator(`[data-session-item="${JUNE_GUEST}"] [role="button"]`).click()
        await expect(june.page.locator(`[data-session-item="${JUNE_GUEST}"]`)).toHaveClass(/bg-blue-500/)
        // a lead's branch folds
        await row(EVENTS).locator(`[data-tree-toggle="${EVENTS}"]`).click()
        await expect(row(E1)).toHaveCount(0)
        await expect(row(EVENTS).locator('[data-tree-hidden-count]')).toHaveText('+2')
        await row(EVENTS).locator(`[data-tree-toggle="${EVENTS}"]`).click()
    })

    test('② why, a Mac that is off, and the other views', async () => {
        test.setTimeout(120_000)
        fs.writeFileSync(path.join(studio.root, 'fail-hosts'), 'studio\n')
        const label = june.page.locator('[data-host-catalog-host="h-studio"] [data-host-unreachable-label]')
        if (BEFORE) {
            await expect(label).toBeVisible({ timeout: 60_000 })
            await shot(june.page, 'off')
            await june.page.getByTestId('sidebar-view-menu').click()
            await june.page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
            await june.page.waitForTimeout(1500)
            await shot(june.page, 'map')
            await june.page.locator('[data-page-tab-close="app:map"]').click()
            await chooseSidebarView(june.page, 'list')
            await shot(june.page, 'list')
            await chooseSidebarView(june.page, 'folders')
            await shot(june.page, 'folders')
            return
        }
        await expect(label).toContainText("Can't reach · as of", { timeout: 60_000 })
        await expect(row(S_A)).toBeVisible()
        const heading = june.page.locator('[data-host-catalog-host="h-book"]')
        await expect(heading.locator('[data-host-refusal]')).toHaveAttribute('data-host-refusal', 'daemon-too-old')
        await heading.locator('[data-host-why]').click()
        await expect(heading.locator('[data-host-why-note]')).toContainText('«Terminate All & Quit»')
        await shot(june.page, 'off')
        await heading.locator('[data-host-why]').click()

        // the Map draws the same trees; the Board stays this Mac's
        await june.page.getByTestId('sidebar-view-menu').click()
        await june.page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
        const pill = (sessionId: string) => june.page.locator(`[data-map-node="${sessionId}"]`)
        await expect(pill(C2)).toHaveAttribute('data-map-other-mac', 'MacBook', { timeout: 10_000 })
        await expect(june.page.locator(`[data-map-edge="${HQ}>${JUNE_GUEST}"]`)).toHaveCount(1)
        await expect(june.page.locator(`[data-map-edge="${JUNE_LEAD}>${REVIEW}"]`)).toHaveCount(1)
        await expect(june.page.locator('[data-map-page]')).toContainText('16 sessions')
        await pill(NOTE).hover()
        await expect(june.page.locator('[data-map-other-card]')).toContainText('CLI Manager on MacBook was updated')
        await shot(june.page, 'map')
        await june.page.locator('[data-page-tab-close="app:map"]').click()

        await chooseSidebarView(june.page, 'list')
        await expect(row(C1)).toHaveAttribute('data-tree-depth', '2')
        await expect(june.page.locator(`[data-session-item="${JUNE_GUEST}"]`)).toHaveCount(1)
        await shot(june.page, 'list')
        await chooseSidebarView(june.page, 'folders')
        await expect(row(C1)).toHaveCount(1)
        await shot(june.page, 'folders')
        await june.page.getByTestId('sidebar-search-toggle').click().catch(() => june.page.keyboard.press('Meta+Shift+S'))
        await june.page.keyboard.type('요강')
        await expect(row(C1)).toBeVisible()
        await expect(row(C2)).toHaveCount(0)
        await june.page.keyboard.press('Escape')
        await chooseSidebarView(june.page, 'tree')
    })

    test('③ the phone shows this Mac’s sessions only, the one under the MacBook’s lead among them', async () => {
        const { phone } = await openPhone(june.app, junePhone)
        await expect(phone.locator(`[data-testid="phone-session-row"][data-session-id="${JUNE_LEAD}"]`)).toBeVisible({ timeout: 20_000 })
        await phone.getByTestId('phone-tab-tree').click()
        await expect(phone.locator(`[data-testid="phone-session-row"][data-session-id="${JUNE_GUEST}"]`)).toBeVisible()
        await phone.waitForTimeout(4000)
        await expect(phone.locator('[data-testid="phone-other-row"]')).toHaveCount(0)
    })

    // built, and not handed to the phone until the person has approved that screen (decision 0030 slice 6, 5)
    test.fixme('③ the phone: the same trees; a tap opens the MacBook’s own page, or says why not', async () => {
        test.setTimeout(120_000)
        const { phone, cdp } = await openPhone(june.app, junePhone)
        const other = (sessionId: string) => phone.locator(`[data-testid="phone-other-row"][data-session-id="${sessionId}"]`)
        const tap = async (sessionId: string): Promise<void> => {
            await other(sessionId).scrollIntoViewIfNeeded()
            const box = (await other(sessionId).boundingBox())!
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 60, y: box.y + 14 }] })
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        }
        await expect(phone.locator(`[data-testid="phone-session-row"][data-session-id="${JUNE_LEAD}"]`)).toBeVisible({ timeout: 20_000 })
        await phone.getByTestId('phone-tab-tree').click()
        if (BEFORE) {
            await phone.waitForTimeout(4000)
            await shot(phone, 'phone-tree')
            await phone.getByTestId('phone-tab-list').click()
            await phone.waitForTimeout(500)
            await shot(phone, 'phone-list')
            return
        }
        await expect(other(C2)).toBeVisible({ timeout: 20_000 })
        const order = await phone.locator('[data-testid="phone-other-row"], [data-testid="phone-session-row"]').evaluateAll((rows) => rows.map((el) => el.getAttribute('data-session-id')!.slice(-2)))
        expect(order).toEqual(['21', '22', '09', '24', '01', '02', '04', '05', '03', '06', '07', '23', '08', '31', '32', '33'])
        for (const sessionId of [HQ, C2]) expect((await other(sessionId).boundingBox())!.height).toBeGreaterThanOrEqual(44)
        expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
        await shot(phone, 'phone-tree')
        await phone.getByTestId('phone-tab-list').click()
        await expect(other(C1)).toBeVisible()
        await other(HQ).scrollIntoViewIfNeeded()
        await shot(phone, 'phone-list')
        await tap(S_A)
        await expect(other(S_A).getByTestId('phone-other-said')).toHaveText(/^Can't reach Studio · as of [^.]+$/)
        await other(S_A).scrollIntoViewIfNeeded()
        await shot(phone, 'phone-why')
        await tap(E1)
        await expect.poll(() => phone.url(), { timeout: 15_000 }).toBe(`${bookPhone}?session=${E1}&view=chat`)
        await expect(phone.getByText('이벤트 신청 돌리기').first()).toBeVisible({ timeout: 20_000 })
        await shot(phone, 'phone-there')
    })
})
