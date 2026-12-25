import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1371 — An Autocron job half written stays while the person looks at the Loops tab and comes back. Out of sight, the
 * jobs are not read.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'

let reads = 0
const off = () => () => {}
Object.assign(window, { reads: () => reads, api: {
    listLoops: async () => ({ success: true, data: { projects: [], sessions: [] } }), onLoopUpdate: off,
    listCrons: async () => { reads++; return { success: true, data: { crons: [], runs: [] } } }, onCronState: off,
    getSharedWork: async () => ({ macs: [], items: [] }), onSharedWork: off, onHostCatalog: off,
    getSettings: async () => ({}), onSettingsChanged: off, getWorkspaces: async () => [], listBots: async () => ({ bots: [], root: '' })
} })
// the loops' hook takes window.api as it is loaded
void import('@r/components/LoopDashboard').then(({ LoopDashboard }) => {
    createRoot(document.getElementById('root')!).render(<div style={{ width: 1000, height: 700 }}><LoopDashboard active terminalFontSize={14} /></div>)
})
`

let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

test('a job half written is still there after a look at the loops', async () => {
    const { page } = view
    const reads = (): Promise<number> => page.evaluate(() => (window as unknown as { reads: () => number }).reads())
    expect(await reads()).toBe(0)
    await page.getByTestId('loop-tab-autocron').click()
    await page.getByTestId('autocron-new').click()
    await page.getByTestId('autocron-name').fill('Morning plan')
    await page.getByTestId('autocron-prompt').fill('plan the day')
    await expect.poll(reads).toBe(1)
    await page.getByTestId('loop-tab-loops').click()
    await expect(page.getByTestId('autocron-form')).not.toBeVisible()
    await page.waitForTimeout(200)
    expect(await reads()).toBe(1)
    await page.getByTestId('loop-tab-autocron').click()
    await expect(page.getByTestId('autocron-name')).toHaveValue('Morning plan')
    await expect(page.getByTestId('autocron-prompt')).toHaveValue('plan the day')
    await expect.poll(reads).toBe(2)
})
