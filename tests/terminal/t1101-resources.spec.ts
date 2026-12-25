import { test, expect, type Page } from '@playwright/test'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { APP_ROOT, REPO_ROOT, closeApp, launchAppWithWorkspaces, resizeMainWindow, writeToTerminal, type LaunchResult } from './helpers'
import { controlApi, withTwoMacs, type Api } from './fixtures/two-macs'

/**
 * T1101 — System Monitor: who used this Mac, and when (daddd097 · 88df2b7c, decision 0038), with the real helper.
 *
 * ① A session that takes 700 MB is the first session at that moment, by its name, in the page, REST and MCP; after it ended it still is.
 * ② Another Mac's resources through its own API, and what was read of it stays when it stops answering.
 * Fails on the build before: no /v1/resources, no chart. T1101_SHOTS=<dir> + T1101_LABEL save the pages.
 */

const TICK_MS = '1000'
const HOG_MB = 700
const HELPER = path.join(APP_ROOT, 'native/resources/bin/climanager-resources')
test.skip(process.platform !== 'darwin', 'the helper is macOS only')
test.beforeAll(() => {
    if (APP_ROOT !== REPO_ROOT || fs.existsSync(HELPER)) return
    const built = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/build-resources-helper.cjs')], { encoding: 'utf8' })
    if (built.status !== 0) throw new Error(built.stderr)
})

let ctx: LaunchResult | null = null
const temps: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const temp = (): string => {
    temps.push(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1101-')))
    return temps.at(-1)!
}

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T1101_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.screenshot({ path: path.join(dir, `${name}-${process.env.T1101_LABEL ?? 'after'}.png`) })
}

const MB = 1024 ** 2
interface User { kind: string; key: string; name: string; programs?: string; memoryBytes: number; grewBytes: number | null; cpuPercent: number | null }
const usersAt = async (call: Api, time?: number): Promise<{ at: number | null; users: User[] }> => (await call('GET', `/v1/resources/at?limit=500${time ? `&time=${time}` : ''}`)).json

/** Fills memory and keeps one core busy, under a name of its own. */
const hog = (dir: string): string => {
    const file = path.join(dir, 'hog.cjs')
    fs.writeFileSync(file, `const kept = []\nfor (let i = 0; i < ${HOG_MB / 50}; i++) kept.push(Buffer.alloc(50 * 1024 * 1024, i + 1))\nconsole.log('HOG' + '-UP')\nsetInterval(() => { const until = Date.now() + 70; while (Date.now() < until); kept[0][0]++ }, 100)\n`)
    return `node ${file}`
}

test('T1101 a session that takes the memory is first at that moment, here and in the API, also after it ended', async () => {
    test.setTimeout(180_000)
    const home = temp()
    const reports = temp()
    fs.writeFileSync(path.join(reports, 'JetsamEvent-2026-01-02-030405.ips'), 'too old to count')
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w', name: 'T1101 brand', path: temp(), sessions: [{ id: 's-calm', name: 'Calm talk' }, { id: 's-hog', name: 'Video render' }] }],
        { settings: { controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: home, CLIMANAGER_TEST_RESOURCES_MS: TICK_MS, CLIMANAGER_TEST_REPORTS_DIR: reports } }
    )
    const { page, app, userDataDir } = ctx
    await resizeMainWindow(app, 1280, 900)
    const call = await controlApi(home)
    await page.locator('[data-session-item="s-calm"]').click()

    // just started: it says so, and nothing is made up
    await page.locator('button[title="System Monitor"]').click()
    const monitor = page.locator('[data-system-monitor-page]')
    await expect(monitor.locator('[data-resource-empty], [data-resource-chart]').first()).toBeVisible({ timeout: 15_000 })
    await shot(page, 'just-started-1280')

    // two minutes of its clock (a minute is four ticks) before the trouble
    await expect.poll(async () => (await usersAt(call)).at, { timeout: 30_000 }).not.toBeNull()
    await page.waitForTimeout(9_000)
    await writeToTerminal(page, 's-hog', `${hog(temp())}\r`)
    const hogNow = async (): Promise<User | undefined> => (await usersAt(call)).users.find((user) => user.key === 's-hog')
    await expect.poll(async () => (await hogNow())?.memoryBytes ?? 0, { timeout: 40_000 }).toBeGreaterThan(HOG_MB * MB)
    await expect.poll(async () => (await hogNow())?.cpuPercent ?? 0, { timeout: 30_000 }).toBeGreaterThan(30)
    const during = (await usersAt(call)).at!
    const then = (await usersAt(call, during)).users
    // first of the sessions; a program above it, on a Mac that runs other things too, grew by more
    const top = then.filter((user) => user.kind === 'session')[0]
    for (const user of then.slice(0, then.indexOf(top))) expect(user.grewBytes, user.name).toBeGreaterThanOrEqual(top.grewBytes!)
    expect(top, JSON.stringify([...then.slice(0, 3), then.find((user) => user.key === 's-hog')], null, 1)).toMatchObject({ kind: 'session', name: 'Video render', programs: 'node' })
    expect(top.grewBytes).toBeGreaterThan(HOG_MB * 0.9 * MB)

    // longer than two points of the chart (15 s each here), so one of them is wholly its own
    await page.waitForTimeout(25_000)
    // it ends, and its session with it
    await writeToTerminal(page, 's-hog', '\x03')
    await expect.poll(async () => (await hogNow())?.memoryBytes ?? 0, { timeout: 30_000 }).toBeLessThan(100 * MB)
    expect((await call('DELETE', '/v1/sessions/s-hog')).status).toBe(200)
    await expect.poll(async () => (await usersAt(call)).users.some((user) => user.key === 's-hog'), { timeout: 30_000 }).toBe(false)
    const sessionsThen = async (): Promise<User[]> => (await usersAt(call, during)).users.filter((user) => user.kind === 'session')
    expect((await sessionsThen())[0]).toMatchObject({ key: 's-hog', name: 'Video render' })

    // the same through the history, MCP, and what is refused
    const history = (await call('GET', '/v1/resources/history?range=1h&points=60')).json
    expect(history.points).toHaveLength(60)
    expect(history.points.some((point: { cpuPercent: number | null }) => point.cpuPercent === null), 'before the app started').toBe(true)
    // «Main» is the Home session the app makes on its first run
    expect(history.events.map((event: { title: string }) => event.title).filter((title: string) => title !== 'Main opened')).toEqual(['Video render ended', 'CLI Manager started'])
    const mcp = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_resources_at', arguments: { time: String(during), limit: 500 } } })
    expect(JSON.parse(mcp.json.result.content[0].text).users).toContainEqual(expect.objectContaining({ key: 's-hog', name: 'Video render' }))
    expect((await call('GET', '/v1/resources/at?time=06:18')).status).toBe(400)
    expect((await call('GET', '/v1/resources')).json).toMatchObject({ status: expect.any(String), recording: { state: 'on', keepDays: 7 }, now: { memory: { pressure: expect.any(String) } } })

    // the page: the moment is picked on the chart; the table is that moment's
    await page.locator('[data-system-monitor-refresh]').click()
    await page.locator('[data-resource-range="1h"]').click()
    const chart = page.locator('[data-resource-chart]')
    await expect(chart).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-resource-users-title]')).toHaveText('Who is using it now')
    await expect(page.locator('[data-resource-event="app-started"]')).toBeVisible()
    await page.locator('[data-resource-filter="sessions"]').click()
    await chart.focus()
    const first = page.locator('[data-resource-user]').first()
    await expect(async () => {
        await page.keyboard.press('ArrowLeft')
        await expect(first).toHaveAttribute('data-resource-user', 's-hog', { timeout: 1_500 })
    }).toPass({ timeout: 30_000 })
    await expect(page.locator('[data-resource-users-title]')).toHaveText(/^Who was using it at \d\d:\d\d$/)
    await expect(first).toContainText('Video render')
    await expect(first, 'the session is gone: nothing to go to').not.toHaveJSProperty('tagName', 'BUTTON')
    await expect(first.locator('button')).toHaveCount(0)
    await shot(page, 'moment-1280')
    // Copy for agent: the moment, the name, and where to read more
    // caught in the page: the system's clipboard is shared with every other test on this Mac
    await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { (window as unknown as { __copied: string }).__copied = text } })
    await page.locator('[data-resource-copy]').click()
    await expect(page.locator('[data-resource-copy]')).toHaveText('Copied')
    const copied = await page.evaluate(() => (window as unknown as { __copied: string }).__copied)
    expect(copied).toContain('- Video render (session s-hog, T1101 brand: node)')
    expect(copied).toMatch(/\/v1\/resources\/at\?time=\d{4}-/)
    // Esc: back to now, the tab stays; again: back to the session
    await chart.focus()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-resource-users-title]')).toHaveText('Who is using it now')
    // a click on the chart does the same, an event too
    const box = (await chart.boundingBox())!
    await page.mouse.click(box.x + box.width * 0.5, box.y + 120)
    await expect(page.locator('[data-resource-users-empty]')).toHaveText('Nothing was recorded at that moment.')
    await page.locator('[data-resource-event="sessions-ended"]').click()
    await expect(page.locator('[data-resource-event="sessions-ended"]')).toHaveAttribute('aria-pressed', 'true')
    await page.locator('[data-resource-now]').click()
    await page.locator('[data-resource-sort="memory"]').click()
    await expect(page.locator('[data-resource-user]:not([data-kind="session"])')).toHaveCount(0)
    await page.locator('[data-resource-user="s-calm"] button').click()
    await expect(monitor).not.toHaveAttribute('data-active', 'true')

    // behind: the window asks nothing
    await app.evaluate(({ ipcMain }) => {
        const kept = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const counted = ((globalThis as Record<string, unknown>).__resourceReads = { count: 0 }) as { count: number }
        for (const [name, handler] of [...kept]) if (name.startsWith('resources-') || name === 'get-system-info') kept.set(name, (...args) => { counted.count++; return handler(...args) })
    })
    const reads = (): Promise<number> => app.evaluate(() => (globalThis as unknown as { __resourceReads: { count: number } }).__resourceReads.count)
    await page.waitForTimeout(3_000)
    expect(await reads()).toBe(0)

    // on disk: this person's only, and no path or argument in it
    const dir = path.join(userDataDir, 'resource-history')
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
    for (const file of fs.readdirSync(dir)) {
        expect(fs.statSync(path.join(dir, file)).mode & 0o777, file).toBe(0o600)
        const bytes = fs.readFileSync(path.join(dir, file)).toString('latin1')
        expect(bytes.includes('hog.cjs'), file).toBe(false)
        expect(bytes.includes(os.homedir()), file).toBe(false)
    }

    // off in Settings (through the API here): the helper ends, what was recorded stays
    const helpers = (): string => spawnSync('pgrep', ['-P', String(app.process().pid), '-f', 'climanager-resources'], { encoding: 'utf8' }).stdout.trim()
    expect(helpers().split('\n').filter(Boolean)).toHaveLength(1)
    expect((await call('PATCH', '/v1/settings', { resourceHistory: false })).status).toBe(200)
    await expect.poll(helpers, { timeout: 5_000 }).toBe('')
    expect((await call('GET', '/v1/resources')).json.recording.state).toBe('off')
    expect((await sessionsThen())[0].key).toBe('s-hog')
})

test('T1101 another Mac of the group: read from its own API, and kept in view when it stops answering', async () => {
    test.setTimeout(240_000)
    process.env.CLIMANAGER_TEST_RESOURCES_MS = TICK_MS
    try {
        await withTwoMacs(undefined, async ({ mini, mac, miniCall, macCall, miniSession }) => {
            const { page, app } = mac
            await expect.poll(async () => (await usersAt(miniCall)).users.some((user) => user.key === miniSession), { timeout: 40_000 }).toBe(true)
            // the road any agent has
            const through = await macCall('GET', '/v1/hosts/Mini/api/v1/resources/at?limit=500')
            expect(through.status, JSON.stringify(through.json)).toBe(200)
            expect(through.json.mac).toBe('Mini')
            expect(through.json.users.map((user: User) => user.name)).toContain('Mini lead')

            await resizeMainWindow(app, 1280, 900)
            await page.locator('button[title="System Monitor"]').click()
            const chips = page.locator('[data-resource-mac]')
            await expect(chips).toHaveCount(2, { timeout: 40_000 })
            await expect(chips.first()).toContainText('MacBook')
            const there = chips.nth(1)
            await expect(there).toContainText('Mini')
            await expect(there).toHaveAttribute('data-status', /ok|disk-low|memory-short/, { timeout: 20_000 })
            await there.click()
            await expect(page.locator('[data-resource-chart]')).toBeVisible({ timeout: 20_000 })
            await page.locator('[data-resource-filter="sessions"]').click()
            await expect(page.locator(`[data-resource-user="${miniSession}"]`)).toContainText('Mini lead', { timeout: 20_000 })
            await shot(page, 'other-mac-1280')

            await closeApp(mini)
            await page.locator('[data-system-monitor-refresh]').click()
            await expect(page.locator('[data-resource-stale]')).toContainText('is shown', { timeout: 60_000 })
            await expect(there).toHaveAttribute('data-status', 'unreachable', { timeout: 60_000 })
            await expect(page.locator('[data-resource-chart]'), 'what it answered last stays').toBeVisible()
            await shot(page, 'unreachable-1280')

            // a range not asked of it while it answered: what is left on the page says of when it is (T1501)
            await page.locator('[data-resource-range="7d"]').click()
            await expect(page.locator('[data-resource-chart]')).toHaveCount(0)
            await expect(page.locator('[data-resource-stale]')).toContainText(/What it answered at .*\d\d:\d\d is shown\./)
            await shot(page, 'unreachable-other-range-1280')
        })
    } finally {
        delete process.env.CLIMANAGER_TEST_RESOURCES_MS
    }
})
