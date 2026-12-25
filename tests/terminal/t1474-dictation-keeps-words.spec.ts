import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1474 — while the mic listens, text the app puts back into the Chat's box (a waiting message taken back with Edit, a
 * refused one, the prompt Claude gives back after Stop) is still there after the next words, and after Esc. What was sent or
 * wiped meanwhile does not come back. The quote of a reply stays a quote: once, and never among the words.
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
    onPick() {}, onConfirmPick() {}, onCancelPick() {}, onInterrupt: async () => null, onSend: (text) => { window.sent = text; return answer() }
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
    refuse: () => refuse(),
    replyTo: (quote: string) => box.current.replyTo({ at: null, quote })
})
`

interface Page {
    draw(session: string): void
    tell(event: { type: string; text?: string }): void
    edit(text: string, session: string): void
    giveBack(text: string, session: string): void
    refuseSends(): void
    refuse(): void
    replyTo(quote: string): void
    sent?: string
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
    await show(session)
})
test.afterAll(async () => view.close())

/** Drawn and ready: the mic is there once the box has read its draft and asked whether this Mac can listen. */
const show = async (id: string): Promise<void> => {
    await view.page.evaluate((next) => (window as unknown as Page).draw(next), id)
    await expect(view.page.locator('#main [data-testid="chat-dictation"]')).toBeVisible()
}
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

const goAndComeBack = async (): Promise<void> => {
    await view.page.evaluate((id) => (window as unknown as Page).draw(id), `${session}-other`)
    await expect(box()).toHaveValue('')
    await show(session)
}
/** The next thing comes right after a phrase was heard, before the box is drawn again. */
const hearThen = (next: 'edit' | 'replyTo' | 'refuse'): Promise<void> => view.page.evaluate(([then, text, id]) => {
    const page = window as unknown as Page
    page.tell({ type: 'partial', text: 'also' })
    if (then === 'edit') page.edit(text, id)
    else if (then === 'replyTo') page.replyTo('The login page is fixed.')
    else page.refuse()
}, [next, RETURNED, session])

test('T1474 words heard just before Edit are kept', async () => {
    await listen()
    await hearThen('edit')
    await expect(box()).toHaveValue(`also\n${RETURNED}`)
    await hear('also the footer')
    await expect(box()).toHaveValue(`also the footer\n${RETURNED}`)
    await goAndComeBack()
    await expect(box()).toHaveValue(`also the footer\n${RETURNED}`)
})

test('T1474 words heard just before a quote is picked are kept', async () => {
    await listen()
    await hearThen('replyTo')
    await hear('also the footer')
    await expect(box()).toHaveValue('also the footer')
    await goAndComeBack()
    await expect(box()).toHaveValue('also the footer')
    await expect(card()).toHaveCount(1)
})

test('T1474 words heard just before a message is refused are kept', async () => {
    await view.page.evaluate(() => (window as unknown as Page).refuseSends())
    await box().fill(RETURNED)
    await box().press('Enter')
    await expect(box()).toHaveValue('')
    await listen()
    await hearThen('refuse')
    await expect(box()).toHaveValue(`${RETURNED}\n\nalso`)
    await hear('also the footer')
    await expect(box()).toHaveValue(`${RETURNED}\n\nalso the footer`)
    await goAndComeBack()
    await expect(box()).toHaveValue(`${RETURNED}\n\nalso the footer`)
})

test('T1474 words heard in the same session\'s other box just before Edit are kept', async () => {
    await view.page.locator('#beside [data-testid="chat-dictation"]').click()
    await expect(beside()).toHaveAttribute('data-dictating', 'true')
    await hearThen('edit')
    await expect(box()).toHaveValue(`also\n${RETURNED}`)
    await hear('also the footer')
    await expect(box()).toHaveValue(`also the footer\n${RETURNED}`)
})

const QUOTE = 'The login page is fixed.'
const card = () => view.page.locator('#main [data-testid="chat-reply-card"]')
const replyTo = (quote: string): Promise<void> => view.page.evaluate((words) => (window as unknown as Page).replyTo(words), quote)
const stopListening = (heard: string): Promise<void> => view.page.evaluate((text) => {
    const page = window as unknown as Page
    page.tell({ type: 'final', text })
    page.tell({ type: 'ended' })
}, heard)

test('T1474 a reply with nothing written yet: the words alone go in the box', async () => {
    await replyTo(QUOTE)
    await listen()
    await hear('and')
    await hear('and the')
    await hear('and the footer')
    await expect(box()).toHaveValue('and the footer')
    await expect(card()).toHaveCount(1)
})

test('T1474 a reply with words written: the words heard go behind them, and Esc leaves both as they were', async () => {
    await replyTo(QUOTE)
    await box().fill('Change this')
    await listen()
    await hear('and')
    await hear('and the footer')
    await expect(box()).toHaveValue('Change this and the footer')
    await box().press('Escape')
    await expect(box()).toHaveValue('Change this')
    await expect(card()).toHaveCount(1)
})

test('T1474 a reply spoken in two goes: the second goes on behind the first', async () => {
    await replyTo(QUOTE)
    await listen()
    await hear('and the', 'and the footer')
    await stopListening('and the footer')
    await expect(box()).not.toHaveAttribute('data-dictating', 'true')
    await listen()
    await hear('then')
    await hear('then the menu')
    await expect(box()).toHaveValue('and the footer then the menu')
    await expect(card()).toHaveCount(1)
})

test('T1474 a quote taken off or picked while the mic listens leaves the words', async () => {
    await replyTo(QUOTE)
    await listen()
    await hear('and')
    await view.page.locator('#main [data-testid="chat-reply-remove"]').click()
    await expect(card()).toHaveCount(0)
    await hear('and the')
    await expect(box()).toHaveValue('and the')
    await replyTo(QUOTE)
    await hear('and the footer')
    await expect(box()).toHaveValue('and the footer')
    await expect(card()).toHaveCount(1)
})

test('T1474 a spoken reply is sent with its quote once', async () => {
    await replyTo(QUOTE)
    await listen()
    await hear('and the')
    await hear('and the footer')
    await stopListening('and the footer')
    await expect(box()).not.toHaveAttribute('data-dictating', 'true')
    await box().press('Enter')
    await expect(box()).toHaveValue('')
    expect(await view.page.evaluate(() => (window as unknown as Page).sent)).toBe(`[Reply] To your answer:\n> ${QUOTE}\n\nand the footer`)
})

test('T1474 words written to look like a quote stay in the box', async () => {
    const written = `[Reply] To your answer:\n> ${QUOTE}\n\nWhat is this?`
    await box().fill(written)
    await listen()
    await hear('and')
    await hear('and that')
    await expect(box()).toHaveValue(`${written} and that`)
    await box().press('Escape')
    await expect(box()).toHaveValue(written)
})
