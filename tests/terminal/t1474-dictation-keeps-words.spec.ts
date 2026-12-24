import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1474 — while the mic listens, text the app puts back into the Chat's box (a waiting message taken back with Edit, a
 * refused one, the prompt Claude gives back after Stop) is still there after the next words, and after Esc. What was sent or
 * wiped meanwhile does not come back.
 */

const ENTRY = `
import { createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { Composer } from '@r/components/ChatView/Composer'
import { readDraft, replaceDraft } from '@r/components/ChatView/draftStore'

const listeners = new Set()
const dictation = {
    status: async () => ({ available: true, reason: null, locale: 'en_US', speech: 'authorized', mic: 'authorized' }),
    start: async () => ({ status: 'started', id: 1 }),
    stop: async () => {}, cancel: async () => {}, report: async () => {},
    onEvent: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } }
}
const transport = { listCommands: async () => [], searchFiles: async () => [], dictation }
let refuse = () => {}
let answer = async () => ({ status: 'sent' })
const box = createRef()
const common = {
    transport, agentName: 'Claude', codex: false, working: false, promptOptions: null, pendingPick: false, autoFocus: false, preferences: {},
    onPick() {}, onConfirmPick() {}, onCancelPick() {}, onInterrupt: async () => null, onSend: () => answer()
}
const root = createRoot(document.getElementById('root')!)
root.render(<i />)
Object.assign(window, {
    draw: (session: string) => root.render(<div key={session}>
        <section id="main"><Composer ref={box} sessionId={session} {...common} /></section>
        <section id="beside"><Composer sessionId={session} {...common} /></section>
    </div>),
    tell: (event) => { for (const listener of [...listeners]) listener({ id: 1, ...event }) },
    edit: (text: string, session: string) => box.current.editText(text, session),
    giveBack: (text: string, session: string) => replaceDraft(session, readDraft(session) + '\\n' + text),
    refuseSends: () => { answer = () => new Promise((resolve) => { refuse = () => resolve({ status: 'rejected', reason: 'not_submitted', message: 'It did not go in.' }) }) },
    refuse: () => refuse()
})
`

interface Page {
    draw(session: string): void
    tell(event: { type: string; text?: string }): void
    edit(text: string, session: string): void
    giveBack(text: string, session: string): void
    refuseSends(): void
    refuse(): void
}
const RETURNED = 'fix the login page first'

let view: ComponentPage
let session = ''
let count = 0
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    session = `t1474-${count++}`
    await view.page.evaluate((id) => (window as unknown as Page).draw(id), session)
})
test.afterAll(async () => view.close())

const box = () => view.page.locator('#main [data-testid="chat-composer"]')
const beside = () => view.page.locator('#beside [data-testid="chat-composer"]')
const hear = (...texts: string[]): Promise<void> => view.page.evaluate((heard) => {
    for (const text of heard) (window as unknown as Page).tell({ type: 'partial', text })
}, texts)
const listen = async (): Promise<void> => {
    await view.page.locator('#main [data-testid="chat-dictation"]').click()
    await expect(box()).toHaveAttribute('data-dictating', 'true')
    await view.page.evaluate(() => (window as unknown as Page).tell({ type: 'listening' }))
}

test('T1474 a waiting message taken back with Edit stays under the words', async () => {
    await listen()
    await hear('also')
    await view.page.evaluate(([text, id]) => (window as unknown as Page).edit(text, id), [RETURNED, session])
    await expect(box()).toHaveValue(`also\n${RETURNED}`)
    await hear('also the', 'also the footer')
    await expect(box()).toHaveValue(`also the footer\n${RETURNED}`)
})

test('T1474 a message refused after the mic was started stays above them', async () => {
    await view.page.evaluate(() => (window as unknown as Page).refuseSends())
    await box().fill(RETURNED)
    await box().press('Enter')
    await expect(box()).toHaveValue('')
    await listen()
    await hear('also')
    await expect(box()).toHaveValue('also')
    await view.page.evaluate(() => (window as unknown as Page).refuse())
    await expect(box()).toHaveValue(`${RETURNED}\n\nalso`)
    await hear('also the footer')
    await expect(box()).toHaveValue(`${RETURNED}\n\nalso the footer`)
})

test('T1474 Esc takes the words out and leaves the prompt that came back after Stop', async () => {
    await listen()
    await hear('also')
    await view.page.evaluate(([text, id]) => (window as unknown as Page).giveBack(text, id), [RETURNED, session])
    await expect(box()).toHaveValue(`also\n${RETURNED}`)
    await box().press('Escape')
    await expect(box()).not.toHaveAttribute('data-dictating', 'true')
    await expect.poll(async () => (await box().inputValue()).trim()).toBe(RETURNED)
})

test('T1474 words sent from the same session\'s other box do not come back', async () => {
    await listen()
    await hear('also the footer')
    await expect(beside()).toHaveValue('also the footer')
    await beside().press('Enter')
    await expect(box()).toHaveValue('')
    await hear('also the footer and the menu')
    await expect(box()).toHaveValue('and the menu')
    await beside().fill('')
    await expect(box()).toHaveValue('')
    await box().press('Escape')
    await expect(box()).not.toHaveAttribute('data-dictating', 'true')
    await expect(box()).toHaveValue('')
})

test('T1474 with nothing put in between, each phrase replaces the last at the cursor', async () => {
    await box().fill('Change this')
    await listen()
    await hear('and the', 'and the foot', 'and the footer')
    await expect(box()).toHaveValue('Change this and the footer')
    await box().press('Escape')
    await expect(box()).toHaveValue('Change this')
})
