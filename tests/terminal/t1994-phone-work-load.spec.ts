import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, saveMetrics, setMainWindowSeen, type LaunchResult } from './helpers'
import type { YourTurnMarks } from '../../src/shared/yourTurn'

/**
 * T1994 — what the phone costs the Mac with 100 sessions: the server alone, a phone on its list, and Work open with 100
 * ended turns, their conversations readable and not. Opt-in: PHONE_WORK_PERF=1 (about 2 minutes); CPU of main and the
 * delay of its event loop in results/<label>/t1994-phone-work-load.json. CLIMANAGER_TEST_APP_ROOT measures another build.
 */

const RUN = process.env.PHONE_WORK_PERF === '1'
const WINDOW_MS = 12_000
const SESSIONS = 100
const OWNER = 'owner-t1994@example.com'
const idOf = (i: number): string => `s-${String(i).padStart(3, '0')}`

let ctx: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
})

test('T1994 100 sessions: the phone server alone, the list, Work', async () => {
    test.skip(!RUN)
    test.setTimeout(240_000)
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1994-')))
    const claude = path.join(home, 'claude')
    const project = path.join(claude, 'projects', home.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(project, { recursive: true })
    const conversation = (i: number): string => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    for (let i = 0; i < SESSIONS; i++) {
        const lines = Array.from({ length: 60 }, (_, n) => JSON.stringify({
            type: n % 2 ? 'assistant' : 'user', uuid: `u${n}`, parentUuid: n ? `u${n - 1}` : null, timestamp: new Date(Date.now() - (60 - n) * 1000).toISOString(),
            message: { role: n % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `Line ${n} of ${i}. `.repeat(20) }] }
        }))
        fs.writeFileSync(path.join(project, `${conversation(i)}.jsonl`), `${lines.join('\n')}\n`)
    }
    const tailscale = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(tailscale, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    ctx = await launchAppWithWorkspaces([{
        id: 'w', name: 'Load', path: home,
        sessions: Array.from({ length: SESSIONS }, (_, i) => ({ id: idOf(i), name: `session ${i}`, initialCommand: `clear; printf '● Done.\\n────────\\n❯ \\n────────\\n'; exec cat` }))
    }] as never, {
        env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claude, CLIMANAGER_PHONE_TAILSCALE_STATUS: tailscale },
        settings: { showHomeWorkspace: false, showSessionStatus: false, phone: { enabled: false, port: 0 } }
    } as never)
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await setMainWindowSeen(ctx, false)
    await expect.poll(() => page.evaluate((ids) => window.api.peekSessions(ids).then((rows) => rows.filter((row) => row.lastOutputAt).length), Array.from({ length: SESSIONS }, (_, i) => idOf(i))), { timeout: 90_000 }).toBe(SESSIONS)
    await page.waitForTimeout(6_000)

    const measured: Record<string, { cpuPercent: number; loopDelayP99Ms: number; loopDelayMaxMs: number }> = {}
    const measure = async (name: string): Promise<void> => {
        await page.waitForTimeout(4_000)
        measured[name] = await app.evaluate(async (_electron, ms) => {
            const { monitorEventLoopDelay } = process.getBuiltinModule('perf_hooks')
            const delay = monitorEventLoopDelay({ resolution: 10 })
            const [cpu, at] = [process.cpuUsage(), performance.now()]
            delay.enable()
            await new Promise((resolve) => setTimeout(resolve, ms))
            delay.disable()
            const used = process.cpuUsage(cpu)
            const round = (n: number): number => Math.round(n * 100) / 100
            return { cpuPercent: round((used.user + used.system) / 10 / (performance.now() - at)), loopDelayP99Ms: round(delay.percentile(99) / 1e6), loopDelayMaxMs: round(delay.max / 1e6) }
        }, WINDOW_MS)
    }

    await measure('phone off')
    await page.evaluate(() => window.api.setPhoneEnabled(true))
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((state) => state.running))).toBe(true)
    await measure('phone server alone')

    const { port } = await page.evaluate(() => window.api.getPhoneState())
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        session.fromPartition('t1994').webRequest.onBeforeSendHeaders((details, callback) => callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
        void new BrowserWindow({ width: 390, height: 844, show: false, webPreferences: { partition: 't1994', backgroundThrottling: false } }).loadURL(o.url)
    }, { owner: OWNER, url: `http://127.0.0.1:${port}/` })
    const phone = await opened
    await expect(phone.getByTestId('phone-session-row').first()).toBeVisible({ timeout: 20_000 })
    await measure('phone on its list')

    // every session a Claude with a turn that ended: first none of the conversations can be read, then all
    const marks = Object.fromEntries(Array.from({ length: SESSIONS }, (_, i) => [idOf(i), { at: Date.now() - i }]))
    const link = (id: (i: number) => string): Promise<void> => page.evaluate(async (rows) => {
        for (const [session, conversationId] of rows) await window.api.updateSessionCliInfo('w', session, conversationId, 'claude')
    }, Array.from({ length: SESSIONS }, (_, i) => [idOf(i), id(i)] as const))
    await app.evaluate((_electron, next) => {
        const store = (globalThis as unknown as { __yourTurn?: { kept?: { marks: YourTurnMarks }; marks?: YourTurnMarks } }).__yourTurn
        if (store?.kept) store.kept = { ...store.kept, marks: next }
        else if (store) store.marks = next
    }, marks)
    await link((i) => conversation(i + 5_000))
    await phone.getByTestId('phone-board-entry').click()
    await expect(phone.getByTestId('phone-board-panel')).toBeVisible()
    await phone.waitForTimeout(12_000)
    await measure('Work, 100 turns nothing can be read of')
    await link(conversation)
    await phone.waitForTimeout(12_000)
    await measure('Work, 100 turns read')
    saveMetrics('t1994-phone-work-load', { sessions: SESSIONS, windowMs: WINDOW_MS, measured })
    console.log('[T1994]', JSON.stringify(measured))
})
