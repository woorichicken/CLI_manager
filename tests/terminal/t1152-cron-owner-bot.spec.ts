import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, openLoopTab, resizeMainWindow, type LaunchResult } from './helpers'
import { controlApi } from './fixtures/two-macs'

/**
 * T1152 — a job that runs a script belongs to a bot: put under it in the Autocron form, listed on the bot's screen with
 * what it runs, and paused, resumed, run and edited there without the bot being woken or the job turned into a bot job.
 * The bot's folder goes → the job stays on and says so. No agent is started: the script is a line of sh.
 * T1152_SHOTS · T1152_LABEL save captures (1280 and 900 wide); T1152_BEFORE=1 only those, for a build without the field.
 */

const SHOTS = process.env.T1152_SHOTS ?? ''
const LABEL = process.env.T1152_LABEL ?? 'after'
const BEFORE = process.env.T1152_BEFORE === '1'

async function shot(ctx: LaunchResult, name: string, ready: (page: Page) => Promise<void>): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const width of [1280, 900]) {
        await resizeMainWindow(ctx.app, width, 860)
        await ready(ctx.page)
        await ctx.page.waitForTimeout(300)
        await ctx.page.screenshot({ path: path.join(SHOTS, `${name}-${width}-${LABEL}.png`) })
    }
    await resizeMainWindow(ctx.app, 1280, 860)
}

test('T1152 a script job on the screen of the bot it belongs to', async () => {
    test.setTimeout(150_000)
    const temps: string[] = []
    const temp = (name: string): string => {
        temps.push(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `climanager-t1152-${name}-`))))
        return temps.at(-1)!
    }
    const [home, work, scripts] = [temp('home'), temp('work'), temp('scripts')]
    const ran = path.join(scripts, 'ran.txt')
    const script = path.join(scripts, 'inbox-dispatch.sh')
    fs.writeFileSync(script, `echo "$1 $2" >> '${ran}'\nexec cat\n`)
    const bots = path.join(home, 'bots')
    for (const name of ['contest', 'event']) {
        fs.mkdirSync(path.join(bots, name), { recursive: true })
        fs.writeFileSync(path.join(bots, name, 'SOUL.md'), `You are ${name}.\n`)
        fs.writeFileSync(path.join(bots, name, 'MEMORY.md'), '')
    }
    const ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T1152WS', path: work, sessions: [{ id: 's-1', name: 'Person' }] }], {
        settings: { controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: home }
    })
    try {
        const { page } = ctx
        await resizeMainWindow(ctx.app, 1280, 860)
        const api = await controlApi(home)
        const command = `sh ${script} --bot event`
        const made = await api('POST', '/v1/crons', { name: 'event inbox', schedule: '*/10 * * * *', agent: command, cwd: work, prompt: 'check', enabled: false })
        expect(made.status, JSON.stringify(made.json)).toBe(201)
        const id = made.json.cron.id as string
        expect((await api('POST', '/v1/crons', { name: 'event check-in', schedule: '0 9 * * 1-5', mode: 'bot', bot: 'event', prompt: 'Look at the reports.', enabled: false })).status).toBe(201)
        const job = async (): Promise<any> => (await api('GET', `/v1/crons/${id}`)).json.cron

        // the Autocron form: Belongs to → event
        const openAutocron = async (): Promise<void> => {
            await openLoopTab(page)
            await page.getByRole('button', { name: 'Autocron', exact: true }).first().click()
            await page.getByTestId('autocron-item').filter({ hasText: 'event inbox' }).click()
        }
        const openBot = async (name: string): Promise<void> => {
            await page.locator(`[data-sidebar-bots] [data-sidebar-bot="${name}"] [data-sidebar-bot-row]`).click({ button: 'right' })
            await page.locator(`[data-sidebar-bot-menu="${name}"] [data-sidebar-bot-settings]`).click()
            await expect(page.locator(`[data-bot-detail="${name}"]`)).toBeVisible()
        }
        await openAutocron()
        await page.getByTestId('autocron-detail').getByRole('button', { name: 'Edit' }).click()
        const form = page.getByTestId('autocron-form')
        await expect(form).toBeVisible()
        if (BEFORE) {
            await shot(ctx, '1-form', async (p) => p.getByTestId('autocron-prompt').scrollIntoViewIfNeeded())
            await openBot('event')
            await shot(ctx, '2-bot', async (p) => p.locator('[data-bot-section="crons"]').scrollIntoViewIfNeeded())
            return
        }
        const belongs = form.getByTestId('autocron-owner-bot')
        await expect(belongs.locator('option')).toHaveText(['None', 'contest', 'event'])
        await expect(belongs).toHaveValue('')
        await belongs.selectOption('event')
        await shot(ctx, '1-form', async () => belongs.scrollIntoViewIfNeeded())
        await form.getByTestId('autocron-save').click()
        await expect(page.getByTestId('autocron-owner-bot-line')).toHaveText('event')
        expect(await job()).toMatchObject({ mode: 'new', agent: command, ownerBot: 'event', enabled: false })

        // the bot's screen lists both, and tells them apart
        await openBot('event')
        const row = page.locator(`[data-bot-detail="event"] [data-bot-cron="${id}"]`)
        await expect(row.locator('[data-bot-cron-kind]')).toHaveText('script')
        await row.locator('[data-bot-cron-summary]').click()
        await expect(row.locator('[data-bot-cron-runs]')).toHaveText('Runs sh inbox-dispatch.sh --bot event')
        await expect(page.locator('[data-bot-detail="event"] [data-bot-cron]')).toHaveCount(2)
        await expect(page.locator('[data-bot-detail="event"] [data-bot-cron-kind]')).toHaveCount(1)
        await expect(page.locator('[data-bots-page-row="event"]')).toContainText('2 jobs')
        await expect(page.locator('[data-bots-page-row="contest"]')).not.toContainText('job')
        await shot(ctx, '2-bot', async (p) => p.locator('[data-bot-section="crons"]').scrollIntoViewIfNeeded())

        // Resume, Pause, Run now: the script runs in a session of its own and the bot sleeps on
        await row.locator('[data-bot-cron-toggle]').click()
        await expect(row).toHaveAttribute('data-enabled', 'true')
        expect((await job()).enabled).toBe(true)
        await row.locator('[data-bot-cron-toggle]').click()
        await expect(row).toHaveAttribute('data-enabled', 'false')
        await row.locator('[data-bot-cron-run]').click()
        await expect.poll(() => (fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8') : ''), { timeout: 30_000 }).toBe('--bot event\n')
        const event = (await api('GET', '/v1/bots')).json.bots.find((bot: { name: string }) => bot.name === 'event')
        expect(event.sessionId, 'not woken').toBeNull()

        // Edit from the bot's screen keeps what kind of job it is, and None takes it off
        await expect(row.locator('[data-bot-cron-edit]')).toBeEnabled({ timeout: 90_000 })
        await row.locator('[data-bot-cron-edit]').click()
        await expect(form.getByTestId('autocron-agent')).toHaveValue(command)
        await expect(belongs).toHaveValue('event')
        await form.getByTestId('autocron-name').fill('event inbox, renamed')
        await form.getByTestId('autocron-save').click()
        await expect(row.locator('[data-bot-cron-name]')).toHaveText('event inbox, renamed')
        expect(await job()).toMatchObject({ mode: 'new', agent: command, ownerBot: 'event' })

        // its bot goes: the job is still listed and on, and says whose it was
        expect((await api('POST', `/v1/crons/${id}`, { name: 'event inbox', enabled: true, schedule: '0 5 1 1 *' })).status).toBe(200)
        fs.renameSync(path.join(bots, 'event'), path.join(home, 'event-elsewhere'))
        await openAutocron()
        await expect(page.getByTestId('autocron-owner-bot-line')).toHaveText('event — no such bot on this Mac. The job runs all the same.', { timeout: 15_000 })
        await expect(page.getByTestId('autocron-problem')).toHaveCount(0)
        await expect(page.getByTestId('autocron-next')).not.toHaveText('paused')
        await shot(ctx, '3-gone', async (p) => p.getByTestId('autocron-owner-bot-line').scrollIntoViewIfNeeded())
        await page.getByTestId('autocron-detail').getByRole('button', { name: 'Edit' }).click()
        await expect(belongs).toHaveValue('event')
        await belongs.selectOption('')
        await form.getByTestId('autocron-save').click()
        await expect(page.getByTestId('autocron-owner-bot-line')).toHaveCount(0)
        expect(await job()).not.toHaveProperty('ownerBot')
    } finally {
        await closeApp(ctx)
        for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
})
