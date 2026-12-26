import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1403 — on the bot screen of another Mac's bot: a new job being written stays when an earlier Edit is answered late, and
 * the jobs under the form say what happened to them once it is closed.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { BotsPage } from '@r/components/Bots/BotsPage'

document.hasFocus = () => true
const cron = { id: 'c1', name: 'Morning round', enabled: true, schedule: '0 9 * * *', mode: 'bot', bot: 'ops', prompt: 'look around', missed: { policy: 'once', withinMinutes: 360 }, nextRunAt: null, createdBy: 'app', lastRun: null, runs: [] }
const mini = { id: 'mini', name: 'Mini', hostIds: ['h'], direct: true, reachable: true, older: false, asOf: null }
const crons = [
    cron,
    { ...cron, id: 'pause', enabled: false },
    { ...cron, id: 'stop', enabled: false, stoppedReason: 'No such bot' },
    { ...cron, id: 'wait', apiOff: true },
    { ...cron, id: 'late', lastRun: { status: 'missed', trigger: 'scheduled', at: 1 } }
]
let answer = () => {}
const api = {
    listBots: async () => ({ root: '', bots: [] }),
    listRemoteBots: async () => [{ hostId: 'h', hostName: 'Mini', host: 'mini', problem: null, bots: [{ name: 'ops', sessionId: null, openItems: 0, needsYou: 0, memory: null }] }],
    listCrons: async () => ({ success: true, data: { crons: [] } }),
    getSharedWork: async () => ({ macs: [mini], items: [] }),
    remoteBotDetails: async () => ({ memory: null, details: null, crons: [...crons], webhooks: null, problems: {}, readAt: 1 }),
    getOwnerCron: () => new Promise((resolve) => { answer = () => resolve({ ok: true, value: { cron, rev: 'r1' } }) }),
    saveOwnerCron: async (mac, id, input) => {
        const saved = { ...cron, id: 'c2', name: input.name }
        crons.push(saved)
        return { ok: true, value: { cron: saved, rev: 'r2' } }
    },
    actOnOwnerCron: async () => ({ ok: false, message: 'Mini does not answer.' }),
    remoteBotCron: async () => ({ ok: false, message: 'Mini refused.' }),
    getOwnerCronChoices: async () => ({ ok: true, value: { folders: [], bots: ['ops'], loops: [] } }),
    getChecklists: async () => [], getRemoteSessionStates: async () => ({}), getHostCatalog: async () => ({ hosts: [] }), listRemoteBotItems: async () => ({ items: [], problem: null }),
    getBotWebhooks: async () => ({ enabled: false, port: 0, running: false, hooks: [] })
}
// what the page only subscribes to, or this test does not press
const known = new Proxy(api, { get: (all, name: string) => all[name] ?? (name.startsWith('on') ? () => () => {} : async () => null) })
Object.assign(window, { api: known, answerEdit: () => answer() })
createRoot(document.getElementById('root')!).render(<BotsPage active workspaces={[]} onShowSession={() => {}} onBack={() => {}} />)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await view.page.locator('[data-bot-cron="c1"] [data-bot-cron-summary]').click()
    await view.page.locator('[data-bot-cron="c1"] [data-bot-cron-edit]').click()
})
test.afterAll(async () => view.close())

const answerEdit = (): Promise<void> => view.page.evaluate(async () => {
    (window as unknown as { answerEdit: () => void }).answerEdit()
    await new Promise((resolve) => setTimeout(resolve, 100))
})

test('T1403 New pressed while Edit waits: what is written there stays', async () => {
    await view.page.locator('[data-bot-cron-new="prompt"]').click()
    await view.page.getByTestId('autocron-name').fill('My new job')
    await answerEdit()
    await expect(view.page.getByTestId('autocron-name')).toHaveValue('My new job')
    await expect(view.page.getByRole('heading', { name: 'New job' })).toBeVisible()
})

test('T1403 Edit alone still opens its job', async () => {
    await answerEdit()
    await expect(view.page.getByTestId('autocron-name')).toHaveValue('Morning round')
})

test('T1403 a line being written for the bot while Edit waits is still there after the form', async () => {
    const line = view.page.locator('[data-bot-wake-input]')
    await line.fill('look at the queue')
    await answerEdit()
    await expect(view.page.getByTestId('autocron-name')).toHaveValue('Morning round')
    // this page has no stylesheet: the class is what hides it in the app
    await expect(view.page.locator('.hidden [data-bot-wake-input]')).toHaveCount(1)
    await view.page.getByTestId('autocron-form').getByRole('button', { name: 'Cancel' }).click()
    await expect(line).toHaveValue('look at the queue')
})

const job = (id: string) => view.page.locator(`[data-bot-cron="${id}"]`)
const cancel = (): Promise<void> => view.page.getByTestId('autocron-form').getByRole('button', { name: 'Cancel' }).click()

test('T1403 a new job whose run was not answered says it is saved, and what is known of the run', async () => {
    await view.page.locator('[data-bot-cron-new="prompt"]').click()
    await view.page.getByRole('button', { name: 'Save & run now' }).click()
    await expect(job('c2').locator('[data-bot-cron-message]')).toHaveText('Saved. Run now: Mini does not answer.')
})

test('T1403 a refusal is not shown any more once the job was opened', async () => {
    await answerEdit()
    await cancel()
    await job('c1').locator('[data-bot-cron-run]').click()
    await expect(job('c1').locator('[data-bot-cron-message]')).toHaveText('Mini refused.')
    await job('c1').locator('[data-bot-cron-edit]').click()
    await answerEdit()
    await cancel()
    await expect(job('c1').locator('[data-bot-cron-message]')).toHaveCount(0)
})

test('T1403 a new job given up while Edit waits leaves the jobs usable', async () => {
    await expect(job('c1').locator('[data-bot-cron-run]')).toBeDisabled()
    await view.page.locator('[data-bot-cron-new="prompt"]').click()
    await cancel()
    await expect(job('c1').locator('[data-bot-cron-run]')).toBeEnabled()
    await expect(job('c1').locator('[data-bot-cron-edit]')).toBeEnabled()
})

test('T1403 a refusal said after Edit was given up stays when that Edit is answered', async () => {
    await view.page.locator('[data-bot-cron-new="prompt"]').click()
    await cancel()
    await job('c1').locator('[data-bot-cron-run]').click()
    await expect(job('c1').locator('[data-bot-cron-message]')).toHaveText('Mini refused.')
    await answerEdit()
    await expect(view.page.getByTestId('autocron-form')).toHaveCount(0)
    await expect(job('c1').locator('[data-bot-cron-message]')).toHaveText('Mini refused.')
})

test('T1403 collapsed jobs show their status and a late refusal reopens the job', async () => {
    await expect(job('pause')).toContainText('paused')
    await expect(job('stop')).toContainText('stopped')
    await expect(job('wait')).toContainText('waiting for API')
    await expect(job('late').locator('[data-bot-cron-summary]').getByText('missed')).toHaveClass(/text-ds-warning/)
    await answerEdit()
    await cancel()
    await view.page.evaluate(() => {
        const probe = window as unknown as { api: { remoteBotCron: () => Promise<unknown> }; refuse: () => void }
        probe.api.remoteBotCron = () => new Promise(resolve => {
            probe.refuse = () => resolve({ ok: false, message: 'Mini refused.' })
        })
    })
    await job('c1').locator('[data-bot-cron-run]').click()
    await job('pause').locator('[data-bot-cron-summary]').click()
    await expect(job('c1').locator('[data-bot-cron-run]')).toHaveCount(0)
    await view.page.evaluate(() => (window as unknown as { refuse: () => void }).refuse())
    await expect(job('c1').locator('[data-bot-cron-message]')).toHaveText('Mini refused.')
    await expect(job('pause').locator('[data-bot-cron-run]')).toHaveCount(0)
})
