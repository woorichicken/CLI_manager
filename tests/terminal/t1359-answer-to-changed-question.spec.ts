import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1359 — An answer typed for one question is not sent as the answer to the question that took its place while it was
 * typed: the box says the question changed and keeps the words, and the next Enter sends them. A key held down or a
 * double-click is one press: it does not go on to answer the new question.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ItemAskBox } from '@r/components/Checklists/ItemAskBox'

const sent: unknown[] = []
let refuse = false
Object.assign(window, { sent, refuse: (on: boolean) => { refuse = on } })
function Page() {
    const [ask, setAsk] = useState({ id: 'q1', text: 'Delete the old build?', replies: ['Yes'], at: 1 })
    Object.assign(window, { next: () => setAsk({ id: 'q2', text: 'Release to everyone?', replies: ['Yes'], at: 2 }) })
    const onAnswer = async (text: string) => {
        if (refuse) return { ok: false as const, message: 'Not now' }
        sent.push([ask.id, text])
        return { ok: true as const }
    }
    return <ItemAskBox checklistId="c" itemId="i" ask={ask as never} onAnswer={onAnswer} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Probe = { sent: Array<[string, string]>; next: () => void; refuse: (on: boolean) => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.getByText('Delete the old build?')).toBeVisible()
})
test.afterAll(async () => view.close())

const sent = (): Promise<Array<[string, string]>> => view.page.evaluate(() => (window as unknown as Probe).sent)
const nextQuestion = async (): Promise<void> => {
    await view.page.evaluate(() => (window as unknown as Probe).next())
    await expect(view.page.getByText('Release to everyone?')).toBeVisible()
}
const box = () => view.page.getByTestId('checklist-item-answer-input')
const sendButton = () => view.page.getByTestId('checklist-item-answer-send')

test('words typed for the question before wait for a second Enter', async () => {
    await box().fill('yes, go on')
    await nextQuestion()
    await box().press('Enter')
    await view.page.waitForTimeout(200)
    expect(await sent()).toEqual([])
    await expect(view.page.getByText(/question changed/i)).toBeVisible()
    await expect(box()).toHaveValue('yes, go on')
    await box().press('Enter')
    await expect.poll(sent).toEqual([['q2', 'yes, go on']])
    await expect(box()).toHaveValue('')
})

/** Down again before it came up: the browser reports the later ones as repeats, as of a key held. */
const holdEnter = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) await view.page.keyboard.down('Enter')
    await view.page.keyboard.up('Enter')
}
const longPresses: Array<[string, () => Promise<void>]> = [
    ['Enter held down in the box', async () => { await box().focus(); await holdEnter() }],
    ['Enter held down on the send button', async () => { await sendButton().focus(); await holdEnter() }],
    ['a double-click on the send button', () => sendButton().dblclick()]
]
for (const [how, act] of longPresses) {
    test(`${how} says the question changed once and sends nothing; the next press sends`, async () => {
        await box().fill('yes, go on')
        await nextQuestion()
        await act()
        await view.page.waitForTimeout(200)
        expect(await sent()).toEqual([])
        await expect(view.page.getByText(/question changed/i)).toBeVisible()
        await expect(box()).toHaveValue('yes, go on')
        await box().press('Enter')
        await expect.poll(sent).toEqual([['q2', 'yes, go on']])
    })
}

test('Enter held down on an answer to the question on screen sends it once', async () => {
    await box().fill('yes')
    await holdEnter()
    await expect.poll(sent).toEqual([['q1', 'yes']])
    await expect(box()).toHaveValue('')
})

test('an answer typed after the question changed goes at once', async () => {
    await nextQuestion()
    await box().fill('not yet')
    await box().press('Enter')
    await expect.poll(sent).toEqual([['q2', 'not yet']])
})

test('after the words were cleared the next ones are for the question on screen', async () => {
    await box().fill('yes')
    await nextQuestion()
    await box().fill('')
    await box().fill('not yet')
    await box().press('Enter')
    await expect.poll(sent).toEqual([['q2', 'not yet']])
})

test('a refused answer is sent again by the next Enter', async () => {
    await view.page.evaluate(() => (window as unknown as Probe).refuse(true))
    await box().fill('yes')
    await box().press('Enter')
    await expect(view.page.getByText('Not now')).toBeVisible()
    await view.page.evaluate(() => (window as unknown as Probe).refuse(false))
    await box().press('Enter')
    await expect.poll(sent).toEqual([['q1', 'yes']])
})
