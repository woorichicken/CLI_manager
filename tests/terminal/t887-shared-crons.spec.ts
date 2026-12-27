import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { agent, withTwoMacs } from './fixtures/two-macs'
import { openLoopTab, resizeMainWindow } from './helpers'

/**
 * T887 — decision 0034 slice 3 in two real apps: the Mini's Autocron jobs in the MacBook's list, marked with their Mac;
 * paused, changed, run and deleted from there, each time on the Mini; a new one made for the Mini; its run's session
 * opened here. The MacBook never has a job of the Mini's in its own store, and never runs one. While the Mini does not
 * answer its jobs stay, read only. T887_SHOTS · T887_LABEL save captures (1200×800, 900×700); T887_BEFORE=1 only those.
 */

async function shot(page: Page, name: string, target: Page | Locator = page): Promise<void> {
    if (!process.env.T887_SHOTS) return
    fs.mkdirSync(process.env.T887_SHOTS, { recursive: true })
    await page.mouse.move(700, 780)
    await page.waitForTimeout(400)
    await target.screenshot({ path: path.join(process.env.T887_SHOTS, `${name}-${process.env.T887_LABEL ?? 'run'}.png`) })
}

test('T887 the Mini\'s jobs, looked at and changed on the MacBook', async () => {
    test.setTimeout(240_000)
    await withTwoMacs(undefined, async ({ mac, miniCall, macCall, root, miniHome }) => {
        const { page } = mac
        const command = agent(miniHome, '88788788-0000-4000-8000-000000000001')
        const made = await miniCall('POST', '/v1/crons', { name: 'Morning list', schedule: '0 8 1 1 *', agent: command, cwd: miniHome, prompt: `write the list. ${'And look at every line of it twice. '.repeat(12)}THE END` })
        expect(made.status, JSON.stringify(made.json)).toBe(201)
        const id = made.json.cron.id as string
        expect((await macCall('POST', '/v1/crons', { name: 'Own job', schedule: '0 9 1 1 *', agent: 'claude', cwd: root, prompt: 'own' })).status).toBe(201)
        const there = async (): Promise<any> => (await miniCall('GET', `/v1/crons/${id}`)).json.cron
        const runsThere = async (job: string): Promise<any[]> => (await miniCall('GET', `/v1/crons/${job}/runs`)).json.runs

        await openLoopTab(page)
        await page.getByRole('button', { name: 'Autocron', exact: true }).first().click()
        if (process.env.T887_BEFORE === '1') {
            await page.waitForTimeout(5000)
            return shot(page, '1-list')
        }
        const row = page.locator('[data-testid="autocron-owner-item"]').filter({ hasText: 'Morning list' })
        await expect(row).toBeVisible({ timeout: 40_000 })
        await expect(row.locator('[data-owner-mac]')).toHaveText('Mini')
        await expect(page.getByTestId('autocron-item')).toHaveCount(1)
        await row.click()
        const detail = page.getByTestId('autocron-owner-detail')
        // the copy's text is cut; the whole one comes from the Mini
        await expect(detail).toContainText('THE END', { timeout: 20_000 })
        await shot(page, '1-list')
        await page.getByTestId('autocron-mac-filter').selectOption('this')
        await expect(row).toHaveCount(0)
        await page.getByTestId('autocron-mac-filter').selectOption('')

        // pause, resume and edit — on the Mini
        await detail.getByTestId('autocron-owner-toggle').click()
        await expect.poll(async () => (await there()).enabled).toBe(false)
        await expect(row).toContainText('paused', { timeout: 15_000 })
        await expect(detail.getByTestId('autocron-owner-toggle')).toHaveText(/Resume/)
        await detail.getByTestId('autocron-owner-toggle').click()
        await expect.poll(async () => (await there()).enabled).toBe(true)
        await expect(detail.getByTestId('autocron-owner-toggle')).toHaveText(/Pause/, { timeout: 15_000 })
        await detail.getByTestId('autocron-owner-edit').click()
        const form = page.getByTestId('autocron-form')
        await expect(form).toContainText('Edit job on Mini')
        await expect(form.getByTestId('autocron-prompt')).toHaveValue(/THE END$/)
        await form.getByTestId('autocron-name').fill('Morning list, short')
        // someone changes it on the Mini while it is edited here: said, and only a second Save puts this over it
        await miniCall('POST', `/v1/crons/${id}`, { schedule: '5 8 1 1 *' })
        await form.getByTestId('autocron-save').click()
        await expect(form.getByTestId('autocron-error')).toContainText('its schedule was changed meanwhile', { timeout: 20_000 })
        expect(await there()).toMatchObject({ name: 'Morning list', schedule: '5 8 1 1 *' })
        await form.getByTestId('autocron-save').click()
        await expect.poll(async () => (await there()).name).toBe('Morning list, short')
        expect((await there()).prompt).toMatch(/THE END$/)

        // run it there, and open what it started here
        await expect(detail.getByTestId('autocron-owner-run')).toBeEnabled({ timeout: 15_000 })
        await detail.getByTestId('autocron-owner-run').click()
        await expect.poll(async () => (await runsThere(id)).length, { timeout: 60_000 }).toBe(1)
        const [run] = await runsThere(id)
        expect(run.status, JSON.stringify(run)).toBe('started')
        await expect(detail.getByTestId('autocron-owner-open')).toBeVisible({ timeout: 40_000 })
        await shot(page, '2-ran')
        await detail.getByTestId('autocron-owner-open').click()
        await expect.poll(async () => (await macCall('GET', '/v1/sessions?scope=all')).json.map((s: { id: string }) => s.id), { timeout: 40_000 }).toContain(run.sessionId)
        await expect(page.locator(`[data-session-tab="${run.sessionId}"], [data-tab-session="${run.sessionId}"]`).first()).toBeVisible({ timeout: 20_000 })

        // a new one for the Mini, with the Mini's folders to pick from
        await openLoopTab(page)
        await page.getByTestId('autocron-new').first().click()
        await form.getByTestId('autocron-mac').selectOption({ label: 'Mini' })
        await expect(form.locator('[data-testid="autocron-folders"] option[value*="two-macs-mini"]')).toHaveCount(1, { timeout: 20_000 })
        await form.getByTestId('autocron-name').fill('Made from the MacBook')
        await form.getByTestId('autocron-agent').fill(command)
        await form.getByTestId('autocron-folders').selectOption({ label: 'Mini work' })
        await expect(form.getByTestId('autocron-cwd')).toHaveValue(/two-macs-mini/)
        await form.getByTestId('autocron-cwd').fill(miniHome)
        await form.getByTestId('autocron-prompt').fill('hello')
        await shot(page, '3-new-on-mini')
        await form.getByTestId('autocron-save-run').click()
        await expect(detail).toContainText('Made from the MacBook', { timeout: 20_000 })
        const madeId = (await miniCall('GET', '/v1/crons')).json.crons.find((cron: { name: string }) => cron.name === 'Made from the MacBook').id as string
        await expect.poll(async () => (await runsThere(madeId)).length, { timeout: 60_000 }).toBe(1)
        const names = async (call: typeof miniCall): Promise<string[]> => (await call('GET', '/v1/crons')).json.crons.map((cron: { name: string }) => cron.name).sort()
        expect(await names(miniCall)).toEqual(['Made from the MacBook', 'Morning list, short'])
        // nothing of the Mini's is a job here
        expect(await names(macCall)).toEqual(['Own job'])
        expect((await macCall('GET', '/v1/crons')).json.runs).toEqual([])
        const kept = JSON.parse(fs.readFileSync(path.join(mac.userDataDir, 'config.json'), 'utf8')) as Record<string, unknown>
        expect(JSON.stringify([kept.autocrons, kept.autocronRuns])).not.toContain('Made from the MacBook')

        page.once('dialog', (dialog) => void dialog.accept())
        await detail.getByTestId('autocron-owner-delete').click()
        await expect.poll(() => names(miniCall)).toEqual(['Morning list, short'])
        await expect(page.locator('[data-testid="autocron-owner-item"]')).toHaveCount(1, { timeout: 15_000 })

        // the Mini stops answering: its job stays, and cannot be changed from here
        await row.click()
        fs.writeFileSync(path.join(root, 'fail-hosts'), 'mini-host\nmini-address\n')
        await mac.app.evaluate(() => undefined)
        await expect(detail.getByTestId('autocron-owner-readonly')).toContainText('Can\'t reach Mini', { timeout: 60_000 })
        await expect(detail.getByTestId('autocron-owner-run')).toBeDisabled()
        await expect(row).toContainText('can\'t be reached')
        await shot(page, '4-off')
        await resizeMainWindow(mac.app, 900, 700)
        await shot(page, '5-off-narrow')
    })
})

test('T887 the owner marks and a refused edit name the same registered Mac', async () => {
    await withTwoMacs(undefined, async ({ mac: { page }, miniCall }) => {
        const renamed = await page.evaluate(() => window.api.updateRemoteHost('h-mini', { name: 'Studio' }))
        expect(renamed.ok).toBe(true)
        const made = await miniCall('POST', '/v1/crons', { name: 'Daily briefing', schedule: '0 8 1 1 *', agent: 'claude', cwd: '/tmp', prompt: 'Summarize the open tasks.' })
        expect(made.status).toBe(201)
        await openLoopTab(page)
        await page.getByRole('button', { name: 'Autocron', exact: true }).first().click()
        const row = page.getByTestId('autocron-owner-item').filter({ hasText: 'Daily briefing' })
        await row.click({ timeout: 40_000 })
        const detail = page.getByTestId('autocron-owner-detail')
        await expect(detail.getByTestId('autocron-owner-edit')).toBeEnabled({ timeout: 20_000 })

        const confirm = page.waitForEvent('dialog')
        const remove = detail.getByTestId('autocron-owner-delete').click()
        const dialog = await confirm
        const changed = await miniCall('POST', `/v1/crons/${made.json.cron.id}`, { schedule: '5 8 1 1 *' })
        if (changed.status === 200) await dialog.accept()
        else await dialog.dismiss()
        await remove
        expect(changed.status).toBe(200)
        await expect(detail.getByTestId('autocron-owner-message')).toContainText('changed on Studio meanwhile', { timeout: 20_000 })
        await shot(page, 'desktop-autocron', page.getByTestId('autocron-panel'))
        await expect(row.locator('[data-owner-mac]')).toHaveText('Studio')
        await expect(detail.locator('[data-owner-mac]')).toHaveText('Studio')
        await expect(detail.locator('dt:has-text("Runs on") + dd')).toHaveText('Studio')
        expect(dialog.message()).toContain('on Studio?')
    })
})
