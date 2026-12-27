import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { agent, controlApi } from './fixtures/two-macs'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'
import type { CronJob, CronRun } from '../../src/shared/autocron'

/**
 * T1042 — Autocron on the phone (decision 0009 amendment 2026-12-24) in the app: a 344×746 touch phone let in as the
 * Mac's owner, fifteen jobs with long names. ⋯ › Autocron → trouble first; a job → its prompt and runs; «Run now» needs
 * two taps and runs once however fast it is tapped, or when its answer is lost; the run and its session follow by
 * themselves; Pause and Resume; a job changed on the Mac meanwhile is not touched; Back goes job → list → where it was
 * opened. A view-only device has no buttons. T1042_SHOTS=<dir> + T1042_LABEL save captures; T1042_BEFORE=1 only the menu.
 */

const OWNER = 'owner-t1042@example.com'
const SHOTS = process.env.T1042_SHOTS
const LABEL = process.env.T1042_LABEL ?? 'after'
const SIZE = { width: 344, height: 746 }

let ctx: LaunchResult | null = null
const temps: string[] = []
const temp = (name: string): string => {
    temps.push(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `climanager-t1042-${name}-`))))
    return temps.at(-1)!
}
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

async function openPhone(app: ElectronApplication, url: string, partition: string, owner: boolean): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        if (o.owner) session.fromPartition(o.partition).webRequest.onBeforeSendHeaders((details, callback) =>
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
        void new BrowserWindow({ width: 344, height: 746, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } }).loadURL(o.url)
    }, { url, partition, owner: owner ? OWNER : '' })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

const themed = async (phone: Page, theme: 'light' | 'dark'): Promise<void> => {
    await phone.evaluate((name) => {
        document.documentElement.dataset.phoneTheme = name
        document.documentElement.classList.toggle('dark', name === 'dark')
    }, theme)
}
async function shot(phone: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const theme of ['dark', 'light'] as const) {
        await themed(phone, theme)
        await phone.waitForTimeout(250)
        await phone.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}-${theme}.png`) })
    }
}

const NAMES = [
    '이벤트 인스타 신청 돌리기 — 오전 9시 새로 올라온 것부터 계정 확인하고 신청까지', '공모전 레이더 — 국내·해외 모음 사이트 5쪽씩 읽고 마감 안 지난 것만 요약', '콘텐츠 스카우트 아침 회차',
    '스탠드업 초안 만들기', '당첨 확인 (인스타 DM·댓글·메일)', '라쏘런 피드백 새벽 수집', '체험단 신청 링블·리뷰플레이스·서울오빠', '주간 회고 정리', '봇 기억 정리 — event', '위키 백업', '맥미니 디스크 점검과 오래된 워크트리 정리 보고'
]

test('T1042 the phone looks at Autocron jobs, runs one once, pauses and resumes it', async () => {
    test.setTimeout(300_000)
    const [home, apiHome, folder] = [temp('home'), temp('api'), temp('work')]
    const command = agent(home, '10421042-0000-4000-8000-000000000001')
    const now = Date.now()
    const hour = (ahead: number): number => (new Date(now).getHours() + ahead) % 24
    const made = (id: string, name: string, extra: Partial<CronJob>): CronJob => ({
        id, name, enabled: true, schedule: `10 ${hour(6)} * * *`, mode: 'new', agent: command, cwd: folder, prompt: `${name} 을 시작해줘`, missed: { policy: 'skip', withinMinutes: 60 },
        createdAt: now, updatedAt: now, createdBy: 'app', ...extra
    })
    const ran = (id: string, cronId: string, ago: number, extra: Partial<CronRun> = {}): CronRun => ({ id, cronId, plannedAt: now - ago, at: now - ago, trigger: 'scheduled', status: 'started', missedCount: 0, ...extra })
    const HOUR = 3_600_000
    const crons: CronJob[] = [
        ...NAMES.map((name, index) => made(`job-${index}`, name, { schedule: ['10 H * * *', '0 H * * 1-5', '30 H * * 1,4', '0 H 1 * *'][index % 4].replace('H', String(hour(4 + index))) })),
        made('quick', '바로 돌려 볼 작업', { schedule: `5 ${hour(3)} * * *`, prompt: `첫 줄\n${'긴 설명이 이어집니다. '.repeat(20)}\n끝 줄` }),
        made('paused', '멈춰 둔 작업', { enabled: false }),
        made('no-bot', '없어진 봇 깨우기', { mode: 'bot', bot: 'gone-bot', agent: undefined, cwd: undefined }),
        made('failing', 'cli 새벽 릴리즈 — main 에 들어온 것만 전체 시험 뒤 배포', { schedule: `5 ${hour(5)} * * *` })
    ]
    const runs: CronRun[] = [
        ran('f1', 'failing', 12 * HOUR, { status: 'failed', note: 'The agent did not come up within 60 seconds. The session was closed: nothing had happened in it.' }),
        ran('q3', 'quick', 1 * HOUR, { sessionId: 'closed-session', closedAt: now - HOUR + 600_000 }),
        ran('q2', 'quick', 26 * HOUR, { trigger: 'manual', sessionId: 'plain' }),
        ran('q1', 'quick', 50 * HOUR, { status: 'missed', note: 'missed — set to skip' }),
        ...[3, 4, 5, 6].map((days) => ran(`q-${days}`, 'quick', days * 24 * HOUR)),
        ran('j0', 'job-0', 5 * HOUR), ran('j1', 'job-1', 7 * HOUR, { trigger: 'caught-up' })
    ]
    const statusFile = path.join(apiHome, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, HostName: 'june', DNSName: 'june.tail1234.ts.net.', OS: 'macOS' }, User: { '42': { LoginName: OWNER } } }))
    ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T1042WS', path: folder, sessions: [{ id: 'plain', name: '평범한 세션' }] }], {
        settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
        env: { HOME: home, CLIMANAGER_HOME: apiHome, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, ARTIFACT_DOCK_SOCKET: path.join(apiHome, 'no-dock.sock') },
        config: { autocrons: crons, autocronRuns: runs, autocronCheckedAt: Object.fromEntries(crons.map((job) => [job.id, now])) }
    })
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    const api = await controlApi(apiHome)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const base = `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}/`
    // what one look costs the Mac: each store read is a whole config.json. The least of a few, since other work reads it too
    const readsOf = async (route: string): Promise<number> => {
        const counts: number[] = []
        for (let look = 0; look < 6; look++) {
            await app.evaluate(() => {
                const fs = process.getBuiltinModule('fs')
                const kept = globalThis as unknown as { __configReads?: number }
                if (kept.__configReads === undefined) {
                    const read = fs.readFileSync
                    fs.readFileSync = ((file: string, ...rest: []) => {
                        if (String(file).endsWith('config.json')) kept.__configReads!++
                        return read(file, ...rest)
                    }) as typeof fs.readFileSync
                }
                kept.__configReads = 0
            })
            expect((await fetch(`${base}api/phone/${route}`, { headers: { 'Tailscale-User-Login': OWNER, 'X-Forwarded-For': '100.101.102.103' } })).status).toBe(200)
            counts.push(await app.evaluate(() => (globalThis as unknown as { __configReads: number }).__configReads))
        }
        return Math.min(...counts)
    }
    const [forList, forOne, forSessions] = [await readsOf('jobs'), await readsOf('jobs/here/quick'), await readsOf('sessions')]
    console.log(`[T1042] config.json reads: jobs ${forList}, one job ${forOne}, sessions ${forSessions}`)
    expect(forSessions, 'the counter sees the store').toBeGreaterThan(5)
    // 29 and 30 when each look made the session list again
    expect.soft(forList).toBeLessThanOrEqual(9)
    expect.soft(forOne).toBeLessThanOrEqual(6)
    const { phone, cdp } = await openPhone(app, base, 't1042-owner', true)
    const at = (id: string) => phone.getByTestId(id)
    const tap = async (target: ReturnType<Page['locator']>): Promise<void> => {
        await target.scrollIntoViewIfNeeded()
        const box = (await target.boundingBox())!
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
        await phone.waitForTimeout(40)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    const row = (id: string) => phone.locator(`[data-testid="phone-job-row"][data-job-id="${id}"]`)
    const runsOf = async (id: string): Promise<CronRun[]> => (await api('GET', `/v1/crons/${id}/runs`)).json.runs
    const jobOf = async (id: string): Promise<CronJob> => (await api('GET', `/v1/crons/${id}`)).json.cron
    const fits = (): Promise<boolean> => phone.evaluate(() => Array.from(document.querySelectorAll('.phone-jobs-panel, .phone-jobs-panel *')).every((el) => el.getBoundingClientRect().right <= window.innerWidth + 0.5))

    await expect(at('phone-session-list')).toBeVisible({ timeout: 15_000 })
    await tap(at('phone-list-more'))
    if (process.env.T1042_BEFORE === '1') return shot(phone, 'menu')
    await tap(at('phone-jobs-entry'))

    // the list: trouble first, then the next to run, the paused one last
    await expect(at('phone-job-row')).toHaveCount(15)
    await expect(at('phone-jobs-count')).toHaveText('15 jobs · 2 to look at')
    await expect(at('phone-job-group-title')).toHaveCount(0)
    const order = await at('phone-job-row').evaluateAll((rows) => rows.map((el) => el.getAttribute('data-job-id')))
    expect(order.slice(0, 3)).toEqual(['failing', 'no-bot', 'quick'])
    expect(order.at(-1)).toBe('paused')
    await expect(row('failing').getByTestId('phone-job-trouble')).toContainText('The agent did not come up')
    await expect(row('no-bot').getByTestId('phone-job-trouble')).toHaveText('There is no bot "gone-bot"')
    await expect(row('failing').getByTestId('phone-job-last')).toHaveText(/^Failed /)
    await expect(row('quick').getByTestId('phone-job-schedule')).toHaveText(`Every day at ${String(hour(3)).padStart(2, '0')}:05`)
    await expect(row('paused').getByTestId('phone-job-next')).toHaveText('Paused')
    expect(await at('phone-job-row').evaluateAll((rows) => rows.every((el) => el.getBoundingClientRect().height >= 44))).toBe(true)
    expect(await fits()).toBe(true)
    await shot(phone, 'list')
    await at('phone-jobs-list').evaluate((el) => (el.scrollTop = 200))
    if (SHOTS) await shot(phone, 'list-scrolled')
    // its place in the list depends on the weekday: keep where the row's own scroll left the list
    await row('job-1').scrollIntoViewIfNeeded()
    const leftAt = await at('phone-jobs-list').evaluate((el) => el.scrollTop)
    expect(leftAt).toBeGreaterThan(0)
    await tap(row('job-1'))
    await expect(at('phone-job-detail')).toContainText(NAMES[1])
    await tap(at('phone-job-back'))
    await expect(at('phone-job-detail')).toHaveCount(0)
    expect(await at('phone-jobs-list').evaluate((el) => el.scrollTop)).toBe(leftAt)

    // one job
    await tap(row('quick'))
    const detail = at('phone-job-detail')
    await expect(at('phone-job-prompt')).toContainText('끝 줄')
    await expect(detail).toContainText('Starts a new claude session')
    const run = (id: string) => detail.locator(`[data-testid="phone-job-run"][data-run-id="${id}"]`)
    await expect(at('phone-job-run')).toHaveCount(5)
    await expect(run('q3').getByTestId('phone-job-run-closed')).toBeVisible()
    await expect(run('q2').getByTestId('phone-job-run-open')).toBeVisible()
    await expect(run('q1')).toContainText('Missed')
    expect(await detail.locator('button:visible').evaluateAll((all) => all.filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.textContent))).toEqual([])
    expect(await fits()).toBe(true)
    await shot(phone, 'job')
    await tap(at('phone-job-all-runs'))
    await expect(at('phone-job-run')).toHaveCount(7)

    // one tap runs nothing, and the offer goes away by itself
    const runNow = at('phone-job-run-now')
    await tap(runNow)
    await expect(runNow).toHaveText('Tap again to run')
    await shot(phone, 'job-confirm')
    await expect(runNow).toHaveText('Run now', { timeout: 8_000 })
    expect(await runsOf('quick')).toHaveLength(7)
    // three quick presses on the second step: one run
    await tap(runNow)
    await expect(runNow).toHaveText('Tap again to run')
    await runNow.evaluate((el: HTMLButtonElement) => {
        el.click()
        el.click()
        el.click()
    })
    await expect(at('phone-job-notice')).toBeVisible()
    await expect(runNow).toBeDisabled()
    await shot(phone, 'job-starting')
    await expect(at('phone-job-notice')).toHaveText('It started.', { timeout: 60_000 })
    const after = await runsOf('quick')
    expect(after.map((entry) => entry.trigger).filter((trigger) => trigger === 'manual')).toHaveLength(2)
    expect(after).toHaveLength(8)
    expect(after[0]).toMatchObject({ status: 'started', trigger: 'manual' })
    await expect(run(after[0].id)).toContainText('by hand')
    await shot(phone, 'job-ran')

    // its session here, and Back to the job, the list and the place it was opened from
    await tap(run(after[0].id).getByTestId('phone-job-run-open'))
    await expect.poll(() => new URL(phone.url()).searchParams.get('session')).toBe(after[0].sessionId)
    await expect(at('phone-jobs-panel')).toHaveCount(0)
    await expect(phone.locator('.chat-view')).toContainText('긴 설명이 이어집니다', { timeout: 20_000 })
    await phone.goBack()
    await expect(detail).toContainText('바로 돌려 볼 작업')

    // paused and resumed on the Mac
    const toggle = at('phone-job-toggle')
    await tap(toggle)
    await expect(toggle).toHaveText(/Resume/)
    await expect(at('phone-job-detail-next')).toHaveText('Paused')
    expect((await jobOf('quick')).enabled).toBe(false)
    await tap(toggle)
    await expect(toggle).toHaveText(/Pause/)
    expect((await jobOf('quick')).enabled).toBe(true)

    // changed on the Mac between the look and the press: nothing is done to it
    await phone.route('**/api/phone/jobs/here/quick/pause', async (route) => {
        await api('POST', '/v1/crons/quick', { prompt: 'changed on the Mac' })
        await route.continue()
    }, { times: 1 })
    await tap(toggle)
    await expect(at('phone-job-notice')).toContainText('changed since this phone read it')
    await expect(at('phone-job-prompt')).toHaveText('changed on the Mac')
    expect((await jobOf('quick')).enabled).toBe(true)

    // the answer to a press is lost: said so, not sent again, and the run still shows
    let sent = 0
    await phone.route('**/api/phone/jobs/here/quick/run', async (route) => {
        sent++
        // the test's own request does not pass the window's header hook
        const done = await route.fetch({ headers: { ...route.request().headers(), 'Tailscale-User-Login': OWNER, 'X-Forwarded-For': '100.101.102.103' } })
        expect(done.status()).toBe(200)
        await route.abort('connectionreset')
    })
    await expect(runNow).toBeEnabled()
    await tap(runNow)
    await tap(runNow)
    await expect(at('phone-job-notice')).toContainText('may or may not have started')
    await expect(runNow).toBeDisabled()
    await expect(at('phone-job-notice')).toHaveText('It started.', { timeout: 60_000 })
    expect([sent, (await runsOf('quick')).length]).toEqual([1, 9])

    // Back: the list, then the sessions
    await phone.goBack()
    await expect(detail).toHaveCount(0)
    await expect(at('phone-jobs-list')).toBeVisible()

    // one that cannot start says why
    await tap(row('no-bot'))
    await expect(at('phone-job-problem')).toHaveText('There is no bot "gone-bot"')
    await expect(at('phone-job-no-runs')).toBeVisible()
    await tap(runNow)
    await tap(runNow)
    await expect(at('phone-job-notice')).toHaveText('It did not start. The run below says why.', { timeout: 20_000 })
    await expect(at('phone-job-run')).toHaveAttribute('data-status', 'failed')
    await expect(at('phone-job-run')).toContainText('there is no bot "gone-bot"')
    await shot(phone, 'job-failed')
    // deleted on the Mac while it is open
    expect((await api('DELETE', '/v1/crons/no-bot')).status).toBe(200)
    await expect(at('phone-job-gone')).toBeVisible({ timeout: 10_000 })
    await phone.goBack()
    await expect(at('phone-job-row')).toHaveCount(14)
    await phone.goBack()
    await expect(at('phone-jobs-panel')).toHaveCount(0)
    await expect(at('phone-session-list')).toBeVisible()

    // the tab bar over an open job goes all the way back to the sessions
    await tap(at('phone-list-more'))
    await tap(at('phone-jobs-entry'))
    await tap(row('failing'))
    await expect(detail).toBeVisible()
    await tap(phone.locator('.phone-tabbar button').first())
    await expect(at('phone-jobs-panel')).toHaveCount(0)
    await phone.waitForTimeout(500)
    await expect(at('phone-jobs-panel')).toHaveCount(0)

    // Board, Map, Usage or the Dock opened over a job: ✕ and the List tab go where the panel was opened from, not to Autocron
    const tabs = phone.locator('.phone-tabbar button')
    const openJob = async (): Promise<void> => {
        await at('phone-list-more').click()
        await at('phone-jobs-entry').click()
        await row('failing').click()
        await expect(detail).toBeVisible()
    }
    const noAutocron = async (why: string): Promise<void> => {
        await phone.waitForTimeout(400)
        await expect(at('phone-jobs-panel'), why).toHaveCount(0)
    }
    await openJob()
    await tabs.nth(2).click()
    await expect(at('phone-board-panel')).toBeVisible()
    await at('phone-board-close').click()
    await noAutocron('Board ✕, from the list')
    await expect(at('phone-board-panel')).toHaveCount(0)
    await expect(at('phone-session-list')).toBeVisible()
    await openJob()
    await tabs.nth(3).click()
    await expect(at('phone-map-panel')).toBeVisible()
    await tabs.nth(0).click()
    await noAutocron('Map, then List, from the list')
    await expect(at('phone-map-panel')).toHaveCount(0)
    // from a session's drawer
    await phone.goto(`${base}?session=plain&view=terminal`)
    const onSession = (): string | null => new URL(phone.url()).searchParams.get('session')
    await at('phone-menu-button').click()
    await openJob()
    await tabs.nth(2).click()
    await at('phone-board-close').click()
    await noAutocron('Board ✕, from a session')
    expect(onSession()).toBe('plain')
    await at('phone-menu-button').click()
    await openJob()
    await tabs.nth(0).click()
    await noAutocron('List, from a session')
    expect(onSession()).toBeNull()
    await phone.goBack()
    await noAutocron('Back after List')
    expect(onSession()).toBe('plain')
    // wide: the list and its menu stay beside the job, with a session and without
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: true })
    for (const session of ['plain', null]) {
        await phone.goto(session ? `${base}?session=${session}&view=terminal` : base)
        for (const [entry, panel, close] of [['phone-usage-entry', 'phone-usage-panel', 'phone-usage-close'], ['phone-dock-entry', 'phone-dock-panel', 'phone-dock-close']] as const) {
            await openJob()
            await at('phone-list-more').click()
            await at(entry).click()
            await expect(at(panel)).toBeVisible()
            await at(close).click()
            await noAutocron(`${entry} ✕, wide, ${session}`)
            await expect(at(panel)).toHaveCount(0)
            expect(onSession()).toBe(session)
        }
        await openJob()
        await tabs.nth(2).click()
        await expect(at('phone-board-panel')).toBeVisible()
        await tabs.nth(0).click()
        await noAutocron(`Board, then List, wide, ${session}`)
        await expect(at('phone-board-panel')).toHaveCount(0)
        expect(onSession()).toBe(session)
    }
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 2, mobile: true })

    // a device that can only watch
    const code = (await page.evaluate(() => window.api.startPhonePairing('watch'))) as unknown as { pairing?: { code: string } }
    const { phone: watcher } = await openPhone(app, base, 't1042-watch', false)
    expect(await watcher.evaluate(async (given) => (await fetch('/api/phone/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: given, label: 'Watcher' }) })).status, code.pairing!.code)).toBe(200)
    await watcher.reload()
    await watcher.getByTestId('phone-list-more').click()
    await watcher.getByTestId('phone-jobs-entry').click()
    await watcher.locator('[data-job-id="quick"]').click()
    await expect(watcher.getByTestId('phone-job-run').first()).toBeVisible()
    await expect(watcher.getByTestId('phone-job-run-now')).toHaveCount(0)
    await expect(watcher.getByTestId('phone-job-detail')).toContainText('This device can only watch.')
})

test('T1042 no jobs yet', async () => {
    test.setTimeout(120_000)
    const [home, apiHome] = [temp('home'), temp('api')]
    const statusFile = path.join(apiHome, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, HostName: 'june', DNSName: 'june.tail1234.ts.net.', OS: 'macOS' }, User: { '42': { LoginName: OWNER } } }))
    ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T1042WS', path: home, sessions: [{ id: 'plain', name: '평범한 세션' }] }], {
        settings: { phone: { enabled: true, port: 0 } }, env: { HOME: home, CLIMANAGER_HOME: apiHome, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile }
    })
    await expect.poll(() => ctx!.page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const { phone } = await openPhone(ctx.app, `http://127.0.0.1:${(await ctx.page.evaluate(() => window.api.getPhoneState())).port}/`, 't1042-empty', true)
    await phone.getByTestId('phone-list-more').click()
    await phone.getByTestId('phone-jobs-entry').click()
    await expect(phone.getByTestId('phone-jobs-empty')).toBeVisible()
    await shot(phone, 'empty')
    await phone.getByTestId('phone-jobs-close').click()
    await expect(phone.getByTestId('phone-jobs-panel')).toHaveCount(0)
})
