import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1361 — A document's comment whose answer was lost may be in the chat already. The sheet says so and offers the chat,
 * instead of «The Mac is not answering» beside a Send that would put it there twice.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { DocSendSheet } from '@r/phone/DocSendSheet'

const arrived: string[] = []
const opened: string[] = []
let answer: 'lost' | 'sent' | 'off' = 'lost'
Object.assign(window, { arrived, opened, answers: (next: typeof answer) => { answer = next } })
window.fetch = (async (_: string, init: RequestInit) => {
    if (answer === 'off') return new Response(JSON.stringify({ error: 'phone_off', message: 'Phone is off on the Mac.' }), { status: 403 })
    arrived.push(JSON.parse(String(init.body)).text)
    if (answer === 'lost') throw new TypeError('Load failed')
    return new Response(JSON.stringify({ status: 'sent' }), { status: 200 })
}) as never
createRoot(document.getElementById('root')!).render(
    <DocSendSheet text="[Phone comment] fix the title" target={{ id: 's1', name: 'Report', agent: 'claude' }} onCancel={() => {}} onDone={(notice) => { document.title = notice }} onOpenChat={(id) => opened.push(id)} />
)
`

type Probe = { arrived: string[]; opened: string[]; answers: (next: 'lost' | 'sent' | 'off') => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.getByTestId('phone-doc-send')).toBeEnabled()
})
test.afterAll(async () => view.close())

const list = (name: 'arrived' | 'opened'): Promise<string[]> => view.page.evaluate((key) => (window as unknown as Probe)[key], name)

test('a lost answer says the comment may have arrived and leads to the chat', async () => {
    await view.page.getByTestId('phone-doc-send').click()
    await expect(view.page.getByTestId('phone-doc-refusal')).toContainText(/may have arrived/i)
    expect(await list('arrived')).toEqual(['[Phone comment] fix the title'])
    await view.page.getByTestId('phone-doc-open-chat').click()
    expect(await list('opened')).toEqual(['s1'])
})

test('it can still be sent again by the person who looked', async () => {
    await view.page.getByTestId('phone-doc-send').click()
    await expect(view.page.getByTestId('phone-doc-refusal')).toBeVisible()
    await view.page.evaluate(() => (window as unknown as Probe).answers('sent'))
    await view.page.getByTestId('phone-doc-send').click()
    await expect.poll(() => view.page.title()).toBe('Sent to Report')
})

test('a refusal from the Mac is shown as it is', async () => {
    await view.page.evaluate(() => (window as unknown as Probe).answers('off'))
    await view.page.getByTestId('phone-doc-send').click()
    await expect(view.page.getByTestId('phone-doc-refusal')).toHaveText('Phone is off on the Mac.')
    expect(await list('arrived')).toEqual([])
})
