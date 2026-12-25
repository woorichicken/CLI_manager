import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1539 — the phone's password field, after a password was sent and while the same prompt is still on the screen: one line
 * says when to type it again, and a second press on the empty field does nothing. The field stays a password field, and what was typed is nowhere on the page.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PhoneSecretInput } from '@r/phone/PhoneSecretInput'

const sent: string[] = []
Object.assign(window, { sent, goes: true })
function Page() {
    const [prompt, setPrompt] = useState('Password:')
    const [connected, setConnected] = useState(true)
    Object.assign(window, { setPrompt, setConnected })
    // as PhoneTerminal draws it: the prompt on the cursor's row, or no field
    return prompt === null ? null : <PhoneSecretInput key={prompt} prompt={prompt} connected={connected} onSend={(value) => { if (window.goes) sent.push(value); return window.goes }} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Shown = Window & { sent: string[]; goes: boolean; setPrompt(prompt: string | null): void; setConnected(on: boolean): void }
const TYPED = 'made-up words'
const LINE = 'Type it again only if the terminal asks.'
const EMPTY = 'Enter a single-line password or PIN.'
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => { await view.page.reload() })
test.afterAll(async () => view.close())

const field = () => view.page.getByTestId('phone-terminal-secret')
const line = () => view.page.getByText(LINE)
const send = async (words: string): Promise<void> => {
    await field().fill(words)
    await view.page.getByTestId('phone-terminal-secret-send').click()
}
const sent = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Shown).sent)

test('T1539 the line is there once it was sent, not before', async () => {
    await expect(line()).toHaveCount(0)
    await field().fill(TYPED)
    await expect(line()).toHaveCount(0)
    await send(TYPED)
    await expect(view.page.getByTestId('phone-terminal-secret-sent')).toHaveText(LINE)
    expect(await sent()).toEqual([TYPED])

    await expect(field()).toHaveAttribute('type', 'password')
    await expect(field()).toHaveValue('')
    expect(await view.page.content()).not.toContain(TYPED)
})

test('T1539 nothing was sent: no such line, also after one that was', async () => {
    await send('')
    await expect(view.page.getByText(EMPTY)).toBeVisible()
    await expect(line()).toHaveCount(0)

    await send(TYPED)
    await expect(line()).toBeVisible()
    await view.page.evaluate(() => { (window as unknown as Shown).goes = false })
    await send(TYPED)
    await expect(view.page.getByText(/^Not sent/)).toBeVisible()
    await expect(line()).toHaveCount(0)
})

test('T1539 a second press right after, on the empty field: nothing more is sent, and nothing is said to be wrong', async () => {
    await send(TYPED)
    await expect(line()).toBeVisible()
    await view.page.getByTestId('phone-terminal-secret-send').click()
    await field().press('Enter')
    await expect(view.page.getByText(EMPTY)).toHaveCount(0)
    await expect(line()).toBeVisible()
    expect(await sent()).toEqual([TYPED])

    // the line is gone: an empty field is told of again
    await view.page.evaluate(() => (window as unknown as Shown).setPrompt("bob@hostb's password:"))
    await expect(line()).toHaveCount(0)
    await view.page.getByTestId('phone-terminal-secret-send').click()
    await expect(view.page.getByText(EMPTY)).toBeVisible()
    expect(await sent()).toEqual([TYPED])
})

test('T1539 asked again in the same words, seen as a new prompt: the line is gone, and an empty press is told of', async () => {
    await send(TYPED)
    await expect(line()).toBeVisible()
    // «Sorry, try again.» was on the cursor's row in between
    await view.page.evaluate(() => (window as unknown as Shown).setPrompt(null))
    await expect(field()).toHaveCount(0)
    await view.page.evaluate(() => (window as unknown as Shown).setPrompt('Password:'))
    await expect(field()).toBeVisible()
    await expect(line()).toHaveCount(0)
    await view.page.getByTestId('phone-terminal-secret-send').click()
    await expect(view.page.getByText(EMPTY)).toBeVisible()
})

test('T1539 asked again in the same words, all in one write: it cannot be told apart, the line stays and what is typed goes', async () => {
    await send(TYPED)
    await expect(line()).toBeVisible()
    await view.page.evaluate(() => {
        const page = window as unknown as Shown
        page.setPrompt(null)
        page.setPrompt('Password:')
    })
    await view.page.getByTestId('phone-terminal-secret-send').click()
    await expect(line()).toBeVisible()
    await expect(view.page.getByText(EMPTY)).toHaveCount(0)
    expect(await sent()).toEqual([TYPED])

    await send('another try')
    await expect.poll(sent).toEqual([TYPED, 'another try'])
})

test('T1539 it goes with its prompt, and with the connection', async () => {
    await send(TYPED)
    await expect(line()).toBeVisible()
    await view.page.evaluate(() => (window as unknown as Shown).setPrompt("bob@hostb's password:"))
    await expect(line()).toHaveCount(0)

    await send(TYPED)
    await expect(line()).toBeVisible()
    await view.page.evaluate(() => (window as unknown as Shown).setConnected(false))
    await expect(line()).toHaveCount(0)
})
