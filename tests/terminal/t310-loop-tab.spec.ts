import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { LaunchResult, closeApp, launchAppWithWorkspaces, resizeMainWindow, termState, termText, writeToTerminal } from './helpers'

/**
 * T310 — the Loop Dashboard is a tab of the main window (fb-1204 6a5d4ff2, the person's answer 12-04: 「(가) 메인 탭
 * 줄의 앱 탭」). It was a window of its own (`?mode=loop`).
 *
 *   - the header button opens a tab (`app:loop`), not a window; pressed again it sends the tab back
 *   - Esc inside the loop terminal goes to the terminal (an agent's Stop); Esc on the page goes back to the session
 *   - behind the sessions, the loop terminal gets no PTY resize (rendering invariant 2); in front again, exactly one
 *   - ⌘W closes the tab only; the loop terminal keeps running and its screen comes back when the tab opens again
 *   - a session shown sends the tab back; «Promote to Loop» opens the tab; an attach run's «Open session» opens the
 *     tab on that loop
 */

const WORKSPACE = 'ws-310'
const SESSION = 's310-shell'
const PROJECT = 'lp-310'
const TERM = 'term-310-loop'
const LOOP_PAGE = '[data-loop-page]'
const SHOTS = process.env.T310_SHOTS
const LABEL = process.env.T310_LABEL ?? 'after'

/** Prints the terminal's size once, then on every SIGWINCH — what the PTY saw, not what xterm draws. */
const WATCHER = `const fs = require('fs')
const file = process.argv[2]
const log = () => fs.appendFileSync(file, process.stdout.columns + 'x' + process.stdout.rows + '\\n')
log()
process.stdout.on('resize', log)
setInterval(() => {}, 1 << 30)
`

function sizes(file: string): string[] {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []
}

async function loopActive(ctx: LaunchResult): Promise<boolean> {
    return (await ctx.page.locator(LOOP_PAGE).getAttribute('data-active').catch(() => null)) === 'true'
}

async function shot(ctx: LaunchResult, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await ctx.page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

test.describe('T310 the Loop tab', () => {
    let ctx: LaunchResult | undefined
    let dir: string

    test.beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t310-'))
    })
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        fs.rmSync(dir, { recursive: true, force: true })
    })

    test('a tab of the main window: Esc, PTY size behind, ⌘W, a session shown, Promote, Open session', async () => {
        test.setTimeout(180_000)
        const loopFolder = fs.mkdtempSync(path.join(dir, 'loop-'))
        const otherFolder = fs.mkdtempSync(path.join(dir, 'other-'))
        ctx = await launchAppWithWorkspaces(
            [
                { id: WORKSPACE, name: 'T310WS', path: dir, sessions: [{ id: SESSION, name: 'T310 shell' }] },
                { id: 'ws-310-other', name: 'T310Other', path: otherFolder, sessions: [] }
            ],
            {
                config: {
                    loopProjects: [{ id: PROJECT, name: 'T310Loop', path: loopFolder, sourceWorkspaceId: WORKSPACE, createdAt: 1700000000000 }],
                    loopSessions: [{ id: 'ls-310', loopProjectId: PROJECT, terminalId: TERM, cliToolName: 'claude', status: 'ready', loopCount: 0, lastLoopAt: null, startedAt: 1700000000000 }]
                }
            }
        )
        const page = ctx.page
        page.on('pageerror', (e) => console.log('[T310 pageerror]', e.stack))
        await resizeMainWindow(ctx.app, 1280, 800)
        await shot(ctx, '1-header')

        // --- the header button opens a tab, not a window -----------------------------------------------------
        const button = page.locator('button[data-loop-button]')
        await expect(button).toHaveAttribute('title', 'Loop Dashboard')
        await button.click()
        await expect(page.locator(LOOP_PAGE)).toHaveAttribute('data-active', 'true')
        await expect(page.locator('[data-page-tab="app:loop"]')).toHaveAttribute('data-active', 'true')
        expect(ctx.app.windows()).toHaveLength(1)
        await expect(page.locator('[data-loop-project="lp-310"]')).toBeVisible()
        await expect.poll(() => termState(page, TERM), { timeout: 30_000 }).not.toBeNull()
        await writeToTerminal(page, TERM, 'echo T310-MARK-$((6*7))\r')
        await expect.poll(() => termText(page, TERM), { timeout: 15_000 }).toContain('T310-MARK-42')
        await shot(ctx, '2-loop-tab')

        // --- Esc in the loop terminal is the terminal's -----------------------------------------------------
        await writeToTerminal(page, TERM, 'cat -v\r')
        await page.waitForTimeout(500)
        await page.locator(`${LOOP_PAGE} .xterm`).first().click()
        await page.keyboard.press('Escape')
        await page.keyboard.press('Enter')
        await expect.poll(() => termText(page, TERM), { timeout: 10_000 }).toContain('^[')
        expect(await loopActive(ctx), 'Esc in the terminal does not leave the tab').toBe(true)
        await writeToTerminal(page, TERM, '\x03')

        // --- behind the sessions: no PTY resize; in front again: one ------------------------------------------
        const sizeFile = path.join(dir, 'sizes.txt')
        const watcher = path.join(dir, 'watch.cjs')
        fs.writeFileSync(watcher, WATCHER)
        await writeToTerminal(page, TERM, `node ${watcher} ${sizeFile}\r`)
        await expect.poll(() => sizes(sizeFile).length, { timeout: 15_000 }).toBe(1)
        const before = await termState(page, TERM)

        // Esc on the page itself: back to the session; the tab stays in the row
        await page.locator(LOOP_PAGE).focus()
        await page.keyboard.press('Escape')
        await expect.poll(() => loopActive(ctx!)).toBe(false)
        await expect(page.locator('[data-page-tab="app:loop"]')).toHaveCount(1)
        await resizeMainWindow(ctx.app, 1100, 700)
        await page.waitForTimeout(600)
        await resizeMainWindow(ctx.app, 1240, 760)
        await page.waitForTimeout(1500)
        expect(sizes(sizeFile), 'a loop terminal behind the sessions gets no SIGWINCH').toHaveLength(1)
        const behind = await termState(page, TERM)
        expect([behind?.cols, behind?.rows]).toEqual([before?.cols, before?.rows])

        await page.locator('[data-page-tab="app:loop"]').click()
        await expect.poll(() => loopActive(ctx!)).toBe(true)
        await expect.poll(() => sizes(sizeFile).length, { timeout: 5_000 }).toBe(2)
        await page.waitForTimeout(1000)
        expect(sizes(sizeFile), 'one resize when it comes back').toHaveLength(2)

        // --- the button again sends it back; again brings it ------------------------------------------------
        await button.click()
        await expect.poll(() => loopActive(ctx!)).toBe(false)
        await button.click()
        await expect.poll(() => loopActive(ctx!)).toBe(true)

        // --- ⌘W closes the tab only; the loop keeps running ------------------------------------------------
        await page.locator(LOOP_PAGE).focus()
        await page.keyboard.press('Meta+w')
        await expect(page.locator('[data-page-tab="app:loop"]')).toHaveCount(0)
        await expect(page.locator(LOOP_PAGE)).toHaveCount(0)
        const config = JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf8'))
        expect(config.workspaces.find((w: { id: string }) => w.id === WORKSPACE).sessions.map((s: { id: string }) => s.id)).toEqual([SESSION])
        await page.waitForTimeout(800)
        await button.click()
        await expect.poll(() => loopActive(ctx!)).toBe(true)
        await expect.poll(() => termText(page, TERM), { timeout: 15_000 }).toContain('T310-MARK-42')
        // the watcher still runs (the same PTY): one more line for the new view's size at most
        expect(sizes(sizeFile).length).toBeLessThanOrEqual(3)

        // --- a session shown sends the tab back --------------------------------------------------------------
        await page.locator(`[data-session-item="${SESSION}"]`).click()
        await expect.poll(() => loopActive(ctx!)).toBe(false)
        await expect(page.locator('[data-page-tab="app:loop"]')).toHaveCount(1)
        await expect(page.locator(`[data-session-tab="${SESSION}"]`)).toHaveCount(1)

        // --- «Promote to Loop» opens the tab (it opened the window) -------------------------------------------
        await page.locator('[data-page-tab-close="app:loop"]').click({ force: true })
        await expect(page.locator(LOOP_PAGE)).toHaveCount(0)
        await page.getByText('T310Other', { exact: true }).first().click({ button: 'right' })
        await page.getByText('Promote to Loop', { exact: true }).click()
        await expect.poll(() => loopActive(ctx!)).toBe(true)
        await expect(page.locator('[data-loop-project]')).toHaveCount(2)
        expect(ctx.app.windows()).toHaveLength(1)
        // pick the promoted project, so «Open session» below has to move the selection
        await page.locator('[data-loop-project]').filter({ hasText: 'T310Other' }).click()
        await expect(page.locator('[data-loop-project]').filter({ hasText: 'T310Other' })).toHaveAttribute('data-selected', 'true')

        // --- an attach run's «Open session»: the tab, on that loop -----------------------------------------
        await page.locator('[data-page-tab-close="app:loop"]').click({ force: true })
        await expect(page.locator(LOOP_PAGE)).toHaveCount(0)
        const opened = await page.evaluate((id) => (window as unknown as { api: { openCronSession: (s: string) => Promise<{ success: boolean; data?: boolean }> } }).api.openCronSession(id), TERM)
        expect(opened).toEqual({ success: true, data: true })
        await expect.poll(() => loopActive(ctx!)).toBe(true)
        await expect(page.locator('[data-loop-project="lp-310"]')).toHaveAttribute('data-selected', 'true', { timeout: 10_000 })
        await expect(page.getByTestId('loop-tab-loops')).toBeVisible()
        expect(ctx.app.windows()).toHaveLength(1)
        await shot(ctx, '3-open-session')

        expect(ctx.pageErrors).toEqual([])
    })

    // PR #288 review: two loops. Closing and opening the tab keeps the loop and the tab the person was on — the first
    // render (no projects yet) read as «the selected one was removed» and wiped it; and an attach run's «Open session»
    // is applied once, not again on every reopen.
    test('reopening keeps the loop and tab the person was on; an old «Open session» is not replayed', async () => {
        test.setTimeout(120_000)
        const folderA = fs.mkdtempSync(path.join(dir, 'a-'))
        const folderB = fs.mkdtempSync(path.join(dir, 'b-'))
        const loopSession = (id: string, project: string, terminal: string) =>
            ({ id, loopProjectId: project, terminalId: terminal, cliToolName: 'claude', status: 'ready', loopCount: 0, lastLoopAt: null, startedAt: 1700000000000 })
        ctx = await launchAppWithWorkspaces(
            [{ id: WORKSPACE, name: 'T310WS', path: dir, sessions: [{ id: SESSION, name: 'T310 shell' }] }],
            {
                config: {
                    loopProjects: [
                        { id: 'lp-310a', name: 'T310LoopA', path: folderA, sourceWorkspaceId: WORKSPACE, createdAt: 1700000000000 },
                        { id: 'lp-310b', name: 'T310LoopB', path: folderB, sourceWorkspaceId: WORKSPACE, createdAt: 1700000000001 }
                    ],
                    loopSessions: [loopSession('ls-310a', 'lp-310a', 'term-310a'), loopSession('ls-310b', 'lp-310b', 'term-310b')]
                }
            }
        )
        const page = ctx.page
        const button = page.locator('button[data-loop-button]')
        const loopA = page.locator('[data-loop-project="lp-310a"]')
        const loopB = page.locator('[data-loop-project="lp-310b"]')
        const closeTab = async () => {
            await page.locator('[data-page-tab-close="app:loop"]').click({ force: true })
            await expect(page.locator(LOOP_PAGE)).toHaveCount(0)
        }
        const reopen = async () => {
            await button.click()
            await expect.poll(() => loopActive(ctx!)).toBe(true)
            // the list has come (the wipe happened on the render before it)
            await expect(loopA).toBeVisible()
            await page.waitForTimeout(800)
        }

        // the loop the person picked survives a close and reopen
        await reopen()
        await expect(loopA).toHaveAttribute('data-selected', 'true')
        await loopB.click()
        await expect(loopB).toHaveAttribute('data-selected', 'true')
        await closeTab()
        await reopen()
        await expect(loopB, 'the loop picked before closing').toHaveAttribute('data-selected', 'true')
        await expect(loopA).not.toHaveAttribute('data-selected', 'true')

        // «Open session» on loop A: once
        await closeTab()
        const opened = await page.evaluate((id) => (window as unknown as { api: { openCronSession: (s: string) => Promise<{ success: boolean; data?: boolean }> } }).api.openCronSession(id), 'term-310a')
        expect(opened).toEqual({ success: true, data: true })
        await expect.poll(() => loopActive(ctx!)).toBe(true)
        await expect(loopA).toHaveAttribute('data-selected', 'true', { timeout: 10_000 })
        // the person moves on: loop B, then the Autocron tab
        await loopB.click()
        await page.getByTestId('loop-tab-autocron').click()
        await expect(page.getByTestId('autocron-panel')).toBeVisible()
        await closeTab()
        await button.click()
        await expect.poll(() => loopActive(ctx!)).toBe(true)
        await page.waitForTimeout(1500)
        await expect(page.getByTestId('autocron-panel'), 'still on Autocron — the old reveal did not come back').toBeVisible()
        await page.getByTestId('loop-tab-loops').click()
        await expect(loopB).toHaveAttribute('data-selected', 'true')
        expect(ctx.pageErrors).toEqual([])
    })
})
