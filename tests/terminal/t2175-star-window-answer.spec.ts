import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2175 — The window of a star whose session is closed draws an answer as the chat does, and a person's words as they were typed. */

const WORDS = '| Item | Result |\n|---|---|\n| Tests | **41 passed** |\n\nDone.'
const ENTRY = `
import { createRoot } from 'react-dom/client'
import { StarWindow } from '@r/components/StarWindow'
import { showStarWindow } from '@r/utils/starred'

const words = ${JSON.stringify(WORDS)}
Object.assign(window, { api: { getStarText: async () => words } })
createRoot(document.getElementById('root')).render(<StarWindow />)
const star = { id: 's', agent: 'claude', conversationId: 'c', role: new URLSearchParams(location.search).get('role'), turnIndex: 1, turnTs: null, sessionId: 'x', sessionName: 'Report', workspaceName: 'Shop', starredAt: 1, preview: words, chars: words.length }
setTimeout(() => showStarWindow({ kind: 'kept', star, why: 'missing' }), 0)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const text = () => view.page.getByTestId('star-window-text')
const open = async (role: string): Promise<void> => {
    const url = new URL(view.page.url())
    url.search = `?role=${role}`
    await view.page.goto(url.href)
    await expect(text()).toBeVisible()
}

test('T2175 an answer has its table and its bold words, no marks', async () => {
    await open('assistant')
    await expect(text().locator('table')).toContainText('41 passed')
    await expect(text().locator('strong')).toHaveText('41 passed')
    await expect(text()).not.toContainText('**')
    await expect(text()).not.toContainText('|---|')
    const [table, box] = await Promise.all([text().locator('table').boundingBox(), text().boundingBox()])
    expect(table!.x - box!.x).toBeLessThan(4)
})

test('T2175 a person\'s words stay as typed', async () => {
    await open('user')
    expect(await text().innerText()).toContain('| Tests | **41 passed** |')
})
