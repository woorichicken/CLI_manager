import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { activateSession, closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

/**
 * T2073 in the app: at 460, 900 and 1200 with a wide sidebar the buttons are whole; Copy for agent hands over the hidden items too
 * (the page's clipboard is replaced: the person's own is left alone);
 * the stored checklist is not changed by hiding. T2073_SHOTS=<dir> (+ T2073_LABEL) keeps pictures,
 * T2073_BEFORE=1 only those (an older build).
 */

const SIZES = [{ width: 900, sidebar: 256 }, { width: 1200, sidebar: 440 }, { width: 460, sidebar: 0 }]
const STEPS = ['Book the hall', 'Ask the neighbours for the long tables and the two benches', 'Order the flowers', 'Print the programme', 'Rent the lamps', 'Call the baker about the bread for Saturday', 'Choose the songs', 'Write the welcome', 'Collect the keys', 'Set out the chairs']
const checklists = [
    { id: 'fair', title: 'Winter fair', tags: ['event', 'weekend'], items: STEPS.map((text, i) => ({ id: `s${i}`, text, createdAt: 1, ...([0, 1, 2, 3, 5, 6].includes(i) ? { doneAt: 2 } : {}) })) },
    { id: 'garden', title: 'Roof garden', items: [{ id: 'basil', text: 'Sow basil', createdAt: 1 }] }
].map((list, i) => ({ client: 'app', createdAt: i + 1, updatedAt: 1, workspaceId: 'studio', ...list }))

async function sidebarTo(page: Page, width: number): Promise<void> {
    const handle = page.locator('.cursor-col-resize').first()
    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, 400)
    await page.mouse.down()
    await page.mouse.move(width, 400, { steps: 5 })
    await page.mouse.up()
}

test('T2073 the done items are hidden in the app', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2073-'))
    const ctx = await launchAppWithWorkspaces([{ id: 'studio', name: 'Studio', path: home, sessions: [{ id: 'desk', name: 'Sketches' }] }], {
        settings: { showHomeWorkspace: false, portMonitorEnabled: false }, config: { checklists },
        env: { CLIMANAGER_HOME: home, CODEX_HOME: path.join(home, 'codex') }
    })
    const items = () => ctx.page.locator('[data-checklist-item]')
    const hide = () => ctx.page.getByTestId('checklist-hide-done')
    const each = async (name: string): Promise<void> => {
        for (const { width, sidebar } of SIZES) {
            await resizeMainWindow(ctx.app, width, 800)
            await expect.poll(() => ctx.page.evaluate(() => window.innerWidth)).toBe(width)
            const toggle = ctx.page.locator(`[title^="${sidebar ? 'Open' : 'Close'} Sidebar"]:visible`).first()
            if (await toggle.isVisible()) await toggle.click()
            if (sidebar) await sidebarTo(ctx.page, sidebar)
            await ctx.page.mouse.move(width / 2, 795)
            await ctx.page.waitForTimeout(300)
            if (process.env.T2073_SHOTS) await ctx.page.screenshot({ path: path.join(process.env.T2073_SHOTS, `${process.env.T2073_LABEL ?? 'after'}-${name}-${width}.png`) })
            if (process.env.T2073_BEFORE) continue
            const cut = await ctx.page.evaluate(() => {
                const panel = document.querySelector('[data-testid="checklist-detail"]')!.getBoundingClientRect()
                return ['checklist-copy-agent', 'checklist-hide-done', 'checklist-delete'].filter((id) => {
                    const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
                    const box = el.getBoundingClientRect()
                    return box.left < panel.left || box.right > panel.right || el.scrollWidth > el.clientWidth + 1
                })
            })
            expect(cut, `cut off at ${width}`).toEqual([])
        }
    }
    try {
        await activateSession(ctx.page, 'Sketches')
        await ctx.page.getByTestId('checklist-chip').click()
        await expect(ctx.page.getByTestId('checklist-title')).toHaveText('Winter fair')
        await each('all')
        if (process.env.T2073_BEFORE) return
        await hide().click()
        await expect(hide()).toHaveText('6 hidden')
        await expect(items()).toHaveCount(4)
        await each('hidden')
        await ctx.page.evaluate(() => {
            navigator.clipboard.writeText = async (text) => { document.body.dataset.copied = text }
        })
        await ctx.page.getByTestId('checklist-copy-agent').click()
        await expect(ctx.page.getByTestId('checklist-copy-agent')).toHaveText('Copied')
        expect(await ctx.page.evaluate(() => document.body.dataset.copied)).toMatch(/^1\. \[x\] Book the hall\n(.*\n){8}10\. \[ \] Set out the chairs$/m)
        await items().filter({ hasText: 'Rent the lamps' }).getByRole('checkbox').click()
        await expect(items().filter({ hasText: 'Rent the lamps' })).toHaveAttribute('data-item-done', 'true')
        await expect(items()).toHaveCount(4)
        const kept = (): string => fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf-8')
        await expect.poll(() => (JSON.parse(kept()) as { checklists: Array<{ items: Array<{ doneAt?: number }> }> }).checklists[0].items.filter((item) => item.doneAt).length).toBe(7)
        expect(kept()).not.toContain('hide-done')
    } finally {
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
