import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1524 — Edit beside a job on the bot screen opens that job, however late or badly a read of this Mac's jobs goes: never
 * an empty form whose Save makes one more job. The page is drawn with a `window.api` made here: nothing is stored or run.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { BotsPage } from '@r/components/Bots/BotsPage'

const bot = (name) => ({ name, home: '/bots/' + name, sessionId: null, openItems: 0, needsYou: 0, memory: null })
const job = { id: 'j1', name: 'Night build', mode: 'bot', bot: 'keeper', task: 'prompt', prompt: 'Look at the night build', schedule: '30 2 * * *', enabled: true, missed: { policy: 'once', withinMinutes: 360 }, createdAt: 1, updatedAt: 1, nextRunAt: null, lastRun: null }
let jobs = [job]
const did = []
const asked = []
// how the page's first reads go, one each; and how every read after them does. 'late' waits for release()
const plan = []
let since = 'read'
const answer = () => ({ success: true, data: { crons: jobs, runs: [] } })
const api = {
    listBots: async () => ({ root: '/bots', bots: [bot('keeper'), bot('scout')] }),
    botDetails: async () => ({ ok: false, message: 'Not read here.' }),
    listRemoteBots: async () => [],
    listCrons: () => {
        const how = plan.shift() ?? since
        if (how === 'late') return new Promise((resolve) => asked.push(() => resolve(answer())))
        if (how === 'refused') return Promise.resolve({ success: false, error: 'busy' })
        if (how === 'thrown') return Promise.reject(new Error('gone'))
        return Promise.resolve(answer())
    },
    createCron: async (input) => { did.push('create ' + input.name); return { success: true, data: { ...job, ...input, id: 'new' } } },
    updateCron: async (id, input) => {
        if (!jobs.some((entry) => entry.id === id)) return { success: false, error: 'no such job' }
        did.push('update ' + id + ' ' + input.name + ' ' + input.schedule)
        return { success: true, data: { ...job, ...input } }
    },
    listLoops: async () => ({ success: true, data: { projects: [] } }),
    getSharedWork: async () => ({ macs: [], items: [] }),
    getChecklists: async () => [],
    getRemoteSessionStates: async () => ({}),
    getHostCatalog: async () => ({ hosts: [] }),
    getBotWebhooks: async () => ({ enabled: false, port: 0, listening: false, hooks: [], bots: [] })
}
// what the page only subscribes to
const known = new Proxy(api, { get: (all, name) => all[name] ?? (String(name).startsWith('on') ? () => () => {} : async () => null) })
// the window counts as open once something is drawn; the page itself waits for draw()
const root = createRoot(document.getElementById('root'))
root.render(<i />)
Object.assign(window, {
    api: known,
    did,
    first: (...reads) => plan.push(...reads),
    fromNow: (how) => { since = how },
    release: () => { since = 'read'; asked.splice(0).forEach((go) => go()) },
    remove: () => { jobs = [] },
    draw: () => root.render(<BotsPage active workspaces={[]} onShowSession={() => {}} onBack={() => {}} />)
})
`

type Read = 'late' | 'refused' | 'thrown' | 'read'
type Page = Window & { did: string[]; first(...reads: Read[]): void; fromNow(how: Read): void; release(): void; remove(): void; draw(): void }

const SETTLED_MS = 100
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

/** The page drawn anew; `reads` are how its first reads of the jobs go. */
async function draw(...reads: Read[]): Promise<void> {
    await view.page.reload()
    await run('first', ...reads)
    await run('draw')
    await view.page.locator('[data-bots-page-row="keeper"]').click()
}
const run = (step: 'first' | 'fromNow' | 'release' | 'remove' | 'draw', ...given: Read[]): Promise<void> => view.page.evaluate(async ({ step, given, settled }) => {
    ((window as unknown as Page)[step] as (...all: Read[]) => void)(...given)
    await new Promise((resolve) => setTimeout(resolve, settled))
}, { step, given, settled: SETTLED_MS })
const did = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Page).did)
const expand = () => view.page.locator('[data-bot-cron-summary]').click()
const edit = (): Promise<void> => view.page.locator('[data-bot-cron-edit]').click()
const form = () => view.page.getByTestId('autocron-form')
const name = () => view.page.getByTestId('autocron-name')
const message = () => view.page.locator('[data-bot-cron-message]')

for (const { title, reads } of [
    { title: 'every read answered', reads: [] },
    { title: 'the first read of the jobs still out', reads: ['late'] },
    { title: 'the first read of the jobs refused', reads: ['refused'] },
    { title: 'the first read of the jobs failed', reads: ['thrown'] },
    { title: 'the second read of the jobs still out', reads: ['read', 'late'] }
] as Array<{ title: string; reads: Read[] }>) {
    test(`T1524 ${title}: Edit opens the job as it is, and Save changes that one`, async () => {
        await draw(...reads)
        // a row that is not listed yet has no Edit: it is there once the read is
        if (reads[1] === 'late') await run('release')
        await expand()
        await edit()
        await expect(name()).toHaveValue('Night build')
        await run('release')
        await expect(name()).toHaveValue('Night build')
        await name().fill('Late build')
        await view.page.getByTestId('autocron-save').click()
        await expect(form()).toHaveCount(0)
        expect(await did()).toEqual(['update j1 Late build 30 2 * * *'])
    })
}

test('T1524 a job deleted since it was listed: Edit says so, and no form opens', async () => {
    await draw()
    await expand()
    await expect(view.page.locator('[data-bot-cron-edit]')).toBeVisible()
    await run('remove')
    await edit()
    await expect(message()).toHaveText(/deleted/i)
    await expect(form()).toHaveCount(0)
})

for (const how of ['refused', 'thrown'] as const) {
    test(`T1524 the job cannot be read (${how}): Edit says so, and pressed again opens it`, async () => {
        await draw()
        await expand()
        await expect(view.page.locator('[data-bot-cron-edit]')).toBeVisible()
        await run('fromNow', how)
        await edit()
        await expect(message()).toHaveText(/could not be read/i)
        await expect(form()).toHaveCount(0)
        await run('fromNow', 'read')
        await edit()
        await expect(name()).toHaveValue('Night build')
    })
}

test('T1524 a late Edit failure opens the collapsed row again', async () => {
    await draw()
    await expand()
    await run('fromNow', 'late')
    await edit()
    await expand()
    await expect(view.page.locator('[data-bot-cron-edit]')).toHaveCount(0)
    await run('remove')
    await run('release')
    await expect(message()).toHaveText(/deleted/i)
})

test('T1524 a new job started while an Edit is still read stays the one on screen', async () => {
    await draw()
    await expand()
    await expect(view.page.locator('[data-bot-cron-edit]')).toBeVisible()
    await run('fromNow', 'late')
    await edit()
    await view.page.locator('[data-bot-cron-new="prompt"]').click()
    await name().fill('Morning look')
    await run('release')
    await expect(name()).toHaveValue('Morning look')
    await view.page.getByTestId('autocron-save').click()
    expect(await did()).toEqual(['create Morning look'])
})

test('T1524 another bot picked while an Edit is still read: no form opens over it', async () => {
    await draw()
    await expand()
    await expect(view.page.locator('[data-bot-cron-edit]')).toBeVisible()
    await run('fromNow', 'late')
    await edit()
    await view.page.locator('[data-bots-page-row="scout"]').click()
    await run('release')
    await expect(form()).toHaveCount(0)
    await expect(view.page.locator('[data-bot-detail="scout"]')).toBeVisible()
})

test('T1524 a job deleted while it is edited: Save says so and keeps what was written', async () => {
    await draw()
    await expand()
    await edit()
    await name().fill('Late build')
    await run('remove')
    await view.page.getByTestId('autocron-save').click()
    await expect(view.page.getByTestId('autocron-error')).toHaveText(/deleted/i)
    await expect(name()).toHaveValue('Late build')
    expect(await did()).toEqual([])
})
