import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { activateSession, closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

/**
 * T2077 in the app, at 520, 900, 1100, 1200 (the window it opens with), 1220 and 1280: Bots and Leads are as wide as each other, and a checklist's Hide done and Delete are up at its title,
 * their words on screen, Delete neither beside nor under Copy for agent, with «Add an item…» last. T2077_SHOTS=<dir> (+ T2077_LABEL) keeps pictures, dark and light; T2077_BEFORE=1 only those (an older build).
 */

const STEPS = ['Book the hall', 'Ask the neighbours for the long tables', 'Order the flowers', 'Print the programme', 'Rent the lamps', 'Call the baker about the bread', 'Choose the songs', 'Write the welcome', 'Collect the keys', 'Set out the chairs']
const checklists = [
    { id: 'fair', title: 'Winter fair', tags: ['event', 'weekend'], items: STEPS.map((text, i) => ({ id: `s${i}`, text, createdAt: 1, ...(i < 4 ? { doneAt: 2 } : {}) })) },
    { id: 'garden', title: 'Roof garden', items: [{ id: 'basil', text: 'Sow basil', createdAt: 1 }] },
    { id: 'shed', title: 'Paint the shed', items: [] }
].map((list, i) => ({ client: 'app', createdAt: i + 1, updatedAt: 1, workspaceId: 'studio', ...list }))

/** A window's width and height, and how many whole items it showed when Hide done and Delete were a row under them (9df4a8f5b). */
const LOW = [
    [480, 500, 0], [480, 600, 0], [480, 800, 0], [520, 500, 0], [520, 600, 0], [520, 800, 1], [600, 500, 0], [600, 600, 0], [600, 800, 4],
    [760, 500, 0], [760, 600, 1], [760, 800, 6], [900, 500, 4], [900, 600, 8], [900, 800, 10], [1200, 500, 5], [1200, 600, 8], [1200, 800, 10]
]

test('T2077 the items stay on screen in a narrow and low window of the app, and «Add an item…» too', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2077-low-'))
    const ctx = await launchAppWithWorkspaces([{ id: 'studio', name: 'Studio', path: home, sessions: [{ id: 'desk', name: 'Sketches' }] }], {
        settings: { showHomeWorkspace: false, portMonitorEnabled: false }, config: { checklists }, env: { CLIMANAGER_HOME: home, CODEX_HOME: path.join(home, 'codex') }
    })
    try {
        const { app, page } = ctx
        await activateSession(page, 'Sketches')
        await page.getByTestId('checklist-chip').click()
        await expect(page.getByTestId('checklist-title')).toHaveText('Winter fair')
        const table: string[] = []
        for (const chosen of [0, 2]) for (const [width, height, before] of LOW) {
            if (chosen && !(await page.getByRole('toolbar', { name: 'Selected items' }).count())) {
                await resizeMainWindow(app, 1200, 800)
                for (const i of [0, 1]) await page.getByTestId('checklist-item-text').nth(i).click({ modifiers: ['ControlOrMeta'] })
            }
            await resizeMainWindow(app, width, height)
            await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, height])
            await page.waitForTimeout(150)
            if (process.env.T2077_SHOTS && (chosen ? width === 520 && height === 800 || width === 900 && height === 800 : width === 480 && height === 800 || width === 520 && height === 500)) await page.screenshot({ path: path.join(process.env.T2077_SHOTS, `low-${width}x${height}${chosen ? '-chosen' : ''}-${process.env.T2077_LABEL ?? 'after'}.png`) })
            const { side, whole, field, scrolls, bar } = await page.evaluate(() => {
                const find = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-testid="checklist-${id}"]`)!
                const detail = find('detail').getBoundingClientRect()
                const field = find('add-input').closest('form')!
                const at = field.getBoundingClientRect()
                const bar = document.querySelector('[role="toolbar"][aria-label="Selected items"]')?.getBoundingClientRect()
                const end = Math.min(find('items').getBoundingClientRect().bottom, bar?.top ?? at.top, at.top, detail.bottom)
                const scroller = document.querySelector('[data-testid="checklist-scroller"]')
                return {
                    side: detail.width,
                    whole: Array.from(document.querySelectorAll('[data-checklist-item]')).filter((row) => row.getBoundingClientRect().bottom <= end + 0.1).length,
                    field: at.bottom <= detail.bottom && [at.top + 2, at.bottom - 2].every((y) => field.contains(document.elementFromPoint(at.left + 20, y))),
                    scrolls: !!scroller && scroller.scrollHeight > scroller.clientHeight,
                    bar: bar ? [bar.left - detail.left, bar.bottom <= at.top] : null
                }
            })
            table.push([`${width}x${height}`, chosen, side, whole, field ? 'whole' : 'cut', scrolls ? 'scrolls' : ''].join('\t'))
            if (process.env.T2077_BEFORE) continue
            expect.soft(field, `the field at ${width} by ${height}`).toBe(true)
            expect.soft(bar, `the bar of the chosen items at ${width} by ${height}`).toEqual(chosen ? [16, true] : null)
            if (chosen) continue
            expect.soft(whole, `items at ${width} by ${height}`).toBeGreaterThanOrEqual(before)
            if (width >= 900 && height === 800) expect.soft(scrolls, `no scrolling at ${width} by ${height}`).toBe(false)
        }
        if (process.env.T2077_LOW) fs.writeFileSync(process.env.T2077_LOW, table.join('\n') + '\n')
        if (process.env.T2077_BEFORE) return
        await page.getByRole('button', { name: 'Clear selection' }).click()
        await resizeMainWindow(app, 520, 500)
        const last = page.locator('[data-checklist-item="s9"]')
        await last.getByRole('checkbox').scrollIntoViewIfNeeded()
        await last.getByRole('checkbox').click({ timeout: 3_000 })
        await expect(last).toHaveAttribute('data-item-done', 'true')
        await expect(page.getByTestId('checklist-add-input')).toBeInViewport({ ratio: 1 })
    } finally {
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})

test('T2077 an item that does not go in says so in every narrow and low window of the app', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2077-full-'))
    const items = Array.from({ length: 100 }, (_, i) => ({ id: `full${i}`, text: `Lantern ${i + 1}`, createdAt: 1 }))
    const ctx = await launchAppWithWorkspaces([{ id: 'studio', name: 'Studio', path: home, sessions: [{ id: 'desk', name: 'Sketches' }] }], {
        settings: { showHomeWorkspace: false, portMonitorEnabled: false }, config: { checklists: [{ ...checklists[0], items }] }, env: { CLIMANAGER_HOME: home, CODEX_HOME: path.join(home, 'codex') }
    })
    try {
        const { app, page } = ctx
        await activateSession(page, 'Sketches')
        await page.getByTestId('checklist-chip').click()
        await page.getByTestId('checklist-add-input').fill('Bring the ropes')
        await page.getByTestId('checklist-add-input').press('Enter')
        const notice = page.getByTestId('checklist-owner-problem')
        await expect(notice).toContainText('The item was not added')
        const table: string[] = []
        for (const [width, height] of LOW) {
            await resizeMainWindow(app, width, height)
            await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, height])
            await page.waitForTimeout(150)
            if (process.env.T2077_SHOTS && height === 500 && width <= 600) await page.screenshot({ path: path.join(process.env.T2077_SHOTS, `notice-${width}x${height}-${process.env.T2077_LABEL ?? 'after'}.png`) })
            const [seen, all] = await notice.evaluate((el) => {
                const { left, top } = el.getBoundingClientRect()
                const lines = (el as HTMLElement).offsetHeight - parseFloat(getComputedStyle(el).paddingBottom)
                return [Array.from({ length: lines }, (_, y) => el.contains(document.elementFromPoint(left + 20, top + y + 0.5))).filter(Boolean).length, lines]
            })
            table.push([`${width}x${height}`, seen, all].join('\t'))
            if (process.env.T2077_BEFORE) continue
            expect.soft(seen, `the notice at ${width} by ${height}`).toBe(all)
            await expect.soft(page.getByTestId('checklist-add-input')).toBeInViewport({ ratio: 1 })
            await expect.soft(page.getByTestId('checklist-add-input')).toHaveValue('Bring the ropes')
        }
        if (process.env.T2077_LOW) fs.writeFileSync(`${process.env.T2077_LOW}.notice`, table.join('\n') + '\n')
    } finally {
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})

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
            for (const width of [1280, 1220, 1200, 1100, 900, 520]) {
                await resizeMainWindow(app, width, 800)
                await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
                await page.mouse.move(width / 2, 795)
                await page.waitForTimeout(250)
                await before?.()
                for (const theme of process.env.T2077_SHOTS && [1200, 900, 520].includes(width) ? ['light', 'dark'] : []) {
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
            expect(title.width, `the title at ${width}`).toBeGreaterThanOrEqual(width === 520 ? 84 : 120)
            const [aside, over] = [Math.max(remove.x - copy.x - copy.width, copy.x - remove.x - remove.width), Math.min(copy.y + copy.height, remove.y + remove.height) - Math.max(copy.y, remove.y)]
            expect.soft(aside, `Delete is ${over > 0 ? 'beside' : 'in another line than'} Copy for agent at ${width}`).toBeGreaterThanOrEqual(over > 0 ? 44 : 0)
            expect.soft(copy.y > title.y + title.height, `under the title at ${width}`).toBe(width === 1100 || width === 900)
            for (const id of ['copy-agent', 'hide-done', 'delete']) {
                const { x, y, width: w, height: h } = await box(`[data-testid="checklist-${id}"]`)
                expect.soft(x + w, `${id} at ${width}`).toBeLessThanOrEqual(detail.x + detail.width - 23.9)
                expect.soft(await by(`checklist-${id}`).evaluate((el, at) => el.contains(document.elementFromPoint(at[0], at[1])), [x + w / 2, y + h / 2]), `${id} can be pressed at ${width}`).toBe(true)
            }
            expect(detail.y + detail.height - add.y - add.height, `under the last field at ${width}`).toBeLessThanOrEqual(24)
            const { x, y } = await box('[data-testid="checklist-items"]')
            idle.set(width, [copy, hide, remove, [x, y]])
        })
        const same = async (width: number): Promise<void> => {
            const { x, y } = await box('[data-testid="checklist-items"]')
            const buttons = await Promise.all(['copy-agent', 'hide-done', 'delete'].map((id) => box(`[data-testid="checklist-${id}"]`)))
            expect([...buttons, [x, y]], `nothing moved at ${width}`).toEqual(idle.get(width))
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
