import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1403 — on the bot screen of another Mac's bot, a new job being written stays when an earlier Edit is answered late. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { BotsPage } from '@r/components/Bots/BotsPage'

document.hasFocus = () => true
const cron = { id: 'c1', name: 'Morning round', enabled: true, schedule: '0 9 * * *', mode: 'bot', bot: 'ops', prompt: 'look around', nextRunAt: null, createdBy: 'app', lastRun: null, runs: [] }
const mini = { id: 'mini', name: 'Mini', hostIds: ['h'], direct: true, reachable: true, older: false, asOf: null }
let answer = () => {}
const api = {
    listBots: async () => ({ root: '', bots: [] }),
    listRemoteBots: async () => [{ hostId: 'h', hostName: 'Mini', host: 'mini', problem: null, bots: [{ name: 'ops', sessionId: null, openItems: 0, needsYou: 0, memory: null }] }],
    listCrons: async () => ({ success: true, data: { crons: [] } }),
    getSharedWork: async () => ({ macs: [mini], items: [] }),
    remoteBotDetails: async () => ({ memory: null, details: null, crons: [cron], webhooks: null, problems: {}, readAt: 1 }),
    getOwnerCron: () => new Promise((resolve) => { answer = () => resolve({ ok: true, value: { cron, rev: 'r1' } }) }),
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
    await expect(line).toBeHidden()
    await view.page.getByTestId('autocron-form').getByRole('button', { name: 'Cancel' }).click()
    await expect(line).toHaveValue('look at the queue')
})
