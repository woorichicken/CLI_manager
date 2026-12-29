import { expect, test, type Page } from '@playwright/test'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tellStates } from './fixtures/your-turn'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal, type LaunchResult } from './helpers'

const count = 96
const mode = process.env.T2052_PERF
const shots = process.env.T2052_SHOTS
const owner = 'owner@example.com'
const id = (n: number) => 'sample-' + n
const answer = (n: number) => 'Checked item ' + n + '?'

async function seed(home: string) {
    const config = join(home, 'agents')
    const dir = join(config, 'projects', home.replace(/[^A-Za-z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const network = join(home, 'network.json')
    writeFileSync(network, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'host.example.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: owner } } }))
    const stamp = Date.now() - 60_000
    const record = (role: string, n: number, text: string) => JSON.stringify({
        type: role, uuid: 'u' + n, parentUuid: n ? 'u' + (n - 1) : null,
        timestamp: new Date(stamp - 1000 + n).toISOString(), message: { role, content: [{ type: 'text', text }] }
    }) + '\n'
    const large = Array.from({ length: 672 }, (_, n) => record(n % 2 ? 'assistant' : 'user', n, 'x'.repeat(32768))).join('')
    const sessions = Array.from({ length: count }, (_, n) => {
        const cliSessionId = '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
        const file = join(dir, cliSessionId + '.jsonl')
        writeFileSync(file, n % 2 ? '' : large)
        appendFileSync(file, Array.from({ length: 60 }, (_, i) => record(i % 2 ? 'assistant' : 'user', i + 672, i === 59 ? answer(n) : 'Review ' + i)).join(''))
        return { id: id(n), name: 'Sample ' + n, cliToolName: 'claude' as const, cliSessionId, initialCommand: 'exec cat' }
    })
    const ctx = await launchAppWithWorkspaces([{ id: 'demo', name: 'Notebook', path: home, sessions: [{ id: 'probe', name: 'Probe' }, ...sessions.map(({ id, name, initialCommand }) => ({ id, name, initialCommand }))] }], {
        env: { HOME: home, CLIMANAGER_HOME: home, CODEX_HOME: home, CLAUDE_CONFIG_DIR: config, CLIMANAGER_PHONE_TAILSCALE_STATUS: network },
        settings: { showHomeWorkspace: false, showBots: false, showSessionStatus: false, phone: { enabled: mode === 'phone', port: 0 } },
        workView: 'list'
    })
    try {
        await setMainWindowSeen(ctx, false)
        await ctx.page.evaluate(async rows => {
            for (const row of rows) await window.api.updateSessionCliInfo('demo', row.id, row.cliSessionId, row.cliToolName)
        }, sessions)
        await tellStates(ctx.app, sessions.map(({ id }, i) => ({ sessionId: id, state: 'done', unseenSince: Date.now() - i })))
        return ctx
    } catch (error) {
        await closeApp(ctx)
        throw error
    }
}

async function phoneWindow({ app, page }: LaunchResult) {
    await expect.poll(() => page.evaluate(async () => (await window.api.getPhoneState()).running)).toBe(true)
    const port = await page.evaluate(async () => (await window.api.getPhoneState()).port)
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, { port, owner }) => {
        const partition = 't2052'
        session.fromPartition(partition).webRequest.onBeforeSendHeaders((d, next) => next({ requestHeaders: { ...d.requestHeaders, 'Tailscale-User-Login': owner, 'X-Forwarded-For': '100.101.102.103' } }))
        void new BrowserWindow({ show: false, width: 390, height: 844, useContentSize: true, webPreferences: { partition, backgroundThrottling: false } }).loadURL('http://127.0.0.1:' + port)
    }, { port, owner })
    const phone = await opened
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await phone.reload()
    await phone.getByTestId('phone-board-entry').waitFor()
    return { phone, tap: async (testId: string) => {
        const box = (await phone.getByTestId(testId).boundingBox())!
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } }
}

async function observe({ app }: LaunchResult, view: Page) {
    await app.evaluate(({ ipcMain }) => {
        const stats = { pauses: 0, longest: 0, peekMs: 0, reads: 0, lastReadMs: 0 }
        const start = performance.now()
        let previous = start
        const sample = () => {
            const now = performance.now()
            const delay = now - previous - 5
            if (delay > 50) stats.pauses++
            stats.longest = Math.max(stats.longest, delay)
            previous = now
        }
        const timer = setInterval(sample, 5)
        const handlers = (ipcMain as any)._invokeHandlers
        const originals = new Map()
        for (const name of ['peek-sessions', 'conversation-get']) {
            const original = handlers.get(name)
            originals.set(name, original)
            handlers.set(name, async (...args: unknown[]) => {
                const at = performance.now()
                const value = await original(...args)
                if (name === 'peek-sessions') stats.peekMs += performance.now() - at
                else if (value.work) {
                    stats.reads++
                    stats.lastReadMs = performance.now() - start
                }
                return value
            })
        }
        ;(globalThis as any).stopSample = () => {
            sample()
            clearInterval(timer)
            originals.forEach((fn, name) => handlers.set(name, fn))
            return stats
        }
    })
    await view.evaluate(() => {
        const start = performance.now()
        const stats = { firstMs: 0, frameGap: 0 }
        let previous = start
        const tick = () => {
            const now = performance.now()
            stats.frameGap = Math.max(stats.frameGap, now - previous)
            previous = now
            if (!stats.firstMs && document.querySelector('[data-board-bar], [data-testid="phone-board-panel"]')) stats.firstMs = now - start
            frame = requestAnimationFrame(tick)
        }
        let frame = requestAnimationFrame(tick)
        ;(window as any).stopSample = () => { cancelAnimationFrame(frame); return stats }
    })
}

async function measure(ctx: LaunchResult, phase: string, mobile?: Awaited<ReturnType<typeof phoneWindow>>) {
    const { app, page } = ctx
    const view = mobile?.phone ?? page
    if (!mobile) await page.getByTestId('sidebar-view-menu').click()
    await observe(ctx, view)
    const start = performance.now()
    if (mobile) await mobile.tap('phone-board-entry')
    else await page.locator('[data-view-tab="board"]').click()
    const probe = async () => {
        const at = performance.now()
        const value = phase === 'cold' ? 7123 : 8321
        await writeToTerminal(page, 'probe', 'echo $(( ' + value + ' * 7 ))\r')
        while (!(await termText(page, 'probe')).includes(String(value * 7))) {
            if (performance.now() - at > 16000) throw new Error('Probe timed out')
            await page.waitForTimeout(10)
        }
        return performance.now() - at
    }
    const echo = probe()
    if (mobile) await mobile.tap('phone-work-view-list')
    else await page.locator('[data-work-view="list"]').click()
    const clickMs = performance.now() - start
    if (!mobile) {
        const more = page.locator('[data-board-more="your-turn"]')
        await more.click({ timeout: 15000 })
    }
    const lines = mobile ? '[data-testid="phone-work-turn"] [data-testid="phone-work-words"]' : '[data-work-turn] [data-work-turn-text]'
    await view.waitForFunction(({ lines, count }) => {
        const words = Array.from(document.querySelectorAll(lines), el => el.textContent)
        return new Set(words.filter(word => word?.startsWith('Checked item '))).size === count
    }, { lines, count }, { timeout: 16000 })
    const fullMs = performance.now() - start
    const stats = await app.evaluate(() => (globalThis as any).stopSample())
    const frames = await view.evaluate(() => (window as any).stopSample())
    const echoMs = await echo
    expect((await view.locator(lines).allTextContents()).sort()).toEqual(Array.from({ length: count }, (_, i) => answer(i)).sort())
    console.log('T2052_RESULT ' + JSON.stringify({ mode, phase, fullMs, clickMs, echoMs, ...stats, ...frames }))
}

test('T2052 Work responsiveness', async () => {
    test.skip(mode !== 'mac' && mode !== 'phone')
    test.setTimeout(60_000)
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'work-speed-')))
    let ctx: LaunchResult | undefined
    try {
        ctx = await seed(home)
        await resizeMainWindow(ctx.app, 1200, 800)
        await ctx.page.waitForTimeout(1500)
        expect(Object.keys(await ctx.page.evaluate(() => window.api.getYourTurn()))).toHaveLength(count)
        const mobile = mode === 'phone' ? await phoneWindow(ctx) : undefined
        await measure(ctx, 'cold', mobile)
        if (shots) {
            if (mobile) await mobile.phone.screenshot({ path: join(shots, '390.png') })
            else for (const width of [1200, 900, 640]) {
                await resizeMainWindow(ctx.app, width, 800)
                await ctx.page.waitForTimeout(200)
                await ctx.page.screenshot({ path: join(shots, width + '.png') })
            }
        }
        if (!mobile) {
            await ctx.page.reload()
            await ctx.page.waitForTimeout(31000)
            await resizeMainWindow(ctx.app, 1200, 800)
            await measure(ctx, 'reopen')
        }
        expect(ctx.pageErrors).toEqual([])
    } finally {
        if (ctx) await closeApp(ctx)
        rmSync(join(home, 'agents'), { recursive: true, force: true, maxRetries: 3 })
    }
})
