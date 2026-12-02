import { test, expect, Page, ElectronApplication, _electron as electron } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, activateSession, resizeMainWindow, LaunchResult, REPO_ROOT, toggleSidebarView, openMapAround } from './helpers'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T40 — The Related dialog's relation tree.
 *
 * Seeded the way tonight's sessions look: a chief opened three leads, the first
 * lead opened a worker, and that worker opened a helper. Opened from the first
 * lead, the dialog shows the chief above, the other two leads beside and the
 * worker with its helper below. Judged in the DOM: where each row sits, which
 * session is on screen after a click, and whether a row fits a narrow window.
 */

const CHIEF = 'tr-chief-000-4000-8000-000000000001'
const LEAD_A = 'tr-lead-a-00-4000-8000-000000000002'
const LEAD_B = 'tr-lead-b-00-4000-8000-000000000003'
const LEAD_C = 'tr-lead-c-00-4000-8000-000000000004'
const WORKER = 'tr-worker-00-4000-8000-000000000005'
const HELPER = 'tr-helper-00-4000-8000-000000000006'
const LEAD_A_NAME = 'AI: tr1022 lead A'
const LEAD_B_NAME = 'AI: tr1022 lead B'
const HELPER_NAME = 'AI: tr1022 helper with a rather long name to check the cut'

const RELATIONS: SessionRelation[] = [
    { from: CHIEF, to: LEAD_A, kind: 'opened', at: 1 },
    { from: CHIEF, to: LEAD_B, kind: 'opened', at: 2 },
    { from: CHIEF, to: LEAD_C, kind: 'opened', at: 3 },
    { from: LEAD_A, to: WORKER, kind: 'opened', at: 4 },
    { from: WORKER, to: HELPER, kind: 'opened', at: 5 }
]

test.describe('T40 session tree', () => {
    let ctx: LaunchResult | undefined
    let relaunched: ElectronApplication | null = null
    const temps: string[] = []

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        if (relaunched) await relaunched.close().catch(() => undefined)
        relaunched = null
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    // One CLIMANAGER_HOME per launch, kept so a restart can use the same one.
    let homeDir = ''

    async function launch(): Promise<LaunchResult> {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-tree-t40-ws-'))
        homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-tree-t40-home-'))
        temps.push(folder, homeDir)
        return launchAppWithWorkspaces(
            [{
                id: 'ws-tree', name: 'CLImanger', path: folder, sessions: [
                    { id: CHIEF, name: 'AI: tr1022 chief' },
                    { id: LEAD_A, name: LEAD_A_NAME },
                    { id: LEAD_B, name: LEAD_B_NAME },
                    { id: LEAD_C, name: 'AI: tr1022 lead C' },
                    { id: WORKER, name: 'AI: tr1022 worker' },
                    { id: HELPER, name: HELPER_NAME }
                ]
            }],
            { config: { sessionRelations: RELATIONS }, env: { CLIMANAGER_HOME: homeDir } }
        )
    }

    // the session on screen: its terminal is visible (the header's Related button that marked it left — decision 0017)
    const onScreen = (p: Page, id: string) => p.locator(`[data-session-id="${id}"]:has(.xterm)`)
    const dialog = (p: Page) => p.locator('[data-related-list]')
    const section = (p: Page, where: string) => dialog(p).locator(`[data-related-tree="${where}"]`)
    const rowIn = (p: Page, where: string, id: string) => section(p, where).locator(`[data-related-row="${id}"]`)

    test('T40 a lead sees its sibling and goes there', async () => {
        ctx = await launch()
        const { page } = ctx
        await resizeMainWindow(ctx.app, 1280, 800)
        const shots = process.env.RELATED_SESSIONS_SHOTS
        if (shots) fs.mkdirSync(shots, { recursive: true })

        await activateSession(page, LEAD_A_NAME)
        await openMapAround(page, LEAD_A)
        await expect(dialog(page).locator('[data-related-toolbar]')).toBeVisible()

        await expect(rowIn(page, 'up', CHIEF)).toBeVisible()
        await expect(rowIn(page, 'side', LEAD_B)).toBeVisible()
        await expect(rowIn(page, 'side', LEAD_C)).toBeVisible()
        await expect(rowIn(page, 'down', WORKER)).toBeVisible()
        await expect(rowIn(page, 'down', HELPER)).toBeVisible()
        await expect(section(page, 'side').locator('[data-related-row]')).toHaveCount(2)
        // Last lines arrive on the next status poll; the shot should show them.
        if (shots) await expect(page.locator(`[data-related-last-line="${HELPER}"]`)).toBeVisible()
        if (shots) await page.screenshot({ path: path.join(shots, 'tree-1280.png') })

        // The helper hangs one level deeper than the worker.
        const worker = await rowIn(page, 'down', WORKER).boundingBox()
        const helper = await rowIn(page, 'down', HELPER).locator('[data-related-open]').boundingBox()
        const workerText = await rowIn(page, 'down', WORKER).locator('[data-related-open]').boundingBox()
        expect(worker && helper && workerText && helper.x).toBeGreaterThan(workerText!.x)

        await rowIn(page, 'side', LEAD_B).locator('[data-related-open]').click()
        await expect(dialog(page)).toBeHidden()
        await expect(onScreen(page, LEAD_B)).toBeVisible()
        await expect(onScreen(page, LEAD_A)).not.toBeVisible()
    })

    test('T40 narrow window keeps rows readable', async () => {
        ctx = await launch()
        const { page } = ctx
        await resizeMainWindow(ctx.app, 390, 800)
        const shots = process.env.RELATED_SESSIONS_SHOTS
        if (shots) fs.mkdirSync(shots, { recursive: true })

        await activateSession(page, LEAD_A_NAME)
        // 390 with the sidebar open leaves the session area ~110px: the list lives in the Map tab now, not over the
        // window (decision 0017) — measured with the sidebar closed, the way a narrow window is used
        await page.locator('button[title^="Close Sidebar"]').first().click()
        await openMapAround(page, LEAD_A)
        const panel = await dialog(page).locator('> div').nth(1).boundingBox()
        expect(panel).not.toBeNull()
        const panelRight = panel!.x + panel!.width

        // A long last line (a prompt with a deep path) is cut at the front, so its end — where the session is — stays visible.
        const lastLine = page.locator(`[data-related-last-line="${HELPER}"]`)
        await expect(lastLine).toBeVisible()
        if (shots) await page.screenshot({ path: path.join(shots, 'tree-390.png') })
        const tail = await lastLine.evaluate((el) => {
            const box = el.getBoundingClientRect()
            const caret = document.caretRangeFromPoint(box.right - 4, box.top + box.height / 2)
            return { cut: el.scrollWidth > el.clientWidth, offset: caret?.startOffset ?? -1, length: (el.textContent ?? '').length }
        })
        expect(tail.cut).toBe(true)
        expect(tail.offset).toBeGreaterThanOrEqual(tail.length - 3)

        // Even the deepest, longest-named row stays inside the dialog, and the name is not squeezed to nothing.
        const helperRow = rowIn(page, 'down', HELPER)
        await expect(helperRow).toBeVisible()
        for (const selector of ['', ' [data-related-open]', ' [data-related-copy-id]', ' [data-related-remove]']) {
            const box = await page.locator(`[data-related-row="${HELPER}"]${selector}`).boundingBox()
            expect(box, selector).not.toBeNull()
            expect(box!.x + box!.width, selector).toBeLessThanOrEqual(panelRight + 1)
        }
        const nameBox = await helperRow.locator('[data-related-open]').boundingBox()
        expect(nameBox!.width).toBeGreaterThan(120)
    })

    // The order of what the user looked at feeds the sidebar's All sessions list (and the dialog's
    // "Recently viewed" sort). Read off the sidebar now that the dialog has no Recent tab.
    const sidebarOrder = (p: Page, among: string[]) =>
        p.locator('[data-testid="sidebar-all-sessions"] [data-session-item]').evaluateAll(
            (rows, wanted) => rows.map(row => row.getAttribute('data-session-item')!).filter(id => (wanted as string[]).includes(id)),
            among
        )
    const recentOnDisk = (userDataDir: string): string[] =>
        JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).recentSessions ?? []

    test('T40 what you looked at is kept in order and survives a restart', async () => {
        ctx = await launch()
        const { page } = ctx
        await resizeMainWindow(ctx.app, 1280, 800)

        // Look at three sessions in turn; the All sessions list puts the last one first.
        await activateSession(page, LEAD_B_NAME)
        await activateSession(page, 'AI: tr1022 lead C')
        await activateSession(page, 'AI: tr1022 worker')
        await toggleSidebarView(page)
        await expect.poll(() => sidebarOrder(page, [LEAD_B, LEAD_C, WORKER])).toEqual([WORKER, LEAD_C, LEAD_B])

        // The order is on disk, so a restart brings it back.
        await expect.poll(() => recentOnDisk(ctx!.userDataDir)[0]).toBe(WORKER)
        const userDataDir = ctx.userDataDir
        temps.push(userDataDir)
        await ctx.app.close()
        ctx = undefined
        relaunched = await electron.launch({
            args: [path.join(REPO_ROOT, 'out/main/index.js')],
            env: {
                ...process.env,
                CLIMANGER_TEST_USERDATA: userDataDir,
                CLIMANGER_TERM_DEBUG: '1',
                CLIMANGER_TEST_HEADLESS: '1',
                CLIMANAGER_HOME: homeDir
            } as Record<string, string>
        })
        const page2 = await relaunched.firstWindow()
        await page2.locator(`[data-session-item="${HELPER}"]`).waitFor({ timeout: 30_000 })
        await expect.poll(() => sidebarOrder(page2, [WORKER, LEAD_C, LEAD_B])).toEqual([WORKER, LEAD_C, LEAD_B])

        // A deleted session leaves the list, on screen and on disk. Deleting while the shell still has a
        // child process (its startup under load) asks "terminate running processes?" in a native box no
        // one answers here — the 1.18.0/1.19.0 release runs stopped on that click. Wait the shell out first.
        await expect.poll(() => page2.evaluate((id) => window.api.hasRunningProcess(id), LEAD_B), { timeout: 30_000 }).toBe(false)
        const rowInSidebar = page2.locator(`[data-session-item="${LEAD_B}"]`)
        await rowInSidebar.hover()
        await rowInSidebar.getByTitle('Delete session').click()
        await expect(rowInSidebar).toHaveCount(0)
        await expect.poll(() => sidebarOrder(page2, [WORKER, LEAD_C, LEAD_B])).toEqual([WORKER, LEAD_C])
        await expect.poll(() => recentOnDisk(userDataDir)).not.toContain(LEAD_B)
    })

    test('T40 the dialog lists relations only, with no Recent or All tab (c17aa9c4)', async () => {
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        const shots = process.env.RELATED_SESSIONS_SHOTS
        if (shots) fs.mkdirSync(shots, { recursive: true })

        await activateSession(page, LEAD_A_NAME)
        await openMapAround(page, LEAD_A)
        await expect(rowIn(page, 'down', WORKER)).toBeVisible()
        // Every session is in the sidebar's All sessions view; the dialog does not list them again.
        await expect(dialog(page).locator('[role="tablist"], [data-related-tab]')).toHaveCount(0)
        await expect(dialog(page).locator('[data-related-recent], [data-related-all]')).toHaveCount(0)
        await expect(dialog(page).locator('[data-related-toolbar] [data-related-order]')).toBeVisible()
        // Sessions that are not related stay out: the dialog's owner aside, only the seeded tree is listed.
        await expect(dialog(page).locator('[data-related-row]')).toHaveCount(5)
        if (shots) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, 'relations-only-1280.png') }) }

        // The clipboard is the machine's, not the test's: put back what was there.
        const saved = await app.evaluate(({ clipboard }) => clipboard.readText())
        try {
            await dialog(page).locator(`[data-related-copy-id="${HELPER}"]`).click()
            await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(HELPER)
        } finally {
            await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), saved)
        }
        await resizeMainWindow(app, 390, 800)
        if (shots) { await page.waitForTimeout(2200); await page.screenshot({ path: path.join(shots, 'relations-only-390.png') }) }
    })

    test('T40 Copy for agent copies the related sessions with how an agent reaches them (df23dbd0)', async () => {
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        const shots = process.env.RELATED_SESSIONS_SHOTS
        if (shots) fs.mkdirSync(shots, { recursive: true })
        await activateSession(page, LEAD_A_NAME)
        await openMapAround(page, LEAD_A)
        await expect(rowIn(page, 'down', WORKER)).toBeVisible()
        // Before any assertion on the new button, so an old build leaves its "before" picture too.
        if (shots) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, 'copy-agent-1280.png') }) }

        const copyButton = dialog(page).locator('[data-related-copy-agent]')
        const clipboardText = (): Promise<string> => app.evaluate(({ clipboard }) => clipboard.readText())
        const saved = await clipboardText()
        try {
            await copyButton.click()
            await expect(copyButton).toHaveText('Copied')
            const all = await clipboardText()
            expect(all.split('\n')[0]).toBe(`Sessions related to "${LEAD_A_NAME}" (id ${LEAD_A}) in CLI Manager`)
            for (const id of [WORKER, HELPER, CHIEF, LEAD_B, LEAD_C]) expect(all).toContain(`id ${id}`)
            // Each session under the part of the tree it sits in, below first like the dialog.
            const below = all.indexOf('Below this session')
            const above = all.indexOf('Above this session')
            const beside = all.indexOf('Beside this session')
            expect(below).toBeGreaterThanOrEqual(0)
            expect(below < all.indexOf(`id ${WORKER}`) && all.indexOf(`id ${WORKER}`) < above).toBe(true)
            expect(above < all.indexOf(`id ${CHIEF}`) && all.indexOf(`id ${CHIEF}`) < beside).toBe(true)
            expect(beside < all.indexOf(`id ${LEAD_B}`)).toBe(true)
            expect(all).toContain('read_output')
            expect(all).toContain('send_input')

            // Ticked rows narrow it to those sessions.
            await dialog(page).locator(`[data-related-select="${LEAD_B}"]`).click()
            await copyButton.click()
            await expect.poll(clipboardText).not.toBe(all)
            const picked = await clipboardText()
            expect(picked).toContain(`id ${LEAD_B}`)
            for (const id of [WORKER, HELPER, CHIEF, LEAD_C]) expect(picked).not.toContain(`id ${id}`)
            expect(picked).not.toContain('Below this session')
        } finally {
            await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), saved)
        }

        // A narrow window keeps the button inside the dialog.
        await resizeMainWindow(app, 390, 800)
        // 390 with the sidebar open leaves the session area ~110px: the list lives in the Map tab now, not over the
        // window (decision 0017) — measured with the sidebar closed, the way a narrow window is used
        await page.locator('button[title^="Close Sidebar"]').first().click()
        await page.waitForTimeout(500)
        const panel = (await dialog(page).boundingBox())!
        const box = (await copyButton.boundingBox())!
        expect(box.x).toBeGreaterThanOrEqual(panel.x)
        expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width + 1)
        if (shots) { await page.waitForTimeout(1500); await page.screenshot({ path: path.join(shots, 'copy-agent-390.png') }) }
    })
})
