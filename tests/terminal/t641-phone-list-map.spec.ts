import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { SessionRelation } from '../../src/shared/types'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, termText } from './helpers'
import { rowsStandStill } from './fixtures/phone-rows'

/**
 * T641 — fb-1218b on a 390×844 touch phone (CDP touch, scale 3, the owner's serve header — T500's way), light theme:
 *  130dad44  the list head's search close × is the 🔍's size and place: no dark square around it, centred on the title's
 *            line, a 44px target still; a press shows a disc inside the head line, not the 44px square past it.
 *  bbc5ac84  Tree: a row with sessions under it folds and unfolds them (▸/▾), says `+N` while folded, and the phone keeps
 *            the folds across a reload. A folded row over the open session is marked (the Mac's holdsActive); «Not in a
 *            tree» rows line their dots up with the tree's.
 *  7bf143b5  Map › All runs left to right — a level per column, siblings stacked — and opens at a zoom that fits the width,
 *            down to 80% (fb-1220 4741101f): past that it scrolls sideways.
 *  24b6f03b  the answer foot's icons sit closer: each a 44px target, none over another, the same step between all of them.
 * Fails on the code before it. `T641_SHOTS=<dir>` saves `<report id8>-<screen>-<T641_LABEL>.png` before the checks.
 */

const SHOTS = process.env.T641_SHOTS
const LABEL = process.env.T641_LABEL ?? 'after'
const OWNER = 'owner-t641@example.com'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const CHIEF = 's-t641-chief'
const LEAD_A = 's-t641-lead-a'
const LEAD_B = 's-t641-lead-b'
const WORKER = 's-t641-worker'
const HELPER = 's-t641-helper'
const WORKER_B = 's-t641-worker-b'
const SOLO = 's-t641-solo'
const AGENT = '64100000-0000-4000-8000-00000000a641'
const CONVERSATION = '00000000-0000-4000-8000-0000000a0641'
const RELATIONS: SessionRelation[] = [
    { from: CHIEF, to: LEAD_A, kind: 'opened', at: 1 },
    { from: CHIEF, to: LEAD_B, kind: 'opened', at: 2 },
    { from: LEAD_A, to: WORKER, kind: 'opened', at: 3 },
    { from: LEAD_A, to: HELPER, kind: 'opened', at: 4 },
    { from: LEAD_B, to: WORKER_B, kind: 'opened', at: 5 }
]
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function launch(withAgent = false): Promise<{ app: ElectronApplication; port: number }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t641-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CONVERSATION}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    const start = Date.now() - 3_600_000
    const rows = [
        { type: 'user', text: 'Plan the guard for the parser' },
        { type: 'assistant', text: 'The parser needs a guard on empty input. It returns early with a clear error.' },
        { type: 'user', text: 'And the tests?' },
        { type: 'assistant', text: 'Two tests: one for the empty case and one for a very long line.' }
    ]
    fs.writeFileSync(transcript, rows.map((row, i) => JSON.stringify({ type: row.type, uuid: `u-${i}`, parentUuid: i ? `u-${i - 1}` : null, timestamp: new Date(start + i * 10_000).toISOString(), sessionId: CONVERSATION, cwd: project, message: { role: row.type, content: row.type === 'user' ? row.text : [{ type: 'text', text: row.text }] } })).join('\n') + '\n')
    const agent = withAgent ? [{ id: AGENT, name: 'T641 agent', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }] : []
    result = await launchAppWithWorkspaces(
        [{
            id: 'ws-t641',
            name: 'T641 project',
            path: project,
            sessions: [
                { id: CHIEF, name: 'T641 chief' },
                { id: LEAD_A, name: 'T641 lead A' },
                { id: LEAD_B, name: 'T641 lead B' },
                { id: WORKER, name: 'T641 worker' },
                { id: HELPER, name: 'T641 helper' },
                { id: WORKER_B, name: 'T641 worker B' },
                { id: SOLO, name: 'T641 solo' },
                ...agent
            ]
        }],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            config: { sessionRelations: RELATIONS },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    if (withAgent) await expect.poll(async () => (await termText(page, AGENT)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)
    return { app, port: (await page.evaluate(() => window.api.getPhoneState())).port ?? 0 }
}

async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't641-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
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

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

const row = (id: string) => `[data-testid="phone-session-row"][data-session-id="${id}"]`

test('T641 130dad44: the search close × sits where the 🔍 sat, the same size, no dark square, a 44px target', async () => {
    test.setTimeout(120_000)
    const { app, port } = await launch()
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.getByTestId('phone-session-list')).toBeVisible({ timeout: 20_000 })
    const toggle = phone.getByTestId('phone-list-search-toggle')
    const measure = () =>
        toggle.evaluate((button) => {
            const head = button.parentElement!.getBoundingClientRect()
            const title = button.parentElement!.querySelector('.phone-list-title')!.getBoundingClientRect()
            const r = button.getBoundingClientRect()
            const icon = button.querySelector('svg')!.getBoundingClientRect()
            return {
                button: { x: r.left, y: r.top, w: r.width, h: r.height },
                icon: { x: icon.left + icon.width / 2, y: icon.top + icon.height / 2, w: icon.width, h: icon.height },
                headH: head.height,
                titleMid: title.top + title.height / 2,
                background: getComputedStyle(button).backgroundColor
            }
        })
    const closed = await measure()
    await tap(cdp, phone, '[data-testid="phone-list-search-toggle"]')
    await expect(phone.getByTestId('phone-list-search')).toBeVisible()
    await phone.getByTestId('phone-list-search').blur()
    await shot(phone, '130dad44-list-search')
    const open = await measure()
    const detail = JSON.stringify({ closed, open })
    expect.soft(open.icon.w, `× the 🔍's size ${detail}`).toBeCloseTo(closed.icon.w, 0)
    expect.soft(Math.abs(open.icon.x - closed.icon.x), `× where the 🔍 was ${detail}`).toBeLessThanOrEqual(1)
    expect.soft(Math.abs(open.icon.y - open.titleMid), `× on the title's line ${detail}`).toBeLessThanOrEqual(2)
    expect.soft(open.headH, `the head keeps its height ${detail}`).toBeCloseTo(closed.headH, 0)
    expect.soft(open.background, `no square behind the × ${detail}`).toBe(closed.background)
    expect.soft(open.button.w, `44px target ${detail}`).toBeGreaterThanOrEqual(44)
    expect.soft(open.button.h, `44px target ${detail}`).toBeGreaterThanOrEqual(44)
    // a press shows a disc inside the head line, not a 44px square past it (PR #412 review)
    const pressed = await phone.evaluate(async () => {
        const button = document.querySelector('[data-testid="phone-list-search-toggle"]')!
        const style = getComputedStyle(button)
        return { color: style.backgroundColor, image: style.backgroundImage }
    })
    expect.soft(pressed.image, `no press background yet ${JSON.stringify(pressed)}`).toBe('none')
    const node = await cdp.send('DOM.getDocument').then((doc) => cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '[data-testid="phone-list-search-toggle"]' }))
    await cdp.send('CSS.enable')
    await cdp.send('CSS.forcePseudoState', { nodeId: node.nodeId, forcedPseudoClasses: ['active'] })
    const active = await toggle.evaluate((button) => ({ color: getComputedStyle(button).backgroundColor, image: getComputedStyle(button).backgroundImage }))
    expect.soft(active.color, `pressed: no square ${JSON.stringify(active)}`).toBe('rgba(0, 0, 0, 0)')
    expect.soft(active.image, `pressed: a disc ${JSON.stringify(active)}`).toMatch(/radial-gradient/)
    await cdp.send('CSS.forcePseudoState', { nodeId: node.nodeId, forcedPseudoClasses: [] })
    // the × still closes the search
    await tap(cdp, phone, '[data-testid="phone-list-search-toggle"]')
    await expect(phone.getByTestId('phone-list-search')).toHaveCount(0)
})

test('T641 bbc5ac84: Tree rows fold their branch (▸/▾, +N) and the phone keeps the folds after a reload', async () => {
    test.setTimeout(150_000)
    const { app, port } = await launch()
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.getByTestId('phone-session-list')).toBeVisible({ timeout: 20_000 })
    await tap(cdp, phone, '[data-testid="phone-tab-tree"]')
    await expect(phone.locator(row(WORKER))).toBeVisible()
    const fold = (id: string) => phone.locator(`[data-testid="phone-tree-fold"][data-session-id="${id}"]`)
    await shot(phone, 'bbc5ac84-tree-open')
    // «Not in a tree» rows line their dots up with the tree's (PR #412 review)
    const dotX = (id: string) => phone.locator(`${row(id)} .phone-dot`).evaluate((el) => el.getBoundingClientRect().left)
    expect.soft(await dotX(SOLO), 'loose row dot under the root dot').toBeCloseTo(await dotX(CHIEF), 0)
    // only the rows with sessions under them fold
    await expect(fold(CHIEF)).toHaveAttribute('aria-expanded', 'true')
    await expect(fold(LEAD_A)).toHaveAttribute('aria-expanded', 'true')
    await expect(fold(LEAD_B)).toHaveAttribute('aria-expanded', 'true')
    await expect(fold(WORKER)).toHaveCount(0)
    await expect(fold(SOLO)).toHaveCount(0)
    const box = (await fold(LEAD_A).boundingBox())!
    expect(box.width, JSON.stringify(box)).toBeGreaterThanOrEqual(44)
    expect(box.height, JSON.stringify(box)).toBeGreaterThanOrEqual(44)

    await tap(cdp, phone, `[data-testid="phone-tree-fold"][data-session-id="${LEAD_A}"]`)
    await expect(phone.locator(row(WORKER))).toHaveCount(0)
    await expect(phone.locator(row(HELPER))).toHaveCount(0)
    await expect(fold(LEAD_A)).toHaveAttribute('aria-expanded', 'false')
    await expect(phone.locator(`[data-tree-hidden-count="${LEAD_A}"]`)).toHaveText('+2')
    // the fold is not a tap on the row: no session opened
    await expect(phone.getByTestId('phone-session')).toHaveCount(0)
    await expect(phone.locator(row(WORKER_B))).toBeVisible()
    await shot(phone, 'bbc5ac84-tree-folded')

    // the chief folds the whole tree; its count is what is under it
    await tap(cdp, phone, `[data-testid="phone-tree-fold"][data-session-id="${CHIEF}"]`)
    await expect(phone.locator(`[data-tree-hidden-count="${CHIEF}"]`)).toHaveText('+5')
    await expect(phone.locator(row(LEAD_B))).toHaveCount(0)
    await tap(cdp, phone, `[data-testid="phone-tree-fold"][data-session-id="${CHIEF}"]`)
    await expect(phone.locator(row(LEAD_B))).toBeVisible()
    // lead A stayed folded inside it
    await expect(phone.locator(row(WORKER))).toHaveCount(0)

    // the search still finds a folded session; closing it brings the folds back
    await tap(cdp, phone, '[data-testid="phone-list-search-toggle"]')
    await phone.getByTestId('phone-list-search').fill('worker')
    await expect(phone.locator(row(WORKER))).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-list-search-toggle"]')
    await expect(phone.locator(row(WORKER))).toHaveCount(0)

    // the open session inside a folded branch: the folded row says it holds it (the Mac's holdsActive)
    await tap(cdp, phone, `[data-testid="phone-tree-fold"][data-session-id="${LEAD_A}"]`)
    await rowsStandStill(phone)
    await tap(cdp, phone, row(WORKER))
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${WORKER}"]`)).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await expect(phone.locator(row(LEAD_A))).toBeVisible()
    await tap(cdp, phone, `[data-testid="phone-tree-fold"][data-session-id="${LEAD_A}"]`)
    await expect(phone.locator(row(WORKER))).toHaveCount(0)
    await expect(phone.locator(`[data-tree-holds-active="${LEAD_A}"]`)).toHaveCount(1)
    await expect(phone.locator(`[data-tree-holds-active="${LEAD_B}"]`)).toHaveCount(0)
    await shot(phone, 'bbc5ac84-tree-holds-active')

    await phone.reload()
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${WORKER}"]`)).toBeVisible({ timeout: 20_000 })
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await expect(phone.getByTestId('phone-session-list')).toBeVisible()
    await expect(phone.locator(row(LEAD_A))).toBeVisible()
    await expect(phone.locator(row(WORKER))).toHaveCount(0)
    await expect(fold(LEAD_A)).toHaveAttribute('aria-expanded', 'false')
    await tap(cdp, phone, `[data-testid="phone-tree-fold"][data-session-id="${LEAD_A}"]`)
    await expect(phone.locator(row(WORKER))).toBeVisible()
    await expect(phone.locator(`[data-tree-hidden-count="${LEAD_A}"]`)).toHaveCount(0)
})

test('T641 7bf143b5: Map › All runs left to right, at a fit no smaller than 80% (fb-1220)', async () => {
    test.setTimeout(120_000)
    const { app, port } = await launch()
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.getByTestId('phone-session-list')).toBeVisible({ timeout: 20_000 })
    await tap(cdp, phone, '[data-testid="phone-tab-map"]')
    await expect(phone.getByTestId('phone-map-mode-all')).toHaveAttribute('aria-selected', 'true')
    await expect(phone.locator('[data-testid="phone-map-node"]')).toHaveCount(7)
    await shot(phone, '7bf143b5-map-all')
    const centre = (id: string) =>
        phone.locator(`[data-testid="phone-map-node"][data-session-id="${id}"]`).evaluate((el) => {
            const r = el.getBoundingClientRect()
            return { x: r.left + r.width / 2, y: r.top + r.height / 2, right: r.right }
        })
    const [chief, leadA, leadB, worker, helper] = await Promise.all([CHIEF, LEAD_A, LEAD_B, WORKER, HELPER].map(centre))
    const detail = JSON.stringify({ chief, leadA, leadB, worker, helper })
    expect.soft(leadA.x, `a level per column ${detail}`).toBeGreaterThan(chief.x + 20)
    expect.soft(worker.x, `a level per column ${detail}`).toBeGreaterThan(leadA.x + 20)
    expect.soft(leadB.x, `siblings in one column ${detail}`).toBeCloseTo(leadA.x, 0)
    expect.soft(helper.x, `siblings in one column ${detail}`).toBeCloseTo(worker.x, 0)
    expect.soft(helper.y, `siblings stacked ${detail}`).toBeGreaterThan(worker.y + 20)
    expect.soft(leadA.y, `a parent between its children ${detail}`).toBeCloseTo((worker.y + helper.y) / 2, 0)
    // fb-1220 4741101f: the fit stops at 80% — three columns of wider pills scroll sideways instead of shrinking
    const canvas = await phone.getByTestId('phone-map-canvas').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
    await expect(phone.getByTestId('phone-map-zoom-level')).toHaveText('80%')
    expect.soft(canvas.scroll, `sideways scroll past the phone ${JSON.stringify(canvas)}`).toBeGreaterThan(canvas.client)
    expect.soft(chief.x, `the first column starts inside the phone ${detail}`).toBeGreaterThan(0)
})

test('T641 24b6f03b: the answer foot icons sit closer, each still a 44px target, none over another', async () => {
    test.setTimeout(180_000)
    const { app, port } = await launch(true)
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.locator(row(AGENT))).toBeVisible({ timeout: 20_000 })
    await tap(cdp, phone, row(AGENT))
    const answer = phone.locator('[data-testid="chat-turn"][data-role="assistant"]').last()
    await expect(answer).toBeVisible({ timeout: 15_000 })
    await answer.scrollIntoViewIfNeeded()
    await shot(phone, '24b6f03b-chat-foot')
    const foot = await answer.locator('.chat-turn-foot').evaluate((element) => {
        const box = (el: Element) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } }
        return Array.from(element.querySelectorAll('button')).map((button) => ({ id: button.getAttribute('data-testid'), button: box(button), icon: box(button.querySelector('svg')!) }))
    })
    const detail = JSON.stringify(foot)
    expect(foot.length, detail).toBeGreaterThanOrEqual(4)
    const sorted = [...foot].sort((a, b) => a.button.x - b.button.x)
    const gaps: number[] = []
    for (let i = 1; i < sorted.length; i++) {
        expect(sorted[i].button.x, `no overlap ${detail}`).toBeGreaterThanOrEqual(sorted[i - 1].button.x + sorted[i - 1].button.w - 0.5)
        // Reply has its word after its icon (b7e9d057)
        if (sorted[i - 1].id !== 'chat-reply') gaps.push(sorted[i].icon.x - (sorted[i - 1].icon.x + sorted[i - 1].icon.w))
    }
    for (const { button } of foot) {
        expect(button.w, `44px wide ${detail}`).toBeGreaterThanOrEqual(44)
        expect(button.h, `44px tall ${detail}`).toBeGreaterThanOrEqual(44)
    }
    // the space you see between two icons: one step all along, at most 28px (was 32 inside the copy group, 39 to Reply in thread)
    expect.soft(Math.max(...gaps), `visible gap ${JSON.stringify(gaps)}`).toBeLessThanOrEqual(28)
    expect.soft(Math.max(...gaps) - Math.min(...gaps), `one step ${JSON.stringify(gaps)}`).toBeLessThanOrEqual(1)
})
