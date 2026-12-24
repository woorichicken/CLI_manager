import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { SessionRelation } from '../../src/shared/types'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal } from './helpers'

/**
 * The phone map's reports of 2026-12-24, on the reporter's screen (344×746, CDP touch, the owner's serve header) with 93
 * sessions of long Korean names:
 *  T1052  a8bbce81  Around | All are two equal halves of the width, a long name cut inside its own half.
 *         5576063a  Around draws at least twelve beside and twelve below, unfolds the rest in place, scrolls only up and
 *                   down, opens with the session it is about in view and leaves a finger's scroll alone.
 *  T1053  860d5f2c  a session is found by its words (an NFD name too) and tapped with the keyboard up: All scrolls to its
 *                   pill and marks it, Around puts it in the middle.
 *  T1054  6af83667  the leads float at the right edge of All: a tap lands on a lead's sessions, the one on screen is
 *                   marked, and scrolling, zooming, tapping a pill still work.
 * All three fail on the code before. `T1052_SHOTS=<dir>` saves `<T1052_LABEL>-<screen>-<light|dark>.png`; `T1052_BEFORE=1`
 * (with CLIMANAGER_TEST_APP_ROOT at the old build) only takes the captures the old screen has.
 */

const SHOTS = process.env.T1052_SHOTS
const LABEL = process.env.T1052_LABEL ?? 'after'
const BEFORE = process.env.T1052_BEFORE === '1'
const OWNER = 'owner-t1052@example.com'
const MOCK = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box`
const WIDTH = 344
const HEIGHT = 746
const KEYBOARD_HEIGHT = 416

interface Seed {
    id: string
    name: string
    role?: string
    initialCommand?: string
    cliToolName?: string
}
const sessions: Seed[] = []
const relations: SessionRelation[] = []
const add = (id: string, name: string, parent: string | null = null, extra: Partial<Seed> = {}): string => {
    sessions.push({ id, name, ...extra })
    if (parent) relations.push({ from: parent, to: id, kind: 'opened', at: relations.length + 1 })
    return id
}

const CHIEF = add('s-chief', '총괄 — 오늘 배정과 결정', null, { role: 'lead' })
const LEAD_NAMES = ['공모전 팀장 — 접수·심사·제출', 'CLI Manager 폰 연결 팀장', '카드뉴스 템플릿 정리 팀장', '이벤트 상시 운영 팀장 (june)', 'OPS 검토실 연동과 배포 팀장', '랜딩 페이지 문구 개편 팀장']
const WORK_NAMES = ['조사: 결제 모듈 (환불·부분 취소 규칙)', '구현: 검토실 목록 정렬과 묶음 보기', 'QA: 폰 344 폭에서 긴 이름 잘림 확인', '문서: 배포 절차와 되돌리는 방법 정리', '레퍼런스 브랜드 키트 비교와 요약', '핸드폰 파일·주제 + 자료 모으기']
const LEADS = LEAD_NAMES.map((name, i) => add(`s-lead-${i}`, name, CHIEF, { role: 'lead' }))
LEADS.forEach((lead, i) => WORK_NAMES.forEach((name, j) => add(`s-work-${i}-${j}`, `${name} ${i + 1}-${j + 1}`, lead)))
const ME = add('s-me', '기획: 최적화 by 모델 배분과 노력 단계 정하기', CHIEF)
const SIBLINGS = Array.from({ length: 8 }, (_, i) => add(`s-side-${i}`, `${['Devin 메일 확인과 답장 초안', '스탠드업 메모장 이름표 정리', 'AI 구독 혜택 카드 비교표'][i % 3]} ${i + 1}`, CHIEF))
const CHILDREN = Array.from({ length: 14 }, (_, i) => add(`s-child-${i}`, `${['OPS X 원고·이어 쓰기와 검수', '모델별 비용 표 다시 재기', '노력 단계별 답 비교 묶음'][i % 3]} ${i + 1}`, ME))
add('s-grand-0', '비용 표 검산 도우미 1', CHILDREN[1])
add('s-grand-1', '비용 표 검산 도우미 2', CHILDREN[1])
const TOPS = ['이벤트 인스타 상시 신청과 당첨 확인', 'content-scout 1224 주제 모으기', 'AX 강의 목차·예제 정리'].map((name, i) => add(`s-top-${i}`, name))
TOPS.forEach((top, i) => Array.from({ length: 4 }, (_, j) => add(`s-under-${i}-${j}`, `${WORK_NAMES[(i + j) % WORK_NAMES.length]} T${i + 1}-${j + 1}`, top)))
Array.from({ length: 8 }, (_, i) => add(`s-loose-${i}`, `혼자 연 세션 메모와 확인 ${i + 1}`))
const NFD = add('s-nfd', '회고 묶음 — 십이월 셋째 주'.normalize('NFD'))
const HOME = add('s-home', '터미널')

const ASK = 's-work-2-3'
const BUSY = 's-child-13'
const DONE = 's-side-7'
for (const [id, work] of [[ASK, 0], [BUSY, 600_000], [DONE, 2_500]] as const) {
    Object.assign(sessions.find((session) => session.id === id)!, { initialCommand: work ? `${MOCK} --work-ms ${work}` : MOCK, cliToolName: 'claude' })
}
const OUTLINE = [CHIEF, ...LEADS, ...TOPS]

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function launch(): Promise<{ app: ElectronApplication; port: number }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1052-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces([{ id: 'ws-t1052', name: '작업실', path: project, sessions }], {
        settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false, showSessionStatus: true },
        config: { sessionRelations: relations, recentSessions: [HOME] },
        env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
    })
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await setMainWindowSeen(result, false)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 30_000 }).toBe(true)
    for (const [id, words] of [[ASK, 'ASK'], [BUSY, 'go'], [DONE, 'go']]) {
        await expect.poll(() => termText(page, id), { timeout: 60_000 }).toContain('❯')
        await writeToTerminal(page, id, `${words}\r`)
    }
    return { app, port: (await page.evaluate(() => window.api.getPhoneState())).port ?? 0 }
}

async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: o.width, height: o.height, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't1052-phone', owner: OWNER, width: WIDTH, height: HEIGHT })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await setHeight(cdp, HEIGHT)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

const setHeight = (cdp: CDPSession, height: number) =>
    cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })

async function tapAt(cdp: CDPSession, page: Page, at: { x: number; y: number }): Promise<void> {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}
async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    expect(await page.evaluate(([s, x, y]) => !!document.elementFromPoint(x as number, y as number)?.closest(s as string), [selector, at.x, at.y]), `${selector} is on top where it is tapped`).toBe(true)
    await tapAt(cdp, page, at)
}
async function swipe(cdp: CDPSession, page: Page, from: { x: number; y: number }, dx: number, dy: number): Promise<void> {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
    for (let i = 1; i <= 12; i++) {
        await page.waitForTimeout(16)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (dx * i) / 12, y: from.y + (dy * i) / 12 }] })
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(500)
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => {
            document.documentElement.dataset.phoneTheme = t
            document.documentElement.classList.toggle('dark', t === 'dark')
        }, theme)
        await page.waitForTimeout(250)
        await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}-${theme}.png`) })
    }
    await page.evaluate(() => {
        document.documentElement.dataset.phoneTheme = 'light'
        document.documentElement.classList.remove('dark')
    })
}

const id = (testId: string) => `[data-testid="${testId}"]`
const pill = (sessionId: string) => `${id('phone-map-node')}[data-session-id="${sessionId}"]`
const outlineRow = (sessionId: string) => `${id('phone-map-outline-row')}[data-session-id="${sessionId}"]`
const scrolled = (page: Page) => page.getByTestId('phone-map-canvas').evaluate((el) => ({ left: el.scrollLeft, top: el.scrollTop, width: el.scrollWidth, height: el.scrollHeight, clientWidth: el.clientWidth, clientHeight: el.clientHeight }))
const insideCanvas = (page: Page, sessionId: string) =>
    page.locator(pill(sessionId)).evaluate((el) => {
        const box = el.getBoundingClientRect()
        const canvas = el.closest('[data-testid="phone-map-canvas"]')!.getBoundingClientRect()
        const x = box.left + box.width / 2
        const y = box.top + box.height / 2
        return x > canvas.left && x < canvas.right && y > canvas.top && y < canvas.bottom
    })

async function openMap(app: ElectronApplication, port: number): Promise<{ phone: Page; cdp: CDPSession }> {
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/?session=${ME}&view=terminal`)
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', ME, { timeout: 30_000 })
    await tap(cdp, phone, id('phone-tab-map'))
    await expect(phone.locator(pill(ME))).toHaveAttribute('data-role', 'center', { timeout: 15_000 })
    // the waiting session's alert covers the map's head until it is dismissed
    const alert = phone.getByTestId('phone-droplet-close')
    await alert.waitFor({ timeout: 8_000 }).then(() => tap(cdp, phone, id('phone-droplet-close'))).catch(() => undefined)
    await expect(alert).toHaveCount(0)
    return { phone, cdp }
}
async function openAll(phone: Page, cdp: CDPSession): Promise<void> {
    await tap(cdp, phone, id('phone-map-mode-all'))
    await expect(phone.getByTestId('phone-map-node')).toHaveCount(sessions.length)
}

test('T1052 a8bbce81 · 5576063a: two equal halves; Around draws many, unfolds the rest, and opens on its session', async () => {
    test.setTimeout(300_000)
    expect(sessions).toHaveLength(93)
    const { app, port } = await launch()
    const { phone, cdp } = await openMap(app, port)
    await expect(phone.locator(pill(BUSY))).toHaveAttribute('data-state', 'working', { timeout: 20_000 }).catch(() => undefined)
    await shot(phone, 'around')
    if (BEFORE) {
        await openAll(phone, cdp)
        await shot(phone, 'all')
        await phone.getByTestId('phone-map-canvas').evaluate((el) => el.scrollTo({ top: 1500 }))
        await shot(phone, 'all-middle')
        return
    }

    const halves = async (where: string): Promise<void> => {
        const [around, all] = await Promise.all(['phone-map-mode-around', 'phone-map-mode-all'].map(async (one) => (await phone.getByTestId(one).boundingBox())!))
        expect(Math.abs(around.width - all.width), where).toBeLessThan(1)
        expect(around.width + all.width, where).toBeGreaterThan(WIDTH * 0.85)
        expect(around.x + around.width, where).toBeLessThanOrEqual(all.x)
        expect(Math.min(around.height, all.height), where).toBeGreaterThanOrEqual(44)
    }
    await halves('Around')
    expect(await phone.getByTestId('phone-map-mode-around').evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow), 'the long name is cut in its half').toBe('ellipsis')

    const drawn = (...roles: string[]) => phone.locator(roles.map((role) => `${id('phone-map-node')}[data-role="${role}"]`).join(', '))
    expect(await drawn('beside').count()).toBeGreaterThanOrEqual(12)
    expect(await drawn('below', 'deeper').count()).toBeGreaterThanOrEqual(12)
    expect(await insideCanvas(phone, ME), 'the middle one is in view before a touch').toBe(true)

    const expectTidy = async (): Promise<void> => {
        const found = await phone.getByTestId('phone-map-node').evaluateAll((nodes) => {
            const boxes = nodes.map((node) => ({ name: node.getAttribute('data-session-id'), box: node.getBoundingClientRect() }))
            const over = boxes.flatMap((a, i) => boxes.slice(i + 1).flatMap((b) => (a.box.left < b.box.right && b.box.left < a.box.right && a.box.top < b.box.bottom && b.box.top < a.box.bottom ? [`${a.name}/${b.name}`] : [])))
            return { over, outside: boxes.filter(({ box }) => box.left < 0 || box.right > window.innerWidth).map(({ name }) => name), low: Math.min(...boxes.map(({ box }) => box.height)) }
        })
        expect(found.over, 'pills on each other').toEqual([])
        expect(found.outside, 'pills off the side').toEqual([])
        expect(found.low).toBeGreaterThanOrEqual(44)
        const size = await scrolled(phone)
        expect(size.width, 'no sideways scroll').toBe(size.clientWidth)
    }
    await expectTidy()
    const readable = await phone.locator(pill('s-side-6')).locator('.phone-map-pill-name').evaluate((el) => el.scrollHeight <= el.clientHeight + 1)
    expect(readable, 'a 17-character name is whole').toBe(true)

    const more = (part: string) => `${id('phone-map-more')}[data-part="${part}"]`
    await phone.locator(more('beside')).scrollIntoViewIfNeeded()
    const held = await scrolled(phone)
    await phone.waitForTimeout(300)
    await tap(cdp, phone, more('beside'))
    await expect(drawn('beside')).toHaveCount(LEADS.length + SIBLINGS.length)
    expect((await scrolled(phone)).top, 'unfolding does not move the map').toBeCloseTo(held.top, 0)
    await phone.locator(more('below')).scrollIntoViewIfNeeded()
    await phone.waitForTimeout(300)
    await tap(cdp, phone, more('below'))
    await expect(drawn('below', 'deeper')).toHaveCount(CHILDREN.length + 2)
    await expect(phone.locator(more('below'))).toHaveText('Show fewer below')
    await expectTidy()
    await shot(phone, 'around-unfolded')

    await swipe(cdp, phone, { x: WIDTH / 2, y: 300 }, 0, 250)
    const rest = await scrolled(phone)
    await phone.waitForTimeout(6_000)
    expect((await scrolled(phone)).top, 'a refresh of the list leaves the finger’s place').toBeCloseTo(rest.top, 0)

    await openAll(phone, cdp)
    await halves('All')
    await shot(phone, 'all')
})

test('T1053 860d5f2c: a session is found by name with the keyboard up, in All and in Around', async () => {
    test.setTimeout(300_000)
    const { app, port } = await launch()
    const { phone, cdp } = await openMap(app, port)
    await openAll(phone, cdp)
    const search = phone.getByTestId('phone-map-search')
    const type = async (words: string): Promise<void> => {
        await tap(cdp, phone, id('phone-map-search-open'))
        await expect(search).toBeFocused()
        await setHeight(cdp, KEYBOARD_HEIGHT)
        await search.fill(words)
    }
    const results = () => phone.getByTestId('phone-map-result').evaluateAll((els) => els.map((el) => el.getAttribute('data-session-id')))

    await type('5-2 검토실')
    expect(await search.evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px')
    expect(await results()).toEqual(['s-work-4-1'])
    await search.fill('검토실')
    expect((await results()).length).toBeGreaterThan(5)
    const seen = await phone.getByTestId('phone-map-result').evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).filter((box) => box.top >= 0 && box.bottom <= window.innerHeight && box.height >= 44).length)
    expect(seen, 'whole results above the keyboard').toBeGreaterThanOrEqual(4)
    await shot(phone, 'search-keyboard')
    await search.fill('없는 이름')
    await expect(phone.getByTestId('phone-map-results')).toContainText('No session matches “없는 이름”.')

    await search.fill('셋째 회고')
    await tap(cdp, phone, `${id('phone-map-result')}[data-session-id="${NFD}"]`)
    await setHeight(cdp, HEIGHT)
    await expect(phone.getByTestId('phone-map-results')).toHaveCount(0)
    await expect(phone.locator(pill(NFD))).toHaveAttribute('data-found', 'true')
    await expect.poll(() => insideCanvas(phone, NFD)).toBe(true)
    await expect(phone.getByTestId('phone-map-mode-all')).toHaveAttribute('aria-selected', 'true')

    await type('5-2 검토실')
    await search.press('Enter')
    await setHeight(cdp, HEIGHT)
    await expect(phone.locator('[data-found]')).toHaveCount(1)
    await expect(phone.locator(pill('s-work-4-1'))).toHaveAttribute('data-found', 'true')
    await expect.poll(() => insideCanvas(phone, 's-work-4-1')).toBe(true)
    await shot(phone, 'search-found')

    await tap(cdp, phone, id('phone-map-mode-around'))
    await type('환불 3-1')
    await tap(cdp, phone, `${id('phone-map-result')}[data-session-id="s-work-2-0"]`)
    await setHeight(cdp, HEIGHT)
    await expect(phone.locator(pill('s-work-2-0'))).toHaveAttribute('data-role', 'center')
    await expect(phone.locator(pill(LEADS[2]))).toHaveAttribute('data-role', 'above')
    await expect.poll(() => insideCanvas(phone, 's-work-2-0')).toBe(true)

    await type('환불')
    await tap(cdp, phone, id('phone-map-search-cancel'))
    await expect(phone.getByTestId('phone-map-search')).toHaveCount(0)
    await expect(phone.locator(pill('s-work-2-0')), 'Cancel changes nothing').toHaveAttribute('data-role', 'center')
    await expect(phone.getByTestId('phone-map-panel')).toBeVisible()
})

test('T1054 6af83667: the leads float beside All, land on their sessions, and leave the map to the finger', async () => {
    test.setTimeout(300_000)
    const { app, port } = await launch()
    const { phone, cdp } = await openMap(app, port)
    await expect(phone.getByTestId('phone-map-outline'), 'Around has none').toHaveCount(0)
    await openAll(phone, cdp)
    const rail = phone.getByTestId('phone-map-outline-rail')
    const box = (await rail.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.x + box.width).toBeLessThanOrEqual(WIDTH)
    const zoom = (await phone.getByRole('group', { name: 'Zoom' }).boundingBox())!
    expect(box.y + box.height, 'clear of the zoom buttons').toBeLessThanOrEqual(zoom.y)
    await expect(phone.locator('.phone-map-rail-mark')).toHaveCount(OUTLINE.length)

    const current = () => phone.locator('.phone-map-rail-mark').evaluateAll((marks) => marks.findIndex((mark) => mark.hasAttribute('data-current')))
    await tap(cdp, phone, id('phone-map-outline-rail'))
    expect(await phone.getByTestId('phone-map-outline-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-session-id')).sort())).toEqual([...OUTLINE].sort())
    const order = await phone.getByTestId('phone-map-outline-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-session-id')!))
    await expect(phone.locator(outlineRow(LEADS[2]))).toContainText('6 under it · 1 waiting', { timeout: 20_000 })
    await expect(phone.locator(`${outlineRow(LEADS[2])} .phone-dot`)).toBeVisible()
    const list = (await phone.getByRole('dialog', { name: 'Leads' }).boundingBox())!
    expect(list.x).toBeGreaterThanOrEqual(0)
    expect(list.x + list.width).toBeLessThanOrEqual(WIDTH)
    expect(list.y + list.height, 'the open list leaves the zoom buttons').toBeLessThanOrEqual(zoom.y)
    await shot(phone, 'leads-open')

    for (const lead of [TOPS[1], LEADS[1]]) {
        if ((await rail.count()) > 0) await tap(cdp, phone, id('phone-map-outline-rail'))
        await phone.locator(outlineRow(lead)).scrollIntoViewIfNeeded()
        await tap(cdp, phone, outlineRow(lead))
        await expect(rail).toBeVisible()
        await expect.poll(() => insideCanvas(phone, lead), { message: `${lead} is in view` }).toBe(true)
        const under = sessions.filter((session) => relations.some((pair) => pair.from === lead && pair.to === session.id)).map((session) => session.id)
        const inView = await Promise.all(under.map((one) => insideCanvas(phone, one)))
        expect(inView.filter(Boolean).length, `sessions under ${lead} in view`).toBeGreaterThanOrEqual(3)
        expect(order[await current()]).toBe(lead)
    }
    await shot(phone, 'leads-jumped')

    const marks = new Set<number>()
    for (let i = 0; i < 40; i++) {
        marks.add(await current())
        const at = await scrolled(phone)
        if (at.top + at.clientHeight >= at.height - 1) break
        await swipe(cdp, phone, { x: 120, y: 560 }, 0, -330)
    }
    expect(marks.size, 'the mark follows the finger down the map').toBeGreaterThan(4)

    await phone.getByTestId('phone-map-canvas').evaluate((el) => el.scrollTo({ left: 0, top: 900 }))
    await phone.waitForTimeout(300)
    // a lead picked by name stays marked until the map moves, by a finger that starts on the rail or by a wheel
    const picked = order.indexOf(LEADS[0])
    for (const move of ['rail', 'wheel'] as const) {
        await tap(cdp, phone, id('phone-map-outline-rail'))
        await phone.locator(outlineRow(LEADS[0])).scrollIntoViewIfNeeded()
        await tap(cdp, phone, outlineRow(LEADS[0]))
        await expect.poll(current, { message: `${move}: the picked lead` }).toBe(picked)
        const landed = await scrolled(phone)
        await tap(cdp, phone, id('phone-map-outline-rail'))
        await expect(phone.locator(outlineRow(LEADS[0]))).toHaveAttribute('aria-current', 'true')
        expect((await scrolled(phone)).top, 'the open list leaves the map where it is').toBe(landed.top)
        await tap(cdp, phone, id('phone-map-outline-close'))
        for (let i = 0; i < 4; i++) {
            const at = (await rail.boundingBox())!
            const on = { x: at.x + 24, y: at.y + at.height / 2 }
            if (move === 'rail') await swipe(cdp, phone, on, 0, -260)
            else await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...on, deltaX: 0, deltaY: 400 })
            await phone.waitForTimeout(150)
        }
        expect((await scrolled(phone)).top, `${move}: the map moved`).toBeGreaterThan(landed.top + 400)
        expect(await current(), `${move}: the mark follows the map`).not.toBe(picked)
    }
    await phone.getByTestId('phone-map-canvas').evaluate((el) => el.scrollTo({ left: 0, top: 900 }))
    await phone.waitForTimeout(300)
    const railNow = (await rail.boundingBox())!
    const start = await scrolled(phone)
    await swipe(cdp, phone, { x: railNow.x + 24, y: railNow.y + railNow.height / 2 }, -200, 0)
    const moved = await scrolled(phone)
    expect(moved.left, 'a swipe that starts on the rail still scrolls the map').toBeGreaterThan(start.left + 60)
    await swipe(cdp, phone, { x: 6, y: 400 }, 220, 0)
    expect((await scrolled(phone)).left, 'and one from the left edge').toBeLessThan(moved.left - 60)
    await expect(phone.getByTestId('phone-app')).toHaveAttribute('data-drawer', 'closed')
    await expect(phone.getByTestId('phone-map-outline-row')).toHaveCount(0)

    const level = await phone.getByTestId('phone-map-zoom-level').textContent()
    await tap(cdp, phone, id('phone-map-zoom-in'))
    await expect(phone.getByTestId('phone-map-zoom-level')).not.toHaveText(level!)
    await tap(cdp, phone, id('phone-map-zoom-out'))

    // a lead's pill half out of the open list's left side
    await phone.getByTestId('phone-map-canvas').evaluate((el) => el.scrollTo({ left: 170, top: 700 }))
    await phone.waitForTimeout(300)
    await tap(cdp, phone, id('phone-map-outline-rail'))
    await expect(phone.getByRole('dialog', { name: 'Leads' })).toBeVisible()
    const spot = await phone.getByTestId('phone-map-node').evaluateAll((nodes) => {
        for (const node of nodes) {
            const r = node.getBoundingClientRect()
            const x = r.left + 20
            const y = r.top + r.height / 2
            const canvas = node.closest('[data-testid="phone-map-canvas"]')!.getBoundingClientRect()
            if (x > 4 && y > canvas.top + 20 && y < canvas.bottom - 20 && document.elementFromPoint(x, y)?.closest('[data-testid="phone-map-node"]') === node) return { at: { x, y }, id: node.getAttribute('data-session-id')! }
        }
        return null
    })
    await tapAt(cdp, phone, spot!.at)
    await expect(phone.getByRole('dialog', { name: 'Leads' })).toHaveCount(0)
    await phone.waitForTimeout(300)
    await expect(phone.getByTestId('phone-map-panel'), 'a tap beside the open list only closes it').toBeVisible()
    await tapAt(cdp, phone, spot!.at)
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', spot!.id)
    await expect(phone.getByTestId('phone-map-panel')).toHaveCount(0)
})
