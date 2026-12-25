import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1373 — A new Autocron job is written for another Mac and that Mac leaves the list meanwhile (its host entry removed,
 * out of the group): Save does not make the job on this Mac, with the other's folder in it. When it is listed again, the
 * job goes to it with no folder, loop or bot of this Mac's in it.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CronForm } from '@r/components/LoopDashboard/AutocronPanel'

const did: string[] = []
const mini = { id: 'mini', name: 'Mini', hostIds: ['h'], direct: true, reachable: true, older: false, asOf: null }
let loops: [] | null = []
Object.assign(window, { did, saysNoLoops: () => { loops = null }, api: {
    listBots: async () => ({ bots: [{ name: 'mine' }], root: '' }),
    getOwnerCronChoices: async () => ({ ok: true, value: { folders: [{ path: '/mini/work', name: 'Work' }], bots: ['its-own'], loops } }),
    createCron: async (input: { cwd: string }) => { did.push('here ' + input.cwd); return { success: true, data: { ...input, id: 'new' } } },
    saveOwnerCron: async (mac: string, _id: string | null, input: { cwd: string; loopProjectId?: string }) => { did.push(mac + ' ' + (input.loopProjectId === undefined ? input.cwd : 'loop «' + input.loopProjectId + '»')); return { ok: false, message: 'no answer' } }
} })
function Page() {
    const [macs, setMacs] = useState([mini])
    Object.assign(window, { leave: () => setMacs([]), back: () => setMacs([mini]) })
    return <CronForm loopProjects={[{ id: 'here-1', name: 'A loop of this Mac' }] as never} macs={macs as never} onCancel={() => {}} onSaved={() => {}} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await view.page.getByTestId('autocron-mac').selectOption('mini')
    await view.page.getByTestId('autocron-name').fill('Morning plan')
    await view.page.getByTestId('autocron-cwd').fill('/mini/work')
    await view.page.getByTestId('autocron-prompt').fill('plan')
})
test.afterAll(async () => view.close())

const did = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as { did: string[] }).did)

test('it is asked of the Mac it was written for', async () => {
    await view.page.getByTestId('autocron-save').click()
    await expect.poll(did).toEqual(['mini /mini/work'])
})

test('with that Mac gone nothing is saved until the person picks another', async () => {
    await view.page.evaluate(() => (window as unknown as { leave: () => void }).leave())
    await view.page.getByTestId('autocron-save').click()
    await expect(view.page.getByTestId('autocron-error')).toHaveText(/not listed any more/)
    expect(await did()).toEqual([])
    // nor is an agent told to make it here
    await expect(view.page.getByTestId('autocron-for-agent')).toHaveCount(0)
    await view.page.getByTestId('autocron-mac').selectOption({ label: 'This Mac' })
    await view.page.getByTestId('autocron-cwd').fill('/here')
    await view.page.getByTestId('autocron-save').click()
    await expect.poll(did).toEqual(['here /here'])
})

test('with that Mac gone and listed again, a loop of this Mac is not sent to it', async () => {
    const picked = view.page.getByTestId('autocron-mac').locator('option:checked')
    await view.page.getByTestId('autocron-mode-attach').click()
    await expect(view.page.getByText('No loop projects yet')).toBeVisible()
    await view.page.evaluate(() => (window as unknown as { leave: () => void }).leave())
    await expect(picked).toHaveText(/not listed any more/)
    await view.page.evaluate(() => (window as unknown as { back: () => void }).back())
    await expect(picked).toHaveText('Mini')
    await view.page.getByTestId('autocron-save').click()
    await expect.poll(did).toEqual(['mini loop «»'])
})

for (const [kind, field] of [['new', 'autocron-owner-bot'], ['bot', 'autocron-bot']] as const) {
    test(`with that Mac gone, the bots to pick from are still that Mac's (${field})`, async () => {
        const bots = view.page.getByTestId(field)
        await view.page.getByTestId(`autocron-mode-${kind}`).click()
        await expect(bots.locator('option[value="its-own"]')).toHaveCount(1)
        await view.page.evaluate(() => (window as unknown as { leave: () => void }).leave())
        await view.page.waitForTimeout(200)
        await expect(bots.locator('option[value="mine"]')).toHaveCount(0)
        await expect(bots.locator('option[value="its-own"]')).toHaveCount(1)
        await view.page.getByTestId('autocron-mac').selectOption({ label: 'This Mac' })
        await expect(bots.locator('option[value="mine"]')).toHaveCount(1)
        await expect(bots.locator('option[value="its-own"]')).toHaveCount(0)
    })
}

test('with that Mac gone, the folders to pick from are still that Mac\'s', async () => {
    const theirs = view.page.getByTestId('autocron-folders').locator('option[value="/mini/work"]')
    const chooseHere = view.page.getByRole('button', { name: 'Choose folder' })
    await expect(theirs).toHaveCount(1)
    await expect(chooseHere).toHaveCount(0)
    await view.page.evaluate(() => (window as unknown as { leave: () => void }).leave())
    await view.page.waitForTimeout(200)
    await expect(chooseHere).toHaveCount(0)
    await expect(theirs).toHaveCount(1)
    await view.page.getByTestId('autocron-mac').selectOption({ label: 'This Mac' })
    await expect(chooseHere).toHaveCount(1)
    await expect(theirs).toHaveCount(0)
})

test('a Mac that did not say which loops it has is still the one spoken of once it is gone', async () => {
    const mac = view.page.getByTestId('autocron-mac')
    await view.page.evaluate(() => (window as unknown as { saysNoLoops: () => void }).saysNoLoops())
    await mac.selectOption({ label: 'This Mac' })
    await mac.selectOption('mini')
    await view.page.getByTestId('autocron-mode-attach').click()
    const said = view.page.getByText('Mini did not say which loops it has.')
    await expect(said).toBeVisible()
    await view.page.evaluate(() => (window as unknown as { leave: () => void }).leave())
    await view.page.waitForTimeout(200)
    await expect(said).toBeVisible()
})
