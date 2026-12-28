import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, saveMetrics, LaunchResult, REPO_ROOT, SeedWorkspace } from './helpers'

/**
 * T232 — what an open Board tab costs (agent visualisation ③), the way T68 measured the sidebar dots. Opt-in:
 * BOARD_PERF=1 (about 2 minutes; numbers in results/<label>/t232-board.json and the [T232] log line).
 *
 * T68's forty sessions (4 agents taking a 2.5s turn every 5s, 2 asking, 30 idle agents, 4 shells printing logs),
 * Settings › Sidebar 「Show Session Status」 OFF — the poller runs only because the Board is open. Over one window
 * with the Board in front: main and renderer CPU, status IPC main → renderer, peek IPC renderer → main and how long
 * one peek of every session takes, then — after a reload with a React DevTools hook — commits, App renders and Board
 * card renders per minute. A last window with the Board behind a session tab checks the peeks stop.
 */

const RUN = process.env.BOARD_PERF === '1'
const WINDOW_MS = Number(process.env.BOARD_PERF_WINDOW_MS ?? 30_000)
const WARMUP_MS = 8_000
const BANNER = `printf 'Claude Code v2.1.312\\n'`
const AGENT = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box`
const IDLE_SCREEN = `printf 'Claude Code v2.1.312\\n\\n● Done.\\n────────\\n❯ \\n────────\\n'`

const HOME = 'p-home'
const working = Array.from({ length: 4 }, (_, i) => `p-work-${i}`)
const asking = Array.from({ length: 2 }, (_, i) => `p-ask-${i}`)
const idle = Array.from({ length: 30 }, (_, i) => `p-idle-${i}`)
const logs = Array.from({ length: 4 }, (_, i) => `p-logs-${i}`)
const TURN_MS = 2500
const EVERY_MS = 5000

function seed(): SeedWorkspace[] {
    const sessions = [
        { id: HOME, name: 'perf home' },
        ...working.map((id, i) => ({ id, name: `working ${i}`, initialCommand: `${BANNER}; ${AGENT} --work-ms ${TURN_MS}` })),
        ...asking.map((id, i) => ({ id, name: `asking ${i}`, initialCommand: `${BANNER}; ${AGENT}` })),
        ...idle.map((id, i) => ({ id, name: `idle agent ${i}`, initialCommand: IDLE_SCREEN })),
        ...logs.map((id, i) => ({ id, name: `logs ${i}`, initialCommand: 'while true; do echo "GET /api/x 200 $RANDOM"; sleep 0.5; done' }))
    ]
    const workspaces: SeedWorkspace[] = []
    // plain folders: the repository root would import its git worktrees as more sessions
    for (let i = 0; i < sessions.length; i += 11) workspaces.push({ id: `p-w${i}`, name: `perf project ${i / 11}`, path: fs.mkdtempSync(path.join(os.tmpdir(), 't232-')), sessions: sessions.slice(i, i + 11) })
    return workspaces
}

/** Status IPC main → renderer and peek calls renderer → main (wrapping the registered invoke handler). */
async function installIpcCounters(ctx: LaunchResult): Promise<void> {
    await ctx.app.evaluate(({ BrowserWindow, ipcMain }) => {
        const g = globalThis as unknown as { __perfIpc: Record<string, number>; __peekMs: number[] }
        g.__perfIpc = {}
        g.__peekMs = []
        const bump = (name: string) => { g.__perfIpc[name] = (g.__perfIpc[name] ?? 0) + 1 }
        for (const win of BrowserWindow.getAllWindows()) {
            const original = win.webContents.send.bind(win.webContents)
            win.webContents.send = (channel: string, ...args: unknown[]) => {
                if (channel === 'session-screen-status') bump(`main→renderer ${channel}`)
                return original(channel, ...args)
            }
        }
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const peek = handlers.get('peek-sessions')
        if (peek && !(peek as { __counted?: boolean }).__counted) {
            const counted = async (...args: unknown[]) => {
                bump('renderer→main peek-sessions')
                const started = performance.now()
                try { return await peek(...args) } finally { g.__peekMs.push(performance.now() - started) }
            }
            ;(counted as { __counted?: boolean }).__counted = true
            handlers.set('peek-sessions', counted)
        }
    })
}

async function readIpc(ctx: LaunchResult): Promise<{ ipc: Record<string, number>; peekMs: number[] }> {
    return ctx.app.evaluate(() => {
        const g = globalThis as unknown as { __perfIpc: Record<string, number>; __peekMs: number[] }
        const out = { ipc: { ...g.__perfIpc }, peekMs: [...g.__peekMs] }
        g.__perfIpc = {}
        g.__peekMs = []
        return out
    })
}

async function cpu(ctx: LaunchResult): Promise<{ main: number; renderer: number }> {
    return ctx.app.evaluate(({ app }) => {
        const out = { main: 0, renderer: 0 }
        for (const m of app.getAppMetrics()) {
            if (m.type === 'Browser') out.main += m.cpu.percentCPUUsage
            else if (m.type === 'Tab') out.renderer += m.cpu.percentCPUUsage
        }
        return out
    })
}

/** T68's DevTools hook; the page's session rows are the memo components with a `card`, the App as the first function fiber. */
const RENDER_HOOK = `(() => {
    const PERFORMED_WORK = 1
    const stats = { commits: 0, appRenders: 0, cardRenders: 0 }
    const lastCard = new Map()
    let lastApp = null
    window.__perfRenders = stats
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        supportsFiber: true,
        renderers: new Map(),
        inject(renderer) { const id = this.renderers.size + 1; this.renderers.set(id, renderer); return id },
        onScheduleFiberRoot() {},
        onCommitFiberRoot(_id, root) {
            stats.commits++
            const stack = [root.current]
            let sawApp = false
            while (stack.length) {
                const fiber = stack.pop()
                if (!fiber) continue
                const props = fiber.memoizedProps
                if (fiber.tag === 0 && !sawApp) {
                    sawApp = true
                    if (fiber !== lastApp && (fiber.flags & PERFORMED_WORK)) stats.appRenders++
                    lastApp = fiber
                }
                if (props && props.card && typeof props.card.id === 'string' && (fiber.tag === 15 || fiber.tag === 14)) {
                    const key = props.card.id
                    if (lastCard.get(key) !== fiber && (fiber.flags & PERFORMED_WORK)) stats.cardRenders++
                    lastCard.set(key, fiber)
                }
                if (fiber.sibling) stack.push(fiber.sibling)
                if (fiber.child) stack.push(fiber.child)
            }
        },
        onPostCommitFiberRoot() {},
        onCommitFiberUnmount() {},
        checkDCE() {},
        isDisabled: false
    }
})()`

async function openBoard(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(page.locator('[data-board-page]')).toHaveAttribute('data-active', 'true')
}

test.describe('T232 board cost', () => {
    test.skip(!RUN, 'opt-in: BOARD_PERF=1')
    test.setTimeout(600_000)

    test('forty sessions, sidebar status off, Board open', async () => {
        const ctx = await launchAppWithWorkspaces(seed(), {
            workView: 'list',
            settings: {
                hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } },
                showSessionStatus: false,
                showBots: false
            }
        })
        let n = 0
        let churn: ReturnType<typeof setInterval> | null = null
        try {
            const { page } = ctx
            await page.locator(`[data-session-item="${HOME}"]`).first().click()
            await expect.poll(() => page.evaluate((id) => (window as unknown as { __termDebug: { text: (id: string) => string } }).__termDebug.text(id), asking[1]), { timeout: 30_000 }).toContain('❯')
            for (const id of asking) await writeToTerminal(page, id, 'ASK\r')
            churn = setInterval(() => { void writeToTerminal(page, working[n++ % working.length], 'go\r').catch(() => {}) }, EVERY_MS / working.length)
            await openBoard(page)
            await page.waitForTimeout(WARMUP_MS)

            // 1) CPU and IPC, Board in front
            await installIpcCounters(ctx)
            await ctx.app.evaluate(() => { (globalThis as { __sessionScreenStatusTicks?: unknown[] }).__sessionScreenStatusTicks = [] })
            await cpu(ctx)
            await page.waitForTimeout(WINDOW_MS)
            const cpuFront = await cpu(ctx)
            const front = await readIpc(ctx)
            const ticks = await ctx.app.evaluate(() => (globalThis as { __sessionScreenStatusTicks?: Array<{ ms: number }> }).__sessionScreenStatusTicks ?? [])

            // 2) Board behind a session: the peeks stop (the poller keeps running for the open tab)
            await page.locator(`[data-session-tab="${HOME}"]`).click()
            await expect(page.locator('[data-board-page]')).not.toHaveAttribute('data-active', 'true')
            await readIpc(ctx)
            await page.waitForTimeout(10_000)
            const behind = await readIpc(ctx)

            // 3) React renders, after a reload with the hook (the tab is not saved: open it again)
            await ctx.app.context().addInitScript(RENDER_HOOK)
            await page.reload()
            await page.locator(`[data-session-item="${HOME}"]`).first().waitFor({ timeout: 30_000 })
            await openBoard(page)
            await page.waitForTimeout(WARMUP_MS)
            await page.evaluate(() => { const s = (window as unknown as { __perfRenders: Record<string, number> }).__perfRenders; s.commits = 0; s.appRenders = 0; s.cardRenders = 0 })
            await page.waitForTimeout(WINDOW_MS)
            const renders = await page.evaluate(() => ({ ...(window as unknown as { __perfRenders: Record<string, number> }).__perfRenders }))
            const cards = await page.locator('[data-board-card]').count()

            const perMinute = (v: number, ms = WINDOW_MS) => Math.round((v * 60_000) / ms)
            const peekSorted = front.peekMs.sort((a, b) => a - b)
            const tickSorted = ticks.map(t => t.ms).sort((a, b) => a - b)
            const result = {
                sessions: 1 + working.length + asking.length + idle.length + logs.length,
                windowMs: WINDOW_MS,
                cpuPercent: { main: +cpuFront.main.toFixed(2), renderer: +cpuFront.renderer.toFixed(2) },
                ipcPerMinute: Object.fromEntries(Object.entries(front.ipc).map(([k, v]) => [k, perMinute(v)])),
                peekAllSessionsMs: peekSorted.length ? { count: peekSorted.length, median: +peekSorted[Math.floor(peekSorted.length / 2)].toFixed(2), max: +peekSorted[peekSorted.length - 1].toFixed(2) } : { count: 0 },
                pollerTicks: tickSorted.length ? { count: tickSorted.length, medianMs: +tickSorted[Math.floor(tickSorted.length / 2)].toFixed(3), maxMs: +tickSorted[tickSorted.length - 1].toFixed(3) } : { count: 0 },
                behindPeeksIn10s: behind.ipc['renderer→main peek-sessions'] ?? 0,
                reactPerMinute: { commits: perMinute(renders.commits), appRenders: perMinute(renders.appRenders), cardRenders: perMinute(renders.cardRenders) },
                cardsOnBoard: cards
            }
            saveMetrics('t232-board', result)
            console.log(`[T232] ${JSON.stringify(result)}`)
            expect(result.behindPeeksIn10s).toBe(0)
            expect((result.peekAllSessionsMs as { count: number }).count).toBeGreaterThan(0)
            expect(result.reactPerMinute.appRenders).toBe(0)
        } finally {
            if (churn) clearInterval(churn)
            await closeApp(ctx)
        }
    })
})
