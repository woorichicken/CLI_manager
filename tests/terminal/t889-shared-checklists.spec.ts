import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { withTwoMacs } from './fixtures/two-macs'
import { checklistRow, pickChecklist } from './fixtures/checklists-view'
import { resizeMainWindow } from './helpers'

/**
 * T889 — decision 0034 slice 4 in two real apps: the Mini's checklist in the MacBook's Checklists tab, marked with its Mac;
 * checked, added to, renamed and answered from there, on the Mini. The MacBook's own list stays its own, and while the
 * Mini does not answer its list can be read, not changed. T889_SHOTS · T889_LABEL save captures; T889_BEFORE=1 only those.
 */

async function shot(page: Page, name: string): Promise<void> {
    if (!process.env.T889_SHOTS) return
    fs.mkdirSync(process.env.T889_SHOTS, { recursive: true })
    await page.mouse.move(400, 780)
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(process.env.T889_SHOTS, `${name}-${process.env.T889_LABEL ?? 'run'}.png`) })
}

test('T889 the Mini\'s checklist, worked on from the MacBook', async () => {
    test.setTimeout(240_000)
    await withTwoMacs(undefined, async ({ mac, miniCall, macCall, miniSession, root }) => {
        const { page } = mac
        const made = await miniCall('POST', '/v1/checklists', { title: 'Release 1.61', due: '2026-12-31', project: 'ws-mini', items: ['build', 'tag', 'announce'] })
        expect(made.status, JSON.stringify(made.json)).toBe(201)
        const { id, items } = made.json.checklist as { id: string; items: Array<{ id: string }> }
        const own = (await macCall('POST', '/v1/checklists', { title: 'Own list', items: ['mine'] })).json.checklist
        await miniCall('POST', `/v1/checklists/${id}/items/2`, { assignee: `session:${miniSession}` })
        await miniCall('POST', `/v1/checklists/${id}/items/3`, { status: 'needs_you', ask: { text: `Where to announce? ${'Say every place, one a line. '.repeat(14)}END`, replies: ['Threads', 'Nowhere'] } })
        const there = async (): Promise<any> => (await miniCall('GET', `/v1/checklists/${id}`)).json.checklist

        const chip = page.getByTestId('checklist-chip')
        const panel = page.getByTestId('checklist-panel')
        if (process.env.T889_BEFORE === '1') {
            await page.waitForTimeout(5000)
            await chip.click()
            return shot(page, '1-panel')
        }
        // a question on the Mini is not to be missed here
        await expect(page.getByTestId('checklist-chip-needs-you')).toBeVisible({ timeout: 40_000 })
        await chip.click()
        await expect(panel.getByTestId('checklist-title')).toHaveText('Own list')
        // the one with a deadline first, whichever Mac it is on
        await expect(panel.getByTestId('checklist-row')).toContainText(['Release 1.61', 'Own list'])
        await expect(checklistRow(page, 'Release 1.61').getByTestId('checklist-row-needs-you')).toHaveText('1')
        await expect(checklistRow(page, 'Release 1.61').locator('[data-owner-mac]')).toHaveText('Mini')
        await pickChecklist(page, 'Release 1.61')
        await expect(panel.getByTestId('checklist-title')).toHaveText('Release 1.61')
        await expect(panel.getByTestId('checklist-detail').locator('[data-owner-mac]')).toHaveText('Mini')
        await expect(panel.getByTestId('checklist-project-name')).toHaveText('Mini work')
        const row = (n: number) => panel.locator(`[data-checklist-item="${items[n].id}"]`)
        await expect(row(1).getByTestId('checklist-item-assignee')).toHaveText('Mini lead')
        // the copy's question is cut; the whole one is read from the Mini
        await expect(row(2).getByTestId('checklist-item-ask-text')).toContainText('END', { timeout: 20_000 })
        await shot(page, '1-panel')

        // changed there while it is renamed here: the other's words stay, and it is said
        await row(1).getByTestId('checklist-item-text').dblclick()
        await row(1).getByTestId('checklist-item-input').fill('tag it here')
        await miniCall('POST', `/v1/checklists/${id}/items/2`, { text: 'tag and notarize' })
        await page.waitForTimeout(3000)
        await row(1).getByTestId('checklist-item-input').press('Enter')
        await expect(panel.getByTestId('checklist-owner-problem')).toContainText('changed on Mini meanwhile', { timeout: 20_000 })
        expect((await there()).items[1].text).toBe('tag and notarize')

        await row(0).getByTestId('checklist-item-check').click()
        await expect.poll(async () => (await there()).items[0].done).toBe(true)
        await expect(row(0)).toHaveAttribute('data-item-done', 'true', { timeout: 15_000 })
        await panel.getByTestId('checklist-add-input').fill('thank everyone')
        await panel.getByTestId('checklist-add-input').press('Enter')
        await expect(panel.locator('[data-checklist-item]')).toHaveCount(4, { timeout: 15_000 })
        await row(2).getByTestId('checklist-item-reply').filter({ hasText: 'Threads' }).click()
        await expect.poll(async () => (await there()).items[2]).toMatchObject({ status: 'working', answer: { text: 'Threads' } })
        await expect(panel.locator('[data-checklist-item]').nth(3)).toContainText('thank everyone')
        await page.waitForTimeout(2500)
        await panel.getByTestId('checklist-title').dblclick()
        await panel.getByTestId('checklist-title-input').fill('Release 1.62')
        await panel.getByTestId('checklist-title-input').press('Enter')
        await expect(panel.getByTestId('checklist-title')).toHaveText('Release 1.62', { timeout: 15_000 })
        expect(await there()).toMatchObject({ title: 'Release 1.62', total: 4, done: 1 })
        expect((await macCall('GET', '/v1/checklists?status=all')).json.map?.((list: { id: string }) => list.id) ?? []).not.toContain(id)

        // an agent here that names it reaches it there
        expect((await macCall('POST', '/v1/checklists/Release%201.62/items/2', { done: true })).status).toBe(200)
        expect((await there()).items[1].done).toBe(true)
        await expect(row(1)).toHaveAttribute('data-item-done', 'true', { timeout: 15_000 })

        await panel.getByTestId('checklist-mac-filter').selectOption('this')
        await expect(panel.getByTestId('checklist-title')).toHaveText('Own list')
        await expect(panel.getByTestId('checklist-row')).toHaveCount(1)
        await panel.getByTestId('checklist-mac-filter').selectOption({ label: 'Mini' })
        await expect(panel.getByTestId('checklist-title')).toHaveText('Release 1.62')

        fs.writeFileSync(path.join(root, 'fail-hosts'), 'mini-host\nmini-address\n')
        await expect(panel.getByTestId('checklist-owner-problem')).toContainText('Can\'t reach Mini', { timeout: 60_000 })
        await expect(row(2).getByTestId('checklist-item-check')).toBeDisabled()
        await expect(panel.getByTestId('checklist-add-input')).toHaveCount(0)
        await shot(page, '2-off')
        await resizeMainWindow(mac.app, 900, 700)
        await shot(page, '3-off-narrow')
        expect((await macCall('GET', `/v1/checklists/${own.id}`)).json.checklist.items).toHaveLength(1)
    })
})

test('T889 one edit of the deadline saved twice; two Macs with a checklist of one id', async () => {
    test.setTimeout(240_000)
    const twin = (title: string): unknown => ({ id: 'twin-list', title, items: [{ id: `${title}-1`.replace(/\W/g, '-'), text: 'one', createdAt: 1 }], createdAt: 1, updatedAt: 1, client: 'app' })
    await withTwoMacs(undefined, async ({ mac, miniCall, macCall }) => {
        const { page } = mac
        const chip = page.getByTestId('checklist-chip')
        const panel = page.getByTestId('checklist-panel')
        await expect(chip).toBeVisible({ timeout: 40_000 })
        await chip.click()
        await expect(panel.getByTestId('checklist-row')).toHaveCount(2, { timeout: 40_000 })
        await expect(panel.getByTestId('checklist-title')).toHaveText('Twin here')

        // asked to delete the one here, then the other is in view: the question was not about that one
        await panel.getByTestId('checklist-delete').click()
        await expect(panel.getByTestId('checklist-delete')).toHaveAttribute('data-state', 'confirm')
        await pickChecklist(page, 'Twin there')
        await expect(panel.getByTestId('checklist-title')).toHaveText('Twin there')
        await expect(panel.getByTestId('checklist-delete')).toHaveAttribute('data-state', 'idle', { timeout: 1_000 })

        const due = async (): Promise<string | undefined> => (await miniCall('GET', '/v1/checklists/twin-list')).json.checklist.due
        await expect(panel.getByTestId('checklist-set-due')).toBeEnabled({ timeout: 30_000 })
        await panel.getByTestId('checklist-set-due').click()
        const field = panel.getByTestId('checklist-due-input')
        await field.fill('2026-12-30')
        await expect.poll(due, { timeout: 20_000 }).toBe('2026-12-30')
        await field.fill('2026-12-31')
        await page.waitForTimeout(700)
        await field.press('Enter')
        await expect.poll(due, { timeout: 20_000 }).toBe('2026-12-31')
        await expect(panel.getByTestId('checklist-owner-problem')).toHaveCount(0)
        expect((await macCall('GET', '/v1/checklists/twin-list')).json.checklist.due ?? null, 'the one here keeps its own').toBeNull()
    }, { mini: { checklists: [twin('Twin there')] }, mac: { checklists: [twin('Twin here')] } })
})
