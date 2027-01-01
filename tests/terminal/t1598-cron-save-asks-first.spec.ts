import { test, expect } from '@playwright/test'
import { CronService, type CronServiceDeps } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import { OwnerCalls, type OwnerCallsDeps } from '../../src/main/OwnerCalls'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1598 — The Autocron form says first what someone changed of the job meanwhile, keeps what was written, and puts it over
 * only when Save is pressed again: not by the second press of a double click, nor by a key held down. `initial` stays the
 * job it was opened on, as on the bot screen, so the form cannot tell by itself.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CronForm } from '@r/components/LoopDashboard/AutocronPanel'
import { putsOverAChange } from '../../shared/autocron'

const opened = { id: 'j1', name: 'Morning plan', mode: 'new', agent: 'claude', cwd: '/w', prompt: 'plan', schedule: '0 8 * * *', enabled: true, missed: { policy: 'once', withinMinutes: 360 }, createdAt: 1, updatedAt: 1 }
let job = opened
const did = []
Object.assign(window, {
    did,
    refusal: '',
    change: (part) => { job = { ...job, ...part } },
    api: {
        getOwnerCronChoices: async () => ({ ok: true, value: { folders: [], bots: [], loops: [] } }),
        saveOwnerCron: async () => ({ ok: false, message: window.refusal }),
        listBots: async () => ({ bots: [], root: '' }),
        updateCron: async (id, input, seen) => {
            if (window.refusal) return { success: false, error: window.refusal }
            if (!input.cwd.startsWith('/')) return { success: false, error: 'cwd: ' + input.cwd + ' is not a whole path — give one that starts with /' }
            if (input.cwd !== job.cwd) return { success: false, error: 'cwd: there is no folder ' + input.cwd + ' on this Mac' }
            if (seen && putsOverAChange(seen, job, { ...job, ...input })) return { success: false, error: 'the job was changed meanwhile', changed: job }
            job = { ...job, ...input }
            did.push(input.name + ' at ' + input.schedule)
            return { success: true, data: job }
        }
    }
})
function Page() {
    const [saved, setSaved] = useState('')
    const [loops, setLoops] = useState([])
    Object.assign(window, { loopsCame: () => setLoops([{ id: 'l1', name: 'Loop 1' }]) })
    const studio = { id: 'mac-studio', name: 'studio', hostIds: ['h'], direct: true, reachable: true, older: false, asOf: null }
    if (location.search) return <CronForm loopProjects={[]} macs={[studio]} onCancel={() => {}} onSaved={() => {}} />
    return <><p id="saved">{saved}</p><CronForm initial={opened} loopProjects={loops} onCancel={() => setSaved('cancelled')} onSaved={(cron) => setSaved(cron.id)} /></>
}
createRoot(document.getElementById('root')).render(<Page />)
`

type Probe = { did: string[]; change: (part: object) => void }
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await name().fill('Evening plan')
})
test.afterAll(async () => view.close())

const name = () => view.page.getByTestId('autocron-name')
const save = () => view.page.getByTestId('autocron-save')
const error = () => view.page.getByTestId('autocron-error')
const saved = () => view.page.locator('#saved')
const did = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Probe).did)
const change = (part: object): Promise<void> => view.page.evaluate((given) => (window as unknown as Probe).change(given), part)

test('what was changed is said, what was written stays, and saving again puts it over', async () => {
    await change({ schedule: '0 9 * * *' })
    await save().click()
    await expect(error()).toHaveText('Meanwhile, its schedule was changed. Save again to put yours over it, or Cancel to look at it.')
    expect(await did()).toEqual([])
    await expect(name()).toHaveValue('Evening plan')
    await expect(view.page.getByTestId('autocron-schedule')).toHaveValue('0 8 * * *')
    await view.page.waitForTimeout(600)
    await save().click()
    await expect(saved()).toHaveText('j1')
    expect(await did()).toEqual(['Evening plan at 0 8 * * *'])
})

test('every part that was changed is named', async () => {
    await change({ name: 'Plan', prompt: 'plan more', agent: 'codex' })
    await save().click()
    await expect(error()).toHaveText(/its name, prompt, what it runs were changed/)
})

test('a double click asks once and puts nothing over', async () => {
    await change({ schedule: '0 9 * * *' })
    await save().dblclick({ delay: 40 })
    await expect(error()).toHaveText(/schedule was changed/)
    await view.page.waitForTimeout(200)
    expect(await did()).toEqual([])
})

test('Enter held down asks once and puts nothing over', async () => {
    await change({ schedule: '0 9 * * *' })
    await save().focus()
    for (let press = 0; press < 5; press++) {
        await view.page.keyboard.down('Enter')
        await view.page.waitForTimeout(40)
    }
    await view.page.keyboard.up('Enter')
    await expect(error()).toHaveText(/schedule was changed/)
    expect(await did()).toEqual([])
})

test('changed again after it was said, it is said again', async () => {
    await change({ schedule: '0 9 * * *' })
    await save().click()
    await expect(error()).toHaveText(/schedule was changed/)
    await change({ prompt: 'plan more' })
    await view.page.waitForTimeout(600)
    await save().click()
    await expect(error()).toHaveText(/its prompt was changed/)
    expect(await did()).toEqual([])
})

test('what was said stays when the list of loops arrives, and goes when a person changes a field', async () => {
    await change({ schedule: '0 9 * * *' })
    await save().click()
    await expect(error()).toHaveText(/schedule was changed/)
    await view.page.evaluate(() => (window as unknown as { loopsCame: () => void }).loopsCame())
    await view.page.waitForTimeout(200)
    await expect(error()).toHaveText(/schedule was changed/)
    await view.page.getByTestId('autocron-mode-attach').click()
    await expect(error()).toHaveCount(0)
    await expect(view.page.getByTestId('autocron-loop')).toHaveValue('l1')

    await view.page.getByTestId('autocron-mode-new').click()
    await change({ prompt: 'plan more' })
    await save().click()
    await expect(error()).toHaveText(/prompt was changed/)
    await view.page.getByTestId('autocron-schedule').fill('0 7 * * *')
    await expect(error()).toHaveCount(0)
    expect(await did()).toEqual([])
})

test('a job only paused meanwhile, or not changed at all, is saved at once', async () => {
    await change({ enabled: false })
    await save().click()
    await expect(saved()).toHaveText('j1')
})

test('a folder that is not there is named as the field is', async () => {
    await view.page.getByTestId('autocron-cwd').fill('/no/such')
    await save().click()
    await expect(error()).toHaveText('Folder: there is no /no/such on this Mac')
    await view.page.getByTestId('autocron-cwd').fill('~/src')
    await save().click()
    await expect(error()).toHaveText('Folder: ~/src is not a whole path — give one that starts with /')
    expect(await did()).toEqual([])
})

test("another Mac's refusal says the folder as the field does, and that Mac once", async () => {
    const there = new CronService({
        store: new CronStore({ get: () => undefined, set: () => {} } as never), hasFolder: () => false, apiOn: () => true, loops: () => ({ projects: [], sessions: [] })
    } as unknown as CronServiceDeps)
    const calls = new OwnerCalls({
        apiOn: () => true, nameOf: () => 'studio', readAgain: async () => {},
        hostOf: () => ({ host: { hostId: 'h', target: 'studio', name: 'studio' }, reachable: true, older: false }),
        call: async (_: unknown, request: { body?: Buffer }) => {
            const made = there.create(JSON.parse(request.body!.toString()), 'api')
            return { status: 400, headers: {}, body: Buffer.from(JSON.stringify({ error: { code: 'bad_cron', message: made.ok ? '' : made.message } })) }
        }
    } as unknown as OwnerCallsDeps)
    const job = { name: 'Morning plan', schedule: '0 8 * * *', agent: 'claude', prompt: 'plan' }
    const url = view.page.url()
    try {
        await view.page.goto(`${url}?mac`)
        await view.page.getByTestId('autocron-mac').selectOption('mac-studio')
        await name().fill('Morning plan')
        await view.page.getByTestId('autocron-prompt').fill('plan')
        for (const [cwd, before, shown] of [
            ['/no/such', 'studio: cwd: there is no folder /no/such on this Mac', 'Folder: there is no /no/such on studio'],
            ['~/src', 'studio: cwd: ~/src is not a whole path — give one that starts with /', 'studio: Folder: ~/src is not a whole path — give one that starts with /'],
            ['', 'studio: a "new" job needs cwd (the folder to open the session in)', 'studio: A new session needs a folder to open in']
        ]) {
            const answer = await calls.ask('mac-studio', { method: 'POST', path: '/v1/crons', body: { ...job, cwd } })
            expect(answer).toMatchObject({ ok: false, message: before })
            await view.page.evaluate((refusal) => Object.assign(window, { refusal }), before)
            await view.page.getByTestId('autocron-cwd').fill(cwd)
            await save().click()
            await expect(error()).toHaveText(shown)
        }
    } finally {
        await view.page.goto(url)
    }
})

test('a refusal of any field is said with the form\'s own name for it', async () => {
    const store = new CronStore({ get: () => undefined, set: () => {} } as never)
    const job = { name: 'Morning plan', schedule: '0 8 * * *', agent: 'claude', cwd: '/w', prompt: 'plan' }
    for (const [input, before, shown] of [
        [{ name: ' ' }, 'name is required', 'Name is required'],
        [{ name: 'n'.repeat(500) }, /^name is limited to \d+ characters$/, /^Name is limited to \d+ characters$/],
        [{ prompt: '' }, 'prompt is required', 'Prompt is required'],
        [{ schedule: '61 8 * * *' }, 'schedule: minute must be 0-59: "61"', 'When: minute must be 0-59: "61"'],
        [{ schedule: '' }, /^schedule: schedule needs five fields/, /^When: schedule needs five fields/],
        [{ agent: '' }, 'a "new" job needs agent (e.g. "claude") or template', 'A new session needs an agent, like claude, or a template'],
        [{ schedule: undefined }, 'schedule is required (five-field cron, e.g. "0 8 * * *")', 'When is required (five-field cron, e.g. "0 8 * * *")'],
        [{ agent: '', template: 't'.repeat(5000) }, /^template is limited to \d+ characters$/, /^Template is limited to \d+ characters$/],
        [{ cwd: `/${'w'.repeat(5000)}` }, /^cwd is limited to \d+ characters$/, /^Folder is limited to \d+ characters$/],
        [{ cwd: '' }, 'a "new" job needs cwd (the folder to open the session in)', 'A new session needs a folder to open in'],
        [{ mode: 'attach' }, /needs loopProjectId/, 'Pick the loop to type into'],
        [{ mode: 'bot' }, /needs bot \(/, 'Pick the bot to wake'],
        [{ mode: 'bot', bot: 'b'.repeat(99) }, 'bot is limited to 40 characters', 'Bot is limited to 40 characters']
    ] as const) {
        const made = store.create({ ...job, ...input } as never, 'app')
        const message = made.ok ? 'saved' : made.message
        if (typeof before === 'string') expect(message).toBe(before)
        else expect(message).toMatch(before)
        await view.page.evaluate((refusal) => Object.assign(window, { refusal }), message)
        await save().click()
        await expect(error()).toHaveText(shown)
    }
})

test('what a person named stays as they wrote it, here and on another Mac', async () => {
    const needsAgent = 'a "new" job needs agent (e.g. "claude") or template'
    const job = { schedule: '0 8 * * *', agent: 'claude', cwd: '/w', prompt: 'plan' }
    const url = view.page.url()
    try {
        for (const mac of ['', 'studio: ']) {
            await view.page.goto(mac ? `${url}?mac` : url)
            if (mac) await view.page.getByTestId('autocron-mac').selectOption('mac-studio')
            await name().fill('Any')
            await view.page.getByTestId('autocron-prompt').fill('plan')
            await view.page.getByTestId('autocron-cwd').fill('/w')
            const shownFor = async (message: string): Promise<string> => {
                await view.page.evaluate((refusal) => Object.assign(window, { refusal }), mac + message)
                await save().click()
                await expect(error()).toBeVisible()
                await view.page.waitForTimeout(100)
                return error().innerText()
            }
            for (const named of ['Build: prompt: v2', 'draft: schedule: daily', 'schedule: daily', needsAgent]) {
                const saved = new Map<string, unknown>()
                const store = new CronStore({ get: (key: string) => saved.get(key), set: (key: string, value: unknown) => void saved.set(key, value) } as never)
                store.create({ ...job, name: named }, 'app')
                const again = store.create({ ...job, name: named }, 'app')
                expect(again).toEqual({ ok: false, message: `a job named "${named}" already exists` })
                expect(await shownFor(`a job named "${named}" already exists`)).toBe(`${mac}a job named "${named}" already exists`)
                await view.page.evaluate(() => Object.assign(window, { refusal: '' }))
            }
            expect(await shownFor('cwd: there is no folder /tmp/draft: schedule: daily on this Mac')).toBe(`Folder: there is no /tmp/draft: schedule: daily on ${mac ? 'studio' : 'this Mac'}`)
            expect(await shownFor('cwd: draft: prompt: x is not a whole path — give one that starts with /')).toBe(`${mac}Folder: draft: prompt: x is not a whole path — give one that starts with /`)
            const cutShort = `cwd: there is no folder /tmp/${'w'.repeat(280)}`.slice(0, 300)
            expect(await shownFor(cutShort)).toBe(`${mac}Folder${cutShort.slice('cwd'.length)}`)
            expect(await shownFor('prompt is required')).toBe(`${mac}Prompt is required`)
        }
    } finally {
        await view.page.goto(url)
    }
})
