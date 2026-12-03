import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, resizeMainWindow, chooseSidebarView, setMainWindowSeen, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T225 — "Finished — not viewed yet" in the sidebar (agent visualisation ①, herdr Done).
 *
 * Settings › Sidebar "Show Session Status" on, no agent hooks (T67's setup), sessions in the sidebar Tree. A mock
 * agent that ends its turn while another session is on screen gets a green dot with "Finished — not viewed yet";
 * opening it and coming back leaves no dot. A turn that ends while you watch never lights up. A turn that ends
 * while the window is not focused stays unseen until the window is focused again.
 *
 * Test windows are never shown, so never focused: the test sets main's focus by hand (`__mainWindowFocused`).
 *
 * Fails on the code before this change: the ended turn has no dot at all.
 * `T225_SHOTS=<dir>` leaves a 1280 capture of the sidebar Tree with the green dot (`<T225_LABEL>-tree-1280.png`),
 * taken before the checks; `T225_BEFORE=1` only captures (for the old build).
 */

const SHOTS = process.env.T225_SHOTS
const LABEL = process.env.T225_LABEL ?? 'after'
const BEFORE = process.env.T225_BEFORE === '1'
const AGENT = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box --work-ms 2500`
const LEAD = 's-lead'
const HOME = 's-home'
const DONE = 's-done'
const WATCH = 's-watch'
const AWAY = 's-away'
const BUSY = 's-busy'

let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function launch(): Promise<LaunchResult> {
    return launchAppWithWorkspaces(
        [{
            id: 'w-t225',
            name: 'T225 unseen',
            sessions: [
                { id: LEAD, name: 'T225 lead' },
                { id: HOME, name: 'T225 home' },
                { id: DONE, name: 'T225 worker done', initialCommand: AGENT },
                { id: WATCH, name: 'T225 worker watched', initialCommand: AGENT },
                { id: AWAY, name: 'T225 worker away', initialCommand: AGENT },
                { id: BUSY, name: 'T225 worker busy', initialCommand: `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box --work-ms 600000` }
            ]
        }],
        {
            settings: {
                hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } },
                showSessionStatus: true
            },
            config: {
                sessionRelations: [
                    { from: LEAD, to: DONE, kind: 'opened', at: 1 },
                    { from: LEAD, to: WATCH, kind: 'opened', at: 2 },
                    { from: LEAD, to: AWAY, kind: 'opened', at: 3 },
                    { from: LEAD, to: BUSY, kind: 'opened', at: 4 }
                ]
            }
        }
    )
}

const dot = (page: Page, id: string) => page.locator(`[data-session-item="${id}"] [data-session-status]`)
const termText = (page: Page, id: string) => page.evaluate((sid) => (window as unknown as { __termDebug: { text: (id: string) => string } }).__termDebug.text(sid), id)

async function setFocused(ctx: LaunchResult, focused: boolean): Promise<void> {
    await ctx.app.evaluate((_electron, value) => { (globalThis as { __mainWindowFocused?: boolean }).__mainWindowFocused = value }, focused)
}

/** Run one mock turn ("go" → ANSWER) in a session, waiting for its answer. */
async function runTurn(page: Page, id: string, n: number): Promise<void> {
    await writeToTerminal(page, id, 'go\r')
    await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain(`ANSWER[${n}]: go`)
}

async function waitForAgents(page: Page): Promise<void> {
    for (const id of [DONE, WATCH, AWAY, BUSY]) await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain('❯')
}

async function shot(ctx: LaunchResult, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await resizeMainWindow(ctx.app, 1280, 800)
    await ctx.page.waitForTimeout(600)
    await ctx.page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}-1280.png`) })
}

/** What main's poller holds for a session (the renderer's own snapshot call), or null when it shows nothing. */
async function judged(page: Page, id: string): Promise<string | null> {
    return page.evaluate(async (sid) => {
        const message = await (window as unknown as { api: { getSessionScreenStatuses: () => Promise<{ changes: Array<{ sessionId: string; state: string }> }> } }).api.getSessionScreenStatuses()
        return message.changes.find((c) => c.sessionId === sid)?.state ?? null
    }, id)
}

test.describe('T225 unseen done', () => {
    test('a turn that ends off screen is green until opened; a turn you watch never lights up', async () => {
        ctx = await launch()
        const { page } = ctx
        await setFocused(ctx, true)
        await chooseSidebarView(page, 'tree')
        await page.locator(`[data-session-item="${HOME}"]`).click()
        await waitForAgents(page)
        await writeToTerminal(page, BUSY, 'go\r')

        await runTurn(page, DONE, 1)
        if (BEFORE) {
            await expect(dot(page, BUSY)).toHaveCount(1, { timeout: 15_000 })
            await page.waitForTimeout(2000)
            await shot(ctx, 'tree')
            return
        }
        await expect(dot(page, DONE)).toHaveAttribute('data-session-status', 'done', { timeout: 15_000 })
        await expect(dot(page, BUSY)).toHaveAttribute('data-session-status', 'working', { timeout: 15_000 })
        await shot(ctx, 'tree')
        await expect(dot(page, DONE)).toHaveAttribute('title', 'Finished — not viewed yet')
        await expect(dot(page, DONE)).toHaveClass(/bg-emerald-400/)
        // still green a few ticks later: nothing is looking at it
        await page.waitForTimeout(2500)
        await expect(dot(page, DONE)).toHaveAttribute('data-session-status', 'done')

        // open it, then go back: the dot is gone for good
        await page.locator(`[data-session-item="${DONE}"]`).click()
        await expect.poll(() => judged(page, DONE), { timeout: 5_000 }).toBeNull()
        await page.locator(`[data-session-item="${HOME}"]`).click()
        await page.waitForTimeout(2500)
        await expect(dot(page, DONE)).toHaveCount(0)

        // a turn that ends while you watch: no dot once you leave
        await page.locator(`[data-session-item="${WATCH}"]`).click()
        await runTurn(page, WATCH, 1)
        await page.waitForTimeout(2000)
        await page.locator(`[data-session-item="${HOME}"]`).click()
        await page.waitForTimeout(2500)
        await expect(dot(page, WATCH)).toHaveCount(0)
        // the working one stayed blue all along
        await expect(dot(page, BUSY)).toHaveAttribute('data-session-status', 'working')
    })

    test('a turn that ends on screen while the window is not focused is unseen until the window is focused again', async () => {
        test.skip(BEFORE, 'capture-only run')
        ctx = await launch()
        const { page } = ctx
        await setFocused(ctx, true)
        await page.locator(`[data-session-item="${AWAY}"]`).click()
        await waitForAgents(page)

        await setFocused(ctx, false)
        await runTurn(page, AWAY, 1)
        await expect.poll(() => judged(page, AWAY), { timeout: 5_000 }).toBe('done')
        // switching sessions in an unfocused window does not count as seeing it either
        await page.locator(`[data-session-item="${HOME}"]`).click()
        await expect(dot(page, AWAY)).toHaveAttribute('data-session-status', 'done')
        await page.locator(`[data-session-item="${AWAY}"]`).click()
        await page.waitForTimeout(2000)
        expect(await judged(page, AWAY)).toBe('done')

        // back to the window, the session on screen: cleared within a tick
        await setFocused(ctx, true)
        await expect.poll(() => judged(page, AWAY), { timeout: 5_000 }).toBeNull()
        await page.locator(`[data-session-item="${HOME}"]`).click()
        await page.waitForTimeout(2000)
        await expect(dot(page, AWAY)).toHaveCount(0)
    })

    test('the window gaining or losing focus is judged at once, not on the next tick (#235 review, r3-pr5)', async () => {
        test.skip(BEFORE, 'capture-only run')
        ctx = await launch()
        const { page } = ctx
        await setFocused(ctx, true)
        await page.locator(`[data-session-item="${AWAY}"]`).click()
        await waitForAgents(page)
        await setFocused(ctx, false)
        await runTurn(page, AWAY, 1)
        await expect.poll(() => judged(page, AWAY), { timeout: 5_000 }).toBe('done')

        // the window comes to the front: main judges inside the focus event — one tick more, the mark gone
        const run = (focused: boolean) => ctx!.app.evaluate(({ BrowserWindow }, value) => {
            const g = globalThis as { __mainWindowFocused?: boolean; __sessionScreenStatusTicks?: unknown[] }
            const before = g.__sessionScreenStatusTicks?.length ?? 0
            g.__mainWindowFocused = value
            const main = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index.html') && !w.webContents.getURL().includes('mode='))
            main?.emit(value ? 'focus' : 'blur')
            return (g.__sessionScreenStatusTicks?.length ?? 0) - before
        }, focused)
        expect(await run(true)).toBe(1)
        expect(await judged(page, AWAY)).toBeNull()
        // and leaving it judges at once too (nothing to mark here, but the tick runs)
        expect(await run(false)).toBe(1)
    })

    test('away from the Mac with the window in front (agent viz ② nit): a turn that ends on screen is unseen until you are back', async () => {
        test.skip(BEFORE, 'capture-only run')
        ctx = await launch()
        const { page } = ctx
        await setMainWindowSeen(ctx, true)
        await page.locator(`[data-session-item="${WATCH}"]`).click()
        await waitForAgents(page)

        // focused, but idle past two minutes (the screen may be locked): not seen
        await setMainWindowSeen(ctx, true, false)
        await runTurn(page, WATCH, 1)
        await expect.poll(() => judged(page, WATCH), { timeout: 5_000 }).toBe('done')
        await page.waitForTimeout(1500)
        expect(await judged(page, WATCH)).toBe('done')

        // back at the desk with it on screen: cleared within a tick
        await setMainWindowSeen(ctx, true, true)
        await expect.poll(() => judged(page, WATCH), { timeout: 5_000 }).toBeNull()
    })
})
