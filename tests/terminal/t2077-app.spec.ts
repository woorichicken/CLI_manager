import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { activateSession, closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

/**
 * T2077 in the app, at 900, 1100, 1200 (the window it opens with), 1220 and 1280: Bots and Leads are as wide as each other, and a checklist's Hide done and Delete are up at its title,
 * their words on screen, with «Add an item…» last. T2077_SHOTS=<dir> (+ T2077_LABEL) keeps pictures, dark and light; T2077_BEFORE=1 only those (an older build).
 */

const STEPS = ['Book the hall', 'Ask the neighbours for the long tables', 'Order the flowers', 'Print the programme', 'Rent the lamps', 'Call the baker about the bread', 'Choose the songs', 'Write the welcome', 'Collect the keys', 'Set out the chairs']
const checklists = [
    { id: 'fair', title: 'Winter fair', tags: ['event', 'weekend'], items: STEPS.map((text, i) => ({ id: `s${i}`, text, createdAt: 1, ...(i < 4 ? { doneAt: 2 } : {}) })) },
    { id: 'garden', title: 'Roof garden', items: [{ id: 'basil', text: 'Sow basil', createdAt: 1 }] },
    { id: 'shed', title: 'Paint the shed', items: [] }
].map((list, i) => ({ client: 'app', createdAt: i + 1, updatedAt: 1, workspaceId: 'studio', ...list }))

test('T2077 both screens in the app', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2077-'))
    const ctx = await launchAppWithWorkspaces([{ id: 'studio', name: 'Studio', path: home, sessions: [{ id: 'desk', name: 'Sketches' }, { id: 'plan', name: 'Harbour plan', role: 'lead' }] }], {
        settings: { showHomeWorkspace: false, showBots: true, portMonitorEnabled: false }, config: { checklists },
        env: { CLIMANAGER_HOME: home, CODEX_HOME: path.join(home, 'codex') }
    })
    try {
        const { app, page } = ctx
        const by = (id: string) => page.getByTestId(id)
        const box = async (selector: string) => (await page.locator(selector).boundingBox())!
        const idle = new Map<number, unknown>()
        const each = async (name: string, check: (width: number) => Promise<void>, before?: () => Promise<void>): Promise<void> => {
            for (const width of [1280, 1220, 1200, 1100, 900]) {
                await resizeMainWindow(app, width, 800)
                await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
                await page.mouse.move(width / 2, 795)
                await page.waitForTimeout(250)
                await before?.()
                for (const theme of process.env.T2077_SHOTS && [1280, 1200, 900].includes(width) ? ['light', 'dark'] : []) {
                    await page.evaluate((to) => { document.documentElement.classList.remove('dark', 'light'); document.documentElement.classList.add(to) }, theme)
                    await page.waitForTimeout(350)
                    await page.screenshot({ path: path.join(process.env.T2077_SHOTS!, `${name}-${theme}-${width}-${process.env.T2077_LABEL ?? 'after'}.png`) })
                }
                if (!process.env.T2077_BEFORE) await check(width)
            }
        }
        await app.evaluate(({ ipcMain }) => {
            ipcMain.removeHandler('list-remote-bots')
            ipcMain.handle('list-remote-bots', () => [{
                host: 'attic', hostId: 'attic', hostName: 'Attic', problem: null,
                bots: ['anchor', 'beacon', 'compass', 'dinghy', 'ember'].map((name, i) => ({ name, sessionId: null, needsYou: [0, 4, 20, 0, 14][i], openItems: i }))
            }])
        })
        await page.reload()
        await expect(page.locator('[data-bots-view="bots"]')).toHaveText('Bots38')
        await activateSession(page, 'Sketches')
        await each('sidebar', async (width) => {
            const [bots, leads, settings] = [await box('[data-bots-view="bots"]'), await box('[data-bots-view="leads"]'), await box('[data-sidebar-bots-settings]')]
            expect(bots.width, `at ${width}`).toBeCloseTo(leads.width, 1)
            expect(leads.y).toBe(bots.y)
            expect(settings.x).toBeGreaterThan(leads.x + leads.width)
        })
        await by('checklist-chip').click()
        await expect(by('checklist-title')).toHaveText('Winter fair')
        await each('checklist', async (width) => {
            const [title, copy, hide, remove, add, detail] = await Promise.all(['title', 'copy-agent', 'hide-done', 'delete', 'add-input', 'detail'].map((id) => box(`[data-testid="checklist-${id}"]`)))
            expect(title.width, `the title at ${width}`).toBeGreaterThanOrEqual(120)
            expect(Math.abs(copy.y + copy.height / 2 - title.y - title.height / 2), `at ${width}`).toBeLessThanOrEqual(1)
            expect(hide.y, `at ${width}`).toBe(remove.y)
            expect.soft(hide.y - copy.y, `the lines at ${width}`).toBe(width === 900 ? 36 : 0)
            expect(remove.x - hide.x - hide.width, `Delete is apart at ${width}`).toBeCloseTo(24, 1)
            expect(remove.x + remove.width, `at ${width}`).toBeLessThanOrEqual(detail.x + detail.width - 23.9)
            expect(detail.y + detail.height - add.y - add.height, `under the last field at ${width}`).toBeLessThanOrEqual(24)
            idle.set(width, [copy, hide, remove])
        })
        const same = async (width: number): Promise<void> => {
            expect(await Promise.all(['copy-agent', 'hide-done', 'delete'].map((id) => box(`[data-testid="checklist-${id}"]`))), `nothing moved at ${width}`).toEqual(idle.get(width))
        }
        /** What is drawn of the button's words; the part for screen readers is a pixel wide. */
        const seen = (id: string): Promise<string> => by(id).evaluate((el) => {
            const copy = el.cloneNode(true) as HTMLElement
            copy.querySelectorAll('.sr-only').forEach((part) => part.remove())
            const shown = Array.from(el.querySelectorAll('span')).filter((part) => part.getBoundingClientRect().width <= 1 && part.textContent === el.textContent)
            return shown.length ? '' : copy.textContent!.trim()
        })
        await each('checklist-asked', async (width) => {
            await expect(by('checklist-delete')).toHaveAttribute('data-state', 'confirm')
            expect.soft(await seen('checklist-delete'), `at ${width}`).toBe('Click again')
            await same(width)
        }, async () => {
            await by('checklist-project').focus()
            await by('checklist-delete').click()
        })
        await by('checklist-hide-done').click()
        await each('checklist-hidden', async (width) => {
            expect.soft(await seen('checklist-hide-done'), `at ${width}`).toBe('4 hidden')
            await same(width)
        })
        if (process.env.T2077_BEFORE) return
        await expect(page.locator('[data-checklist-item]')).toHaveCount(6)
        const removeRow = async (): Promise<string[]> => (JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf-8')) as { checklists: Array<{ id: string }> }).checklists.map((list) => list.id)
        await by('checklist-delete').click()
        expect(await removeRow()).toContain('fair')
        await by('checklist-delete').click()
        await expect.poll(removeRow).toEqual(['garden', 'shed'])
    } finally {
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
