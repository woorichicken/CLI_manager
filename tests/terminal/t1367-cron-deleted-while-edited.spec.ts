import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1367 — An Autocron job deleted elsewhere (an agent, another window) while it is edited here is not made again by
 * Save: the form says it is gone and keeps what was written. The loop it types into is the one the form shows.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CronForm } from '@r/components/LoopDashboard/AutocronPanel'

const job = { id: 'j1', name: 'Morning plan', mode: 'new', agent: 'claude', cwd: '/w', prompt: 'plan', schedule: '0 8 * * *', enabled: true, missed: { policy: 'once', withinMinutes: 360 }, createdAt: 1, updatedAt: 1 }
let jobs = [job]
const did: string[] = []
Object.assign(window, {
    did,
    api: {
        listBots: async () => ({ bots: [], root: '' }),
        createCron: async (input: { name: string }) => { did.push('create ' + input.name); return { success: true, data: { ...job, ...input, id: 'new' } } },
        updateCron: async (id: string, input: { name: string; loopProjectId?: string }) => {
            if (!jobs.some((entry) => entry.id === id)) return { success: false, error: 'no such job' }
            did.push('update ' + id + ' ' + input.name + (input.loopProjectId ? ' in ' + input.loopProjectId : ''))
            return { success: true, data: { ...job, ...input } }
        }
    }
})
function Page() {
    const [shown, setShown] = useState(jobs)
    const [saved, setSaved] = useState('')
    const [opened, setOpened] = useState(0)
    const [loops, setLoops] = useState([{ id: 'b', name: 'Loop B' }])
    Object.assign(window, { loops: setLoops })
    Object.assign(window, { typesInto: (loop: string) => { jobs = [{ ...job, mode: 'attach', loopProjectId: loop } as never]; setShown(jobs); setOpened((n) => n + 1) } })
    Object.assign(window, { remove: () => { jobs = []; setShown([]) } })
    return <><p id="saved">{saved}</p><CronForm key={'j1 ' + opened} initial={shown.find((entry) => entry.id === 'j1') as never} loopProjects={loops as never} onCancel={() => {}} onSaved={(cron) => setSaved(cron.id)} /></>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Probe = { did: string[]; remove: () => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await view.page.getByTestId('autocron-name').fill('Evening plan')
})
test.afterAll(async () => view.close())

const did = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Probe).did)

test('a job deleted meanwhile is not created again', async () => {
    await view.page.evaluate(() => (window as unknown as Probe).remove())
    await view.page.getByTestId('autocron-save').click()
    await view.page.waitForTimeout(200)
    expect(await did()).toEqual([])
    await expect(view.page.getByTestId('autocron-error')).toHaveText(/deleted/i)
    await expect(view.page.getByTestId('autocron-name')).toHaveValue('Evening plan')
    await expect(view.page.getByTestId('autocron-save-run')).toHaveCount(0)
})

test('a job still there is changed', async () => {
    await view.page.getByTestId('autocron-save').click()
    await expect(view.page.locator('#saved')).toHaveText('j1')
    expect(await did()).toEqual(['update j1 Evening plan'])
})

test('a job for a removed loop does not look as if it had the first one, and the first one can be picked', async () => {
    await view.page.evaluate(() => (window as unknown as { typesInto: (loop: string) => void }).typesInto('gone'))
    const loop = view.page.getByTestId('autocron-loop')
    await expect(loop.locator('option:checked')).toHaveText(/Removed loop/)
    await loop.selectOption({ label: 'Loop B' })
    await view.page.getByTestId('autocron-save').click()
    await expect.poll(did).toEqual(['update j1 Morning plan in b'])
})

test('the first loop made while the form is open is the one saved', async () => {
    const loops = (list: object[]): Promise<void> => view.page.evaluate((given) => (window as unknown as { loops: (list: object[]) => void }).loops(given), list)
    await loops([])
    await view.page.evaluate(() => (window as unknown as { typesInto: (loop: string) => void }).typesInto(''))
    await expect(view.page.getByText('No loop projects yet')).toBeVisible()
    await loops([{ id: 'c', name: 'Loop C' }])
    await expect(view.page.getByTestId('autocron-loop').locator('option:checked')).toHaveText('Loop C')
    await view.page.getByTestId('autocron-save').click()
    await expect.poll(did).toEqual(['update j1 Morning plan in c'])
})
