import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1367 — An Autocron job deleted elsewhere (an agent, another window) while it is edited here is not made again by
 * Save: the form says it is gone and keeps what was written.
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
        createCron: async (input: { name: string }) => { did.push('create ' + input.name); return { success: true, data: { ...job, ...input, id: 'new' } } },
        updateCron: async (id: string, input: { name: string }) => {
            if (!jobs.some((entry) => entry.id === id)) return { success: false, error: 'no such job' }
            did.push('update ' + id + ' ' + input.name)
            return { success: true, data: { ...job, ...input } }
        }
    }
})
function Page() {
    const [shown, setShown] = useState(jobs)
    const [saved, setSaved] = useState('')
    Object.assign(window, { remove: () => { jobs = []; setShown([]) } })
    return <><p id="saved">{saved}</p><CronForm initial={shown.find((entry) => entry.id === 'j1') as never} loopProjects={[]} onCancel={() => {}} onSaved={(cron) => setSaved(cron.id)} /></>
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
