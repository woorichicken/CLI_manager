import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, resizeMainWindow, saveMetrics, LaunchResult, REPO_ROOT, SeedWorkspace } from './helpers'

/**
 * T254 — what the Map tab costs while statuses change and the pointer moves (r3-pr5 ④: no memo on the pills, a Map
 * left behind the sessions re-rendering on every status, a peek on every pill the pointer passed). Opt-in:
 * MAP_PERF=1 (about 2 minutes; numbers in results/<METRICS_LABEL>/t254-map.json and the [T254] log line).
 *
 * T232's forty sessions (four agents taking turns, two questions, thirty idle, four logging shells), sidebar status
 * dots off, the Map's whole forest in front:
 * 1) 20s with the Map in front — React commits, Map page / canvas / pill renders;
 * 2) a sweep over 20 pills, 60ms each — peeks asked of main, pill renders;
 * 3) 20s with the Map behind a session — Map page and canvas renders (should be none).
 * «pill work» counts a pill drawn again: a pill's own render, or — before the pills were their own components — each
 * pill of every canvas render.
 *
 * Run against the build before this change with CLIMANAGER_TEST_APP_ROOT=<old checkout> for the «before» numbers.
 */

const RUN = process.env.MAP_PERF === '1'
const WINDOW_MS = 20_000
const WARMUP_MS = 6_000
const BANNER = `printf 'Claude Code v2.1.312\\n'`
const AGENT = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box`
const IDLE_SCREEN = `printf 'Claude Code v2.1.312\\n\\n● Done.\\n────────\\n❯ \\n────────\\n'`

const HOME = 'mp-home'
const working = Array.from({ length: 4 }, (_, i) => `mp-work-${i}`)
const asking = Array.from({ length: 2 }, (_, i) => `mp-ask-${i}`)
const idle = Array.from({ length: 30 }, (_, i) => `mp-idle-${i}`)
const logs = Array.from({ length: 4 }, (_, i) => `mp-logs-${i}`)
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
    for (let i = 0; i < sessions.length; i += 11) workspaces.push({ id: `mp-w${i}`, name: `perf project ${i / 11}`, path: fs.mkdtempSync(path.join(os.tmpdir(), 't254-')), sessions: sessions.slice(i, i + 11) })
    return workspaces
}

/** T232's DevTools hook, finding the Map's parts by their props. */
const RENDER_HOOK = `(() => {
    const PERFORMED_WORK = 1
    const stats = { commits: 0, mapPage: 0, canvas: 0, pills: 0 }
    const last = new Map()
    window.__mapRenders = stats
    const kindOf = (props) => {
        if (!props) return null
        if (props.scope && props.onScope && 'viewedSessionId' in props) return 'mapPage'
        if (props.layout && typeof props.nodeHeight === 'number' && props.names) return 'canvas'
        if (props.node && typeof props.nodeHeight === 'number' && 'hovered' in props) return 'pills'
        return null
    }
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        supportsFiber: true,
        renderers: new Map(),
        inject(renderer) { const id = this.renderers.size + 1; this.renderers.set(id, renderer); return id },
        onScheduleFiberRoot() {},
        onCommitFiberRoot(_id, root) {
            stats.commits++
            const stack = [root.current]
            while (stack.length) {
                const fiber = stack.pop()
                if (!fiber) continue
                const kind = (fiber.tag === 0 || fiber.tag === 14 || fiber.tag === 15) ? kindOf(fiber.memoizedProps) : null
                if (kind) {
                    const key = kind + ':' + (kind === 'pills' ? fiber.memoizedProps.node.id : '')
                    if (last.get(key) !== fiber && (fiber.flags & PERFORMED_WORK)) stats[kind]++
                    last.set(key, fiber)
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

type Renders = { commits: number; mapPage: number; canvas: number; pills: number }
const resetRenders = (page: Page) => page.evaluate(() => { const s = (window as unknown as { __mapRenders: Renders }).__mapRenders; s.commits = 0; s.mapPage = 0; s.canvas = 0; s.pills = 0 })
const readRenders = (page: Page) => page.evaluate(() => ({ ...(window as unknown as { __mapRenders: Renders }).__mapRenders }))

async function countPeeks(ctx: LaunchResult): Promise<void> {
    await ctx.app.evaluate(({ ipcMain }) => {
        const g = globalThis as unknown as { __t254Peeks: number }
        g.__t254Peeks = 0
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const peek = handlers.get('peek-sessions')
        if (peek && !(peek as { __t254?: boolean }).__t254) {
            const counted = async (...args: unknown[]) => { g.__t254Peeks++; return peek(...args) }
            ;(counted as { __t254?: boolean }).__t254 = true
            handlers.set('peek-sessions', counted)
        }
    })
}
const takePeeks = (ctx: LaunchResult) => ctx.app.evaluate(() => { const g = globalThis as unknown as { __t254Peeks: number }; const n = g.__t254Peeks; g.__t254Peeks = 0; return n })

async function openMap(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(page.locator('[data-map-page]')).toHaveAttribute('data-active', 'true')
}

test.describe('T254 map cost', () => {
    test.skip(!RUN, 'opt-in: MAP_PERF=1')
    test.setTimeout(300_000)

    test('forty sessions, statuses changing: Map in front, a hover sweep, Map behind', async () => {
        const ctx = await launchAppWithWorkspaces(seed(), {
            settings: {
                hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } },
                showSessionStatus: false
            }
        })
        let n = 0
        let churn: ReturnType<typeof setInterval> | null = null
        try {
            const { page, app } = ctx
            await resizeMainWindow(app, 1280, 800)
            await ctx.app.context().addInitScript(RENDER_HOOK)
            await page.reload()
            await page.locator(`[data-session-item="${HOME}"]`).first().waitFor({ timeout: 30_000 })
            await page.locator(`[data-session-item="${HOME}"]`).first().click()
            await expect.poll(() => page.evaluate((id) => (window as unknown as { __termDebug: { text: (id: string) => string } }).__termDebug.text(id), asking[1]), { timeout: 30_000 }).toContain('❯')
            for (const id of asking) await writeToTerminal(page, id, 'ASK\r')
            churn = setInterval(() => { void writeToTerminal(page, working[n++ % working.length], 'go\r').catch(() => {}) }, EVERY_MS / working.length)
            await openMap(page)
            await page.waitForTimeout(WARMUP_MS)
            const nodes = await page.locator('[data-map-page] [data-map-node]').count()
            await countPeeks(ctx)

            // 1) in front
            await page.mouse.move(5, 5)
            await resetRenders(page)
            await page.waitForTimeout(WINDOW_MS)
            const front = await readRenders(page)

            // 2) a sweep over 20 pills
            const boxes = (await page.locator('[data-map-page] [data-map-node]').evaluateAll(els => els.slice(0, 20).map(el => {
                const r = el.getBoundingClientRect()
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
            })))
            await takePeeks(ctx)
            await resetRenders(page)
            for (const box of boxes) {
                await page.mouse.move(box.x, box.y)
                await page.waitForTimeout(60)
            }
            await page.mouse.move(5, 5)
            await page.waitForTimeout(500)
            const sweep = await readRenders(page)
            const sweepPeeks = await takePeeks(ctx)

            // 3) behind a session
            await page.locator(`[data-session-tab="${HOME}"]`).click()
            await expect(page.locator('[data-map-page]')).not.toHaveAttribute('data-active', 'true')
            await page.waitForTimeout(1000)
            await resetRenders(page)
            await page.waitForTimeout(WINDOW_MS)
            const behind = await readRenders(page)

            const perMinute = (v: number) => Math.round((v * 60_000) / WINDOW_MS)
            const pillWork = (r: Renders) => (r.pills > 0 ? r.pills : r.canvas * nodes)
            const result = {
                sessions: 1 + working.length + asking.length + idle.length + logs.length,
                nodes,
                frontPerMinute: { commits: perMinute(front.commits), mapPage: perMinute(front.mapPage), canvas: perMinute(front.canvas), pillWork: perMinute(pillWork(front)) },
                hoverSweep20: { peeks: sweepPeeks, canvas: sweep.canvas, pillWork: pillWork(sweep) },
                behindPerMinute: { commits: perMinute(behind.commits), mapPage: perMinute(behind.mapPage), canvas: perMinute(behind.canvas) }
            }
            saveMetrics('t254-map', result)
            console.log(`[T254] ${JSON.stringify(result)}`)
            expect(nodes).toBeGreaterThan(30)
        } finally {
            if (churn) clearInterval(churn)
            await closeApp(ctx)
        }
    })
})
