import { test, expect } from '@playwright/test'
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
    change: (part) => { job = { ...job, ...part } },
    api: {
        listBots: async () => ({ bots: [], root: '' }),
        updateCron: async (id, input, seen) => {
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
    expect(await did()).toEqual([])
})
