import { test, expect, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { APP_ROOT, closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T317 — fb-1204b chat, in the app (chat-mock as the agent, a second session writing in through the Control API so
 * «Agents» shows).
 *
 *  - f5f1634e «겹칠때는 이상하게 보이게 하지 말고 차라리 가로 스크롤»: in a narrow chat the row under the message box
 *    («Mine · Agents · Opus 5.5 · high · ctx») scrolled sideways — no chip on top of another, each on one line; a
 *    chip's panel opened at the far end of the scrolled row is drawn whole and on top (elementFromPoint), inside the
 *    window. Wide, the row does not scroll and its chips sit where they did (results/<label>/t317-row.json — the
 *    review compares the before build's numbers).
 *  - a2ac84b9 «키면 유지가 안되는데»: «Agents» turned on stays on when another session is shown and back, and after a
 *    restart (localStorage). Since fb-1205 2b12a31d it is one choice for every chat (T325): closing a session does not
 *    take it away.
 * T317_SHOTS=<folder> keeps `<folder>/<report id8>/<T317_LABEL or after>-*.png` before the checks.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T317_LABEL ?? 'after'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const id = (n: number): string => `00000000-0000-4000-8000-0000000d317${n}`

let result: LaunchResult | null = null
let relaunched: ElectronApplication | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (relaunched) await relaunched.close().catch(() => {})
    relaunched = null
    if (result) await closeApp(result)
    result = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const chat = (page: Page): Locator => page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible')

async function shot(page: Page, report: string, name: string): Promise<void> {
    const dir = process.env.T317_SHOTS
    if (!dir) return
    fs.mkdirSync(path.join(dir, report), { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, report, `${LABEL}-${name}.png`) })
}

interface Box { home: string; project: string; claudeDir: string; transcript: string }
function box(): Box {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t317-'))
    dirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${id(1)}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    return { home, project, claudeDir, transcript }
}

const WORKER = 't317-worker'
const LEAD = 't317-lead'
const OTHER = 't317-other'

function envOf(b: Box): Record<string, string> {
    return { CLAUDE_CONFIG_DIR: b.claudeDir, CODEX_HOME: path.join(b.home, 'codex'), CLIMANAGER_HOME: path.join(b.home, 'clim') }
}

async function open(b: Box): Promise<Page> {
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t317', name: 'T317 project', path: b.project, sessions: [
            { id: WORKER, name: 'T317 Worker', cliSessionId: id(1), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${b.transcript} --work-ms 300` },
            { id: LEAD, name: 'T317 Lead' },
            { id: OTHER, name: 'T317 Other' }
        ] }],
        { settings: { controlApi: { enabled: true, port: 0 } }, env: envOf(b) }
    )
    await resizeMainWindow(result.app, 1280, 800)
    await waitForBufferText(result.page, WORKER, 'Claude Code (mock)', 20_000)
    await showChat(result.page)
    return result.page
}

async function showChat(page: Page): Promise<void> {
    await page.getByText('T317 Worker', { exact: true }).first().click()
    if ((await page.getByTestId('view-toggle').getAttribute('data-mode')) !== 'chat') await page.getByTestId('view-toggle-chat').click()
    await expect(chat(page).getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
}

/** an answer (model, effort, usage recorded) and a message from the lead's session: every chip of the row is there */
async function fill(b: Box, page: Page): Promise<void> {
    const composer = chat(page).getByTestId('chat-composer')
    await composer.fill('first from me')
    await composer.press('Enter')
    await waitForBufferText(page, WORKER, 'ANSWER[1]: first from me', 10_000)
    const discovery = JSON.parse(fs.readFileSync(path.join(b.home, 'clim', 'control-api.json'), 'utf8')) as { url: string; token: string }
    const res = await fetch(`${discovery.url}/v1/sessions/${WORKER}/input`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't317', 'X-Caller-Session': LEAD },
        body: JSON.stringify({ text: '[Lead] status please' })
    })
    expect(res.status).toBe(200)
    await waitForBufferText(page, WORKER, 'Echo: [Lead] status please', 15_000)
    await expect(chat(page).getByTestId('chat-hide-agents')).toBeVisible({ timeout: 10_000 })
    await expect(chat(page).getByTestId('chat-model-chip')).toBeVisible({ timeout: 10_000 })
}

interface Row {
    width: number
    scrollWidth: number
    cardHeight: number
    /** spill: how far a chip's content runs past its own box (a squeezed chip draws its words over the next one) */
    chips: Array<{ name: string; left: number; right: number; top: number; bottom: number; height: number; spill: number }>
}

/** the row's chips, in the row's own coordinates (scroll included), and how they sit */
const readRow = (page: Page): Promise<Row> =>
    chat(page).locator('.chat-composer-status').evaluate((row) => {
        const edge = row.getBoundingClientRect()
        const card = row.closest('.chat-composer-card')!.getBoundingClientRect()
        const chips = Array.from(row.querySelectorAll<HTMLElement>('.chat-meta-chip, .chat-chip'))
            .filter((el) => !el.closest('.chat-popover'))
            .map((el) => ({ el, box: el.getBoundingClientRect() }))
            .filter(({ box }) => box.width > 0 && box.height > 0)
            .map(({ el, box }) => ({
                name: el.getAttribute('data-testid') ?? el.className,
                left: Math.round(box.left - edge.left + row.scrollLeft),
                right: Math.round(box.right - edge.left + row.scrollLeft),
                top: Math.round(box.top - edge.top),
                bottom: Math.round(box.bottom - edge.top),
                height: Math.round(box.height),
                spill: Math.max(0, el.scrollWidth - el.clientWidth)
            }))
        return { width: Math.round(row.clientWidth), scrollWidth: Math.round(row.scrollWidth), cardHeight: Math.round(card.height), chips }
    })

function overlaps(row: Row): string[] {
    const out: string[] = []
    const { chips } = row
    for (let i = 0; i < chips.length; i++) for (let j = i + 1; j < chips.length; j++) {
        const a = chips[i], b = chips[j]
        const inside = (x: typeof a, y: typeof a): boolean => x.left <= y.left + 1 && x.right >= y.right - 1
        if (inside(a, b) || inside(b, a)) continue
        if (a.left < b.right - 1 && b.left < a.right - 1) out.push(`${a.name} × ${b.name}`)
    }
    return out
}

test('T317 f5f1634e: a narrow chat scrolls the row sideways — no chip on another, the panels whole and on top', async () => {
    test.setTimeout(180_000)
    const b = box()
    const page = await open(b)
    await fill(b, page)

    // wide: the row as it was — one line, not scrolling, the model chip at the right end
    const wide = await readRow(page)
    const label = process.env.METRICS_LABEL ?? LABEL
    fs.mkdirSync(path.join(REPO_ROOT, 'tests/terminal/results', label), { recursive: true })
    fs.writeFileSync(path.join(REPO_ROOT, 'tests/terminal/results', label, 't317-row.json'), JSON.stringify({ wide }, null, 2))
    await shot(page, 'f5f1634e', 'wide-1280')
    // the panels' size when wide (results JSON — the review compares it with the before build's)
    const panels: Record<string, { width: number; height: number }> = {}
    for (const [chipId, panelId] of [['chat-model-chip', 'chat-model-menu'], ['chat-context-chip', 'chat-context-panel']] as const) {
        await chat(page).getByTestId(chipId).click()
        const panel = chat(page).getByTestId(panelId)
        await expect(panel).toBeVisible()
        const at = (await panel.boundingBox())!
        panels[panelId] = { width: Math.round(at.width), height: Math.round(at.height) }
        await page.keyboard.press('Escape')
        await expect(panel).toHaveCount(0)
    }
    fs.writeFileSync(path.join(REPO_ROOT, 'tests/terminal/results', label, 't317-panels.json'), JSON.stringify(panels, null, 2))
    expect.soft(wide.scrollWidth).toBeLessThanOrEqual(wide.width)
    expect.soft(overlaps(wide)).toEqual([])

    // narrow: the chat is about 380px wide
    await resizeMainWindow(result!.app, 640, 800)
    await page.waitForTimeout(500)
    const narrow = await readRow(page)
    await shot(page, 'f5f1634e', 'narrow-640')
    fs.writeFileSync(path.join(REPO_ROOT, 'tests/terminal/results', label, 't317-row.json'), JSON.stringify({ wide, narrow }, null, 2))
    expect(overlaps(narrow), 'no chip drawn over another').toEqual([])
    expect(narrow.chips.filter((c) => c.spill > 1).map((c) => `${c.name} +${c.spill}px`), 'no chip squeezed, its words over the next').toEqual([])
    // as wide as when there was room (squeezing is what made them overlap)
    for (const chip of narrow.chips) {
        const was = wide.chips.find((c) => c.name === chip.name)
        if (was && chip.name !== 'chat-model-chip') expect(Math.abs((chip.right - chip.left) - (was.right - was.left)), chip.name).toBeLessThanOrEqual(1)
    }
    // each chip on one line: as tall as it is wide (no second line of text)
    const singleLine = narrow.chips.filter((c) => c.name !== 'chat-attach')
    const shortest = Math.min(...singleLine.map((c) => c.height))
    expect(singleLine.filter((c) => c.height > shortest * 1.5).map((c) => c.name)).toEqual([])
    expect(narrow.scrollWidth, 'the row scrolls').toBeGreaterThan(narrow.width)
    expect(wide.scrollWidth).toBeLessThanOrEqual(wide.width)
    expect(overlaps(wide)).toEqual([])

    // the far end: the model chip comes into view, and its menu is whole and on top
    const row = chat(page).locator('.chat-composer-status')
    await row.evaluate((el) => { el.scrollLeft = el.scrollWidth })
    const modelChip = chat(page).getByTestId('chat-model-chip')
    const rowBox = (await row.boundingBox())!
    const chipBox = (await modelChip.boundingBox())!
    expect(chipBox.x + chipBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1)
    // the chip is what a finger or pointer hits there (not the row's edge, nothing over it)
    const hit = { x: chipBox.x + chipBox.width / 2, y: chipBox.y + chipBox.height / 2 }
    // (a frame after the row is scrolled)
    await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-testid="chat-model-chip"]') !== null, hit)).toBe(true)
    await page.mouse.click(hit.x, hit.y)
    const menu = chat(page).getByTestId('chat-model-menu')
    await expect(menu).toBeVisible()
    await shot(page, 'f5f1634e', 'narrow-640-menu')
    const menuBox = (await menu.boundingBox())!
    const viewWidth = await page.evaluate(() => window.innerWidth)
    expect(menuBox.x).toBeGreaterThanOrEqual(0)
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(viewWidth + 1)
    expect(menuBox.y + menuBox.height, 'over the chip').toBeLessThanOrEqual(chipBox.y)
    // drawn, not clipped by the scrolling row: its middle and its top corners are the menu
    for (const point of [
        { x: menuBox.x + menuBox.width / 2, y: menuBox.y + menuBox.height / 2 },
        { x: menuBox.x + 6, y: menuBox.y + 6 },
        { x: menuBox.x + menuBox.width - 6, y: menuBox.y + 6 }
    ]) {
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-testid="chat-model-menu"]') !== null, point), JSON.stringify(point)).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)

    // back to wide: the row stops scrolling, the menu opens over its chip as before (its right edge at the chip's)
    await resizeMainWindow(result!.app, 1280, 800)
    await page.waitForTimeout(500)
    const again = await readRow(page)
    expect(again.scrollWidth).toBeLessThanOrEqual(again.width)
    await modelChip.click()
    await expect(menu).toBeVisible()
    const wideChip = (await modelChip.boundingBox())!
    const wideMenu = (await menu.boundingBox())!
    expect(Math.abs(wideMenu.x + wideMenu.width - (wideChip.x + wideChip.width))).toBeLessThanOrEqual(1)
    expect(Math.abs(wideChip.y - 6 - (wideMenu.y + wideMenu.height))).toBeLessThanOrEqual(1)
    await page.keyboard.press('Escape')
})

test('T317 a2ac84b9: «Agents» stays on — other sessions, a restart, a closed session (one choice, fb-1205)', async () => {
    test.setTimeout(240_000)
    const b = box()
    const page = await open(b)
    await fill(b, page)
    const lead = (p: Page) => chat(p).locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: '[Lead] status please' })
    const chip = (p: Page) => chat(p).getByTestId('chat-hide-agents')
    await expect(lead(page)).toHaveCount(1, { timeout: 10_000 })
    await chip(page).click()
    await expect(chip(page)).toHaveAttribute('aria-pressed', 'true')
    await expect(lead(page)).toHaveCount(0)

    // another session, and back: still on (before: off again)
    await page.getByText('T317 Other', { exact: true }).first().click()
    await page.getByText('T317 Worker', { exact: true }).first().click()
    await expect(chat(page).getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    await expect.soft(chip(page)).toHaveAttribute('aria-pressed', 'true', { timeout: 5_000 })
    await shot(page, 'a2ac84b9', 'back-1280')
    await expect(chip(page)).toHaveAttribute('aria-pressed', 'true')
    await expect(lead(page)).toHaveCount(0)
    await expect(chat(page).locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: 'first from me' })).toHaveCount(1)
    expect(await page.evaluate(() => localStorage.getItem('chat-hide-agents-all'))).toBe('true')

    // a restart (same userData): on, from the first frame of the chat
    const { app, userDataDir } = result!
    await app.close()
    relaunched = await electron.launch({
        args: [path.join(APP_ROOT, 'out/main/index.js')],
        env: { ...process.env, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...envOf(b) } as Record<string, string>
    })
    result = null
    const page2 = await relaunched.firstWindow()
    await page2.getByText('T317 project').first().waitFor({ timeout: 30_000 })
    await page2.waitForFunction(() => Boolean((window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().length), undefined, { timeout: 30_000 })
    await waitForBufferText(page2, WORKER, 'Claude Code (mock)', 30_000)
    await showChat(page2)
    await expect(chat(page2).locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: 'first from me' })).toHaveCount(1, { timeout: 15_000 })
    await expect(chip(page2)).toHaveAttribute('aria-pressed', 'true')
    await expect(lead(page2)).toHaveCount(0)

    // a session closed: the one choice stays (fb-1205 2b12a31d — before, a per-session entry went with it)
    const discovery = JSON.parse(fs.readFileSync(path.join(b.home, 'clim', 'control-api.json'), 'utf8')) as { url: string; token: string }
    const res = await fetch(`${discovery.url}/v1/sessions/${WORKER}`, { method: 'DELETE', headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't317' } })
    expect(res.status).toBe(200)
    await expect(page2.locator(`[data-session-id="${WORKER}"]`)).toHaveCount(0, { timeout: 10_000 })
    expect(await page2.evaluate(() => localStorage.getItem('chat-hide-agents-all'))).toBe('true')
    await relaunched.close()
    relaunched = null
    fs.rmSync(userDataDir, { recursive: true, force: true })
})
