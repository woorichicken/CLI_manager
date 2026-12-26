import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { withTwoMacs, type Api } from './fixtures/two-macs'
import { resizeMainWindow } from './helpers'
import { cronRev } from '../../src/main/sharedWorkRows'

/**
 * T1153 — the Mini's script job on the screen of the Mini's bot, looked at from the MacBook: listed with what it runs,
 * switched, edited (still a script job) and put under the bot from there. T1153_OLD_APP_ROOT=<a build without the field>
 * runs the second test: such a Mini is not told «saved», keeps every job, and its own jobs still switch from here.
 * T1153_SHOTS · T1153_LABEL save a capture.
 */

const OLD = process.env.T1153_OLD_APP_ROOT

function botHome(miniHome: string): string {
    const home = path.join(miniHome, '.climanager', 'bots', 'event')
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(path.join(home, 'SOUL.md'), 'You are event.\n')
    fs.writeFileSync(path.join(home, 'MEMORY.md'), '')
    return home
}

const addJob = async (call: Api, cwd: string, more: Record<string, unknown> = {}): Promise<string> => {
    const made = await call('POST', '/v1/crons', { name: 'event inbox', schedule: '0 5 1 1 *', agent: 'sh /opt/inbox.sh --bot event', cwd, prompt: 'check', ...more })
    expect(made.status, JSON.stringify(made.json)).toBe(201)
    return made.json.cron.id
}

test('T1153 another Mac\'s script job on its bot\'s screen', async () => {
    test.setTimeout(240_000)
    await withTwoMacs(undefined, async ({ mac, miniCall, macCall, miniHome }) => {
        const { page } = mac
        botHome(miniHome)
        const id = await addJob(miniCall, miniHome, { ownerBot: 'event' })
        const there = async (): Promise<any> => (await miniCall('GET', `/v1/crons/${id}`)).json.cron

        const remote = page.locator('[data-sidebar-remote-bot="h-mini/event"]')
        await expect(remote).toBeVisible({ timeout: 40_000 })
        await remote.locator('[data-sidebar-bot-row]').click({ button: 'right' })
        await page.locator('[data-sidebar-remote-bot-menu="h-mini/event"] [data-sidebar-bot-settings]').click()
        const row = page.locator(`[data-bot-detail="h-mini/event"] [data-bot-cron="${id}"]`)
        await expect(row.locator('[data-bot-cron-kind]')).toHaveText('script', { timeout: 30_000 })
        await row.locator('[data-bot-cron-summary]').click()
        await expect(row.locator('[data-bot-cron-runs]')).toHaveText('Runs sh inbox.sh --bot event')
        if (process.env.T1153_SHOTS) {
            fs.mkdirSync(process.env.T1153_SHOTS, { recursive: true })
            await resizeMainWindow(mac.app, 1280, 860)
            await row.scrollIntoViewIfNeeded()
            await page.waitForTimeout(300)
            await page.screenshot({ path: path.join(process.env.T1153_SHOTS, `4-remote-1280-${process.env.T1153_LABEL ?? 'after'}.png`) })
        }

        await row.locator('[data-bot-cron-toggle]').click()
        await expect.poll(async () => (await there()).enabled).toBe(false)
        await expect(row).toHaveAttribute('data-enabled', 'false', { timeout: 20_000 })
        await expect(row.locator('[data-bot-cron-edit]')).toBeEnabled({ timeout: 20_000 })
        await row.locator('[data-bot-cron-edit]').click()
        const form = page.getByTestId('autocron-form')
        await expect(form).toContainText('Edit job on Mini')
        await expect(form.getByTestId('autocron-owner-bot')).toHaveValue('event')
        await expect(form.getByTestId('autocron-owner-bot').locator('option')).toHaveText(['None', 'event'], { timeout: 20_000 })
        await form.getByTestId('autocron-name').fill('event inbox, from the MacBook')
        await form.getByTestId('autocron-save').click()
        await expect(row.locator('[data-bot-cron-name]')).toHaveText('event inbox, from the MacBook', { timeout: 30_000 })
        expect(await there()).toMatchObject({ mode: 'new', agent: 'sh /opt/inbox.sh --bot event', ownerBot: 'event', enabled: false })

        await row.locator('[data-bot-cron-edit]').click()
        await form.getByTestId('autocron-owner-bot').selectOption('')
        await form.getByTestId('autocron-save').click()
        await expect.poll(async () => 'ownerBot' in (await there()), { timeout: 20_000 }).toBe(false)
        await expect(form).toHaveCount(0)
        await expect(page.locator('[data-bot-detail="h-mini/event"] [data-bot-cron-empty]')).toBeVisible({ timeout: 30_000 })
        await expect(row).toHaveCount(0)
        expect((await macCall('GET', '/v1/crons')).json.crons, 'none of it is a job here').toEqual([])
    })
})

test('T1153 a Mac whose app does not keep the field', async () => {
    test.skip(!OLD, 'T1153_OLD_APP_ROOT names a build without the field')
    test.setTimeout(240_000)
    await withTwoMacs(OLD, async ({ mac, miniCall, macCall, miniHome }) => {
        const { page } = mac
        botHome(miniHome)
        const id = await addJob(miniCall, miniHome)
        const health = (await miniCall('GET', '/v1/health')).json
        expect(health.features).not.toContain('cron-owner-bot')
        const answers = await page.evaluate(async (cronId) => {
            const work = await window.api.getSharedWork('cron')
            const mini = work.macs.find((entry) => entry.name === 'Mini')!
            const read = await window.api.getOwnerCron(mini.id, cronId)
            if (!read.ok) return { read }
            const put = await window.api.saveOwnerCron(mini.id, cronId, { name: 'changed', ownerBot: 'event' }, read.value.rev)
            const paused = await window.api.actOnOwnerCron(mini.id, cronId, 'pause', read.value.rev)
            return { put, paused }
        }, id)
        expect(answers.put).toMatchObject({ ok: false, message: expect.stringContaining('older CLI Manager') })
        expect(answers.paused).toMatchObject({ ok: true })
        expect((await miniCall('GET', '/v1/crons')).json.crons).toMatchObject([{ id, name: 'event inbox', enabled: false }])

        // the other way round: that app looks at a job here that has the field, and can press on it
        const own = await addJob(macCall, miniHome, { name: 'mine', ownerBot: 'event' })
        const kept = (await macCall('GET', `/v1/crons/${own}`)).json.cron
        expect(kept).toMatchObject({ ownerBot: 'event', ownerBotMissing: true, enabled: true })
        const { ownerBot: _field, ...asReadThere } = kept
        expect((await macCall('POST', `/v1/crons/${own}/pause?rev=${cronRev(asReadThere)}`)).status).toBe(200)
        expect((await macCall('POST', `/v1/crons/${own}`, { name: 'mine, edited there' })).json.cron).toMatchObject({ ownerBot: 'event' })
    })
})
