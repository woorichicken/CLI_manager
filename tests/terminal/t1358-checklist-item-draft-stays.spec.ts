import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { CHECKLISTS_VIEW, pickChecklist } from './fixtures/checklists-view'

/**
 * T1358 — The line being typed under a checklist belongs to that checklist. When another one takes its place in the
 * tab (deleted by an agent, another project's session shown), the line is not added there; it waits for its own.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
${CHECKLISTS_VIEW}
const added: unknown[] = []
const list = (id: string) => ({ id, title: 'Release ' + id, client: 'app', createdAt: 1, updatedAt: 1, items: [] })
Object.assign(window, { added, api: { addChecklistItem: async (id: string, text: string) => { added.push([id, text]); return true } } })

function Page() {
    const [lists, setLists] = useState([list('a'), list('b')])
    const [index, setIndex] = useState(0)
    Object.assign(window, { remove: (id: string) => { setLists((now) => now.filter((entry) => entry.id !== id)); setIndex(0) }, show: setIndex })
    return <Checklists lists={lists} index={index} onIndex={setIndex} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Probe = { added: Array<[string, string]>; remove: (id: string) => void; show: (index: number) => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Release a')
})
test.afterAll(async () => view.close())

const added = (): Promise<Array<[string, string]>> => view.page.evaluate(() => (window as unknown as Probe).added)
const line = () => view.page.getByTestId('checklist-add-input')

test('a line typed for a checklist that is deleted is not added to the one that takes its place', async () => {
    await line().fill('only for a')
    await view.page.evaluate(() => (window as unknown as Probe).remove('a'))
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Release b')
    await line().press('Enter')
    await view.page.waitForTimeout(200)
    expect(await added()).toEqual([])
    await line().fill('for b')
    await line().press('Enter')
    await expect.poll(added).toEqual([['b', 'for b']])
    await expect(line()).toHaveValue('')
})

test('each checklist keeps the line typed under it', async () => {
    await line().fill('for a')
    await pickChecklist(view.page, 'Release b')
    await expect(line()).toHaveValue('')
    await line().fill('for b')
    await pickChecklist(view.page, 'Release a')
    await expect(line()).toHaveValue('for a')
    await line().press('Enter')
    await expect.poll(added).toEqual([['a', 'for a']])
    await expect(line()).toHaveValue('')
    await pickChecklist(view.page, 'Release b')
    await expect(line()).toHaveValue('for b')
})
