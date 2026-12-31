import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, sessionsWithAgents, writeToTerminal } from './helpers'

/**
 * T2132 in the app: three sessions wait for their subagents and print nothing. All are drawn at work, in the sidebar, the
 * tabs, the Map and Work, whose «Your turn» lists them as ever. The one whose Claude Code ends without a word, its shell's
 * prompt landing in the box it left, and the one started again in place are drawn finished; the last one when its agents end.
 */
const MOCK = path.join(REPO_ROOT, 'tests/terminal/fixtures/agents-wait-mock.cjs')
const WAITING = ['s-ends', 's-stays', 's-again']

for (const width of [1200, 480]) test(`T2132 a silent wait is drawn at work while Claude Code is in front, ${width} wide`, async () => {
    test.setTimeout(150_000)
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t2132-')))
    let ctx: LaunchResult | undefined
    try {
        const agent = path.join(root, 'claude')
        const rc = path.join(root, 'rc')
        fs.writeFileSync(agent, `#!/bin/bash\nexec -a claude node ${MOCK}\n`, { mode: 0o755 })
        fs.writeFileSync(rc, "PS1='\\r❯ '\n")
        const initialCommand = `exec bash --noprofile --rcfile ${rc} -i`
        ctx = await launchAppWithWorkspaces([{ id: 'w-t2132', name: 'T2132', path: root, sessions: [
            { id: 's-home', name: 'Home' }, { id: 's-ends', name: 'Ends', initialCommand }, { id: 's-stays', name: 'Stays', initialCommand }, { id: 's-again', name: 'Again', initialCommand }
        ] }], { settings: { showSessionStatus: true, showBots: false }, workView: 'list' })
        const { page } = ctx
        await chooseSidebarView(page, 'tree')
        await page.locator('[data-session-item="s-stays"]').click()
        await page.locator('[data-session-item="s-home"]').click()
        // hidden terminals keep their size: the window's width is the drawing's here, not Claude's
        await resizeMainWindow(ctx.app, width, 800)
        const text = (id: string): Promise<string> => page.evaluate((sid) => (window as unknown as { __termDebug: { text: (id: string) => string } }).__termDebug.text(sid), id)
        const dot = (id: string) => page.locator(`[data-session-item="${id}"] [data-session-status]`)
        const count = (state: string) => page.locator(`[data-testid="sidebar-status-summary"] [data-status-pill="${state}"]`)
        for (const id of WAITING) {
            await expect.poll(() => text(id), { timeout: 20_000 }).toMatch(/^❯ *$/m)
            await writeToTerminal(page, id, `${agent}\r`)
        }
        for (const id of WAITING) await expect.poll(() => text(id), { timeout: 20_000 }).toContain('Waiting for 2 background agents')
        // past the first second of the wait, which can be green until the program in front is known
        await expect.poll(() => sessionsWithAgents(page), { timeout: 10_000 }).toEqual(expect.arrayContaining(WAITING)).catch(() => undefined)
        for (const id of WAITING) await expect(dot(id)).toHaveAttribute('data-session-status', 'working')
        // twice the time between two looks at the program in front
        for (let second = 0; second < 11; second++) {
            for (const id of WAITING) expect(await dot(id).getAttribute('data-session-status')).toBe('working')
            await page.waitForTimeout(1000)
        }
        await expect(count('done')).toHaveAttribute('data-count', '0')
        await expect(page.getByTestId('sidebar-status-summary')).toContainText('3 working')

        const open = async (view: string): Promise<void> => {
            await page.getByTestId('sidebar-view-menu').click()
            await page.getByTestId('sidebar-view-menu-list').locator(`[data-view-tab="${view}"]`).click()
        }
        await open('map')
        await expect(page.locator('[data-map-page] [data-map-node="s-stays"]')).toHaveAttribute('data-map-state', 'working')
        await open('board')
        const work = page.locator('[data-board-page]')
        for (const id of WAITING) await expect(work.locator(`[data-work-turn="${id}"]`)).toBeVisible()
        await expect(work.locator('[data-board-card="s-stays"]')).toHaveAttribute('data-state', 'working')
        await expect(work.locator('[data-board-pill="working"]')).toContainText('3')
        await page.keyboard.press('Escape')

        await page.evaluate(async (cwd) => {
            const { api } = window as unknown as { api: { killTerminal(id: string): Promise<void>; createTerminal(id: string, cwd: string, cols: number, rows: number): Promise<unknown> } }
            await api.killTerminal('s-again')
            await api.createTerminal('s-again', cwd, 120, 40)
        }, root)
        await expect(dot('s-again')).toHaveAttribute('data-session-status', 'done', { timeout: 10_000 })
        await writeToTerminal(page, 's-ends', 'q')
        await expect(dot('s-ends')).toHaveAttribute('data-session-status', 'done', { timeout: 10_000 })
        expect(await text('s-ends')).toContain('Waiting for 2 background agents')
        await expect(dot('s-stays')).toHaveAttribute('data-session-status', 'working')
        await writeToTerminal(page, 's-stays', 'f')
        await expect(dot('s-stays')).toHaveAttribute('data-session-status', 'done', { timeout: 15_000 })
        await expect(count('done')).toHaveAttribute('data-count', '3')
        expect(ctx.pageErrors).toEqual([])
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
})
