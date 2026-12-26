import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, openLoopTab, resizeMainWindow, type LaunchResult } from './helpers'
import { controlApi } from './fixtures/two-macs'

/**
 * T1599 — An agent changes an Autocron job over the Control API while a person edits it, in the Loop tab and on the bot's
 * screen: Save says so and changes nothing, Cancel shows the agent's job, and Save pressed again puts the person's over it.
 * No agent is started: the jobs are paused. T1599_SHOTS · T1599_LABEL save captures, without stopping at what an older build lacks.
 */

const SHOTS = process.env.T1599_SHOTS ?? ''
const LABEL = process.env.T1599_LABEL ?? 'after'

async function shot(ctx: LaunchResult, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const width of [1280, 760]) {
        await resizeMainWindow(ctx.app, width, 860)
        await ctx.page.getByTestId('autocron-save').scrollIntoViewIfNeeded().catch(() => {})
        await ctx.page.waitForTimeout(300)
        await ctx.page.screenshot({ path: path.join(SHOTS, `${name}-${width}-${LABEL}.png`) })
    }
    await resizeMainWindow(ctx.app, 1280, 860)
}

test('T1599 a job an agent changed while it was edited is not put over without a word', async () => {
    test.setTimeout(120_000)
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1599-home-')))
    const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1599-work-')))
    fs.mkdirSync(path.join(home, 'bots', 'event'), { recursive: true })
    fs.writeFileSync(path.join(home, 'bots', 'event', 'SOUL.md'), 'You are event.\n')
    fs.writeFileSync(path.join(home, 'bots', 'event', 'MEMORY.md'), '')
    const ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T1599WS', path: work, sessions: [{ id: 's-1', name: 'Person' }] }], {
        settings: { controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: home }
    })
    try {
        const { page } = ctx
        await resizeMainWindow(ctx.app, 1280, 860)
        const api = await controlApi(home)
        const make = async (job: object): Promise<string> => {
            const made = await api('POST', '/v1/crons', { schedule: '0 8 * * *', enabled: false, ...job })
            expect(made.status, JSON.stringify(made.json)).toBe(201)
            return made.json.cron.id as string
        }
        const digest = await make({ name: 'Morning digest', agent: 'claude', cwd: work, prompt: 'Sum up the night.' })
        const checkIn = await make({ name: 'Event check-in', mode: 'bot', bot: 'event', prompt: 'Look at the reports.' })
        const job = async (id: string): Promise<any> => (await api('GET', `/v1/crons/${id}`)).json.cron
        const agentChanges = async (id: string, change: object): Promise<void> => expect((await api('POST', `/v1/crons/${id}`, change)).status).toBe(200)
        const prompt = (view: Page) => view.getByTestId('autocron-prompt')

        await openLoopTab(page)
        await page.getByRole('button', { name: 'Autocron', exact: true }).first().click()
        const openForm = async (): Promise<void> => {
            await page.getByTestId('autocron-item').filter({ hasText: 'Morning digest' }).click()
            await page.getByTestId('autocron-detail').getByRole('button', { name: 'Edit' }).click()
        }
        await openForm()
        await prompt(page).fill('Sum up the night in five lines.')
        await agentChanges(digest, { schedule: '30 6 * * *' })
        await page.getByTestId('autocron-save').click()
        await page.waitForTimeout(600)
        await shot(ctx, '1-loop-tab')
        await expect(page.getByTestId('autocron-error')).toHaveText('Meanwhile, its schedule was changed. Save again to put yours over it, or Cancel to look at it.')
        await expect(prompt(page)).toHaveValue('Sum up the night in five lines.')
        expect(await job(digest)).toMatchObject({ schedule: '30 6 * * *', prompt: 'Sum up the night.' })

        await page.getByTestId('autocron-form').getByRole('button', { name: 'Cancel' }).click()
        await expect(page.getByTestId('autocron-detail')).toContainText('30 6 * * *')

        await openForm()
        await prompt(page).fill('Sum up the night in five lines.')
        await agentChanges(digest, { schedule: '0 7 * * *' })
        await page.getByTestId('autocron-save').click()
        await expect(page.getByTestId('autocron-error')).toBeVisible()
        await page.waitForTimeout(600)
        await page.getByTestId('autocron-save').click()
        await expect(page.getByTestId('autocron-form')).toHaveCount(0)
        expect(await job(digest)).toMatchObject({ schedule: '30 6 * * *', prompt: 'Sum up the night in five lines.', enabled: false })

        // the bot's screen edits the job as it was when Edit was pressed
        await page.locator('[data-sidebar-bots] [data-sidebar-bot="event"] [data-sidebar-bot-row]').click({ button: 'right' })
        await page.locator('[data-sidebar-bot-menu="event"] [data-sidebar-bot-settings]').click()
        const row = page.locator(`[data-bot-detail="event"] [data-bot-cron="${checkIn}"]`)
        await row.locator('[data-bot-cron-summary]').click()
        await row.locator('[data-bot-cron-edit]').click()
        const form = page.getByTestId('autocron-form').filter({ visible: true })
        await prompt(page).filter({ visible: true }).fill('Look at the reports and the inbox.')
        await agentChanges(checkIn, { name: 'Event morning round' })
        await form.getByTestId('autocron-save').click()
        await expect(form.getByTestId('autocron-error')).toHaveText(/^Meanwhile, its name was changed\./)
        await shot(ctx, '2-bot-screen')
        expect(await job(checkIn)).toMatchObject({ name: 'Event morning round', prompt: 'Look at the reports.' })
    } finally {
        await closeApp(ctx)
        for (const made of [home, work]) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
})
