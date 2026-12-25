import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1531 — What was asked for on Autocron is answered while the person is on the Loops tab: a run of another Mac's job
 * that opens takes neither the screen nor the keyboard, and why one did not is there to read on Autocron. A job that
 * could not be read is read again when Autocron is looked at again. A new job saved to run now is run then, once.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'

const did: string[] = []
let answer = (_: unknown) => {}
const late = () => new Promise<any>((resolve) => { answer = resolve })
let readable = true
let jobReads = 0
const off = () => () => {}
const mini = { id: 'mini', name: 'Mini', hostIds: ['h'], direct: true, reachable: true, older: false, asOf: null }
const run = { id: 'run-1', cronId: 'job', plannedAt: 1, at: 1, status: 'started', trigger: 'schedule', missedCount: 0, sessionId: 'there', note: null }
const theirs = { id: 'job', name: 'Night build', enabled: true, mode: 'new', agent: 'claude', cwd: '/mini/work', prompt: 'build', schedule: '0 8 * * *', missed: { policy: 'once', withinMinutes: 360 }, createdBy: 'app', nextRunAt: null, lastRun: run }
const copy = { kind: 'cron', id: 'job', rev: 'r1', name: 'Night build', enabled: true, schedule: '0 8 * * *', mode: 'new', runs: 'claude', folder: 'work', tidy: false, prompt: 'build', createdBy: 'app', nextRunAt: null, lastRun: run, problem: null }
const mine: unknown[] = []
Object.assign(window, { did, answer: (value: unknown) => answer(value), setReadable: (value: boolean) => { readable = value }, jobReads: () => jobReads, api: {
    listLoops: async () => ({ success: true, data: { projects: [], sessions: [] } }), onLoopUpdate: off,
    listCrons: async () => ({ success: true, data: { crons: [...mine], runs: [] } }), onCronState: off,
    getSharedWork: async (kind: string) => ({ macs: [mini], items: kind === 'cron' ? [{ owner: 'mini', item: copy }] : [] }), onSharedWork: off, onHostCatalog: off,
    getOwnerCron: async () => { jobReads++; return readable ? { ok: true, value: { cron: theirs, runs: [run], rev: 'r1' } } : { ok: false, message: 'Mini did not answer.' } },
    getOwnerCronChoices: async () => ({ ok: true, value: { folders: [{ path: '/mini/work', name: 'Work' }], bots: [], loops: [] } }),
    openOwnerCronRun: late,
    // the app puts the session in front, with the keyboard in it
    openCronSession: async (id: string) => { did.push('shown ' + id); document.getElementById('session')!.focus(); return { success: true, data: true } },
    createCron: async (input: object) => {
        const cron = { ...input, id: 'made', enabled: true, createdBy: 'app', nextRunAt: null, lastRun: null }
        await late()
        mine.push(cron)
        return { success: true, data: cron }
    },
    runCron: async (id: string) => { did.push('run ' + id); return { success: true } },
    getSettings: async () => ({}), onSettingsChanged: off, getWorkspaces: async () => [], listBots: async () => ({ bots: [], root: '' })
} })
const root = createRoot(document.getElementById('root')!)
root.render(<i />)
// the loops' hook takes window.api as it is loaded
void import('@r/components/LoopDashboard').then(({ LoopDashboard }) => {
    root.render(<div style={{ width: 1000, height: 700 }}><textarea id="session" data-testid="session" /><LoopDashboard active terminalFontSize={14} /></div>)
})
`

let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await view.page.getByTestId('loop-tab-autocron').click()
    await expect(view.page.getByTestId('autocron-owner-open')).toBeVisible()
})
test.afterAll(async () => view.close())

interface Asked { did: string[]; answer: (value: unknown) => void; setReadable: (value: boolean) => void; jobReads: () => number }
const did = (): Promise<string[]> => view.page.evaluate(() => [...(window as unknown as Asked).did])
const answer = (value: unknown): Promise<void> => view.page.evaluate((v) => (window as unknown as Asked).answer(v), value)
const keyboardIn = (): Promise<string | undefined> => view.page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid)
/** Long enough for an answer to have done what it does. */
const settled = (): Promise<void> => view.page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)))

const writeOnLoops = async (words: string): Promise<void> => {
    await view.page.getByTestId('loop-tab-loops').click()
    await view.page.getByTestId('loop-new').click()
    await view.page.getByTestId('loop-form-prompt').fill(words)
}

test('a run opened after the person went to the loops takes neither the screen nor the keyboard', async () => {
    const { page } = view
    await page.getByTestId('autocron-owner-open').click()
    await writeOnLoops('look at the queue')
    await answer({ ok: true, value: 'there' })
    await settled()
    expect(await did()).toEqual([])
    expect(await keyboardIn()).toBe('loop-form-prompt')
    await expect(page.getByTestId('loop-form-prompt')).toHaveValue('look at the queue')
    // back on Autocron it is not shown either until it is asked for again
    await page.getByTestId('loop-tab-autocron').click()
    await settled()
    expect(await did()).toEqual([])
    await expect(page.getByTestId('autocron-owner-open')).toHaveText('Open session')
})

test('a run opened while its job is looked at is shown', async () => {
    await view.page.getByTestId('autocron-owner-open').click()
    await answer({ ok: true, value: 'there' })
    await expect.poll(async () => (await did()).join()).toBe('shown there')
    expect(await keyboardIn()).toBe('session')
})

test('a run opened after the person came back to its «Opening…» is shown', async () => {
    await view.page.getByTestId('autocron-owner-open').click()
    await view.page.getByTestId('loop-tab-loops').click()
    await view.page.getByTestId('loop-tab-autocron').click()
    await expect(view.page.getByTestId('autocron-owner-open')).toHaveText('Opening…')
    await answer({ ok: true, value: 'there' })
    await expect.poll(async () => (await did()).join()).toBe('shown there')
})

test('why a run did not open is there to read back on Autocron', async () => {
    await view.page.getByTestId('autocron-owner-open').click()
    await writeOnLoops('look at the queue')
    await answer({ ok: false, message: 'That session is closed on Mini.' })
    await settled()
    expect(await keyboardIn()).toBe('loop-form-prompt')
    await view.page.getByTestId('loop-tab-autocron').click()
    await expect(view.page.getByTestId('autocron-owner-message')).toHaveText('That session is closed on Mini.')
    expect(await did()).toEqual([])
})

test('a job that could not be read is read once more each time Autocron is looked at again, never behind', async () => {
    const { page } = view
    const setReadable = (value: boolean): Promise<void> => page.evaluate((v) => (window as unknown as Asked).setReadable(v), value)
    const reads = (): Promise<number> => page.evaluate(() => (window as unknown as Asked).jobReads())
    const lookAtLoops = async (): Promise<void> => {
        await page.getByTestId('loop-tab-loops').click()
        await settled()
    }
    await setReadable(false)
    await page.getByTestId('autocron-new').click()
    await page.getByTestId('autocron-owner-item').click()
    await expect(page.getByTestId('autocron-owner-message')).toHaveText('Mini did not answer.')
    const before = await reads()
    await lookAtLoops()
    expect(await reads()).toBe(before)
    await page.getByTestId('loop-tab-autocron').click()
    await settled()
    expect(await reads()).toBe(before + 1)
    await setReadable(true)
    await lookAtLoops()
    await page.getByTestId('loop-tab-autocron').click()
    await expect(page.getByTestId('autocron-owner-message')).toHaveCount(0)
    await expect(page.getByTestId('autocron-owner-edit')).toBeEnabled()
    // one that was read is not read again for being looked at
    await lookAtLoops()
    await page.getByTestId('loop-tab-autocron').click()
    await settled()
    expect(await reads()).toBe(before + 2)
})

test('a new job saved to run now runs once, though its answer comes on the Loops tab', async () => {
    const { page } = view
    await page.getByTestId('autocron-new').click()
    await page.getByTestId('autocron-name').fill('Morning plan')
    await page.getByTestId('autocron-cwd').fill('/here/work')
    await page.getByTestId('autocron-prompt').fill('plan the day')
    await page.getByTestId('autocron-save-run').click()
    await writeOnLoops('look at the queue')
    await answer(undefined)
    await settled()
    expect(await did()).toEqual(['run made'])
    expect(await keyboardIn()).toBe('loop-form-prompt')
    await page.getByTestId('loop-tab-autocron').click()
    await page.getByTestId('autocron-item').click()
    await settled()
    expect(await did()).toEqual(['run made'])
})
