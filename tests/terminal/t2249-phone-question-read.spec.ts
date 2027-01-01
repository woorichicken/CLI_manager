import { expect, test, type Locator } from '@playwright/test'
import path from 'node:path'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2249 — «Mark as read» on the phone: the sheet's check marks the question on the Mac, the bot's yellow count is for
 * the rest and turns grey once all are read. A device that only watches has no such button; one the Mac refused stays as
 * it was, with why. Words being written stay. `T2249_SHOTS=<dir>`, `T2249_LABEL`; `T2249_BEFORE=1` only takes screens.
 */

const ENTRY = `
import { useCallback, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@r/phone/phone-theme.css'
import '@r/phone/phone.css'
import '@r/phone/phone-work.css'
import { PhoneBotsGroup } from '@r/phone/PhoneBotsGroup'
import { PhoneBotQuestionsSheet } from '@r/phone/PhoneBotQuestionsSheet'

document.documentElement.dataset.phoneTheme = 'light'
const canAnswer = !location.search.includes('watch')
let questions: any[] = [
    { checklistId: 'c', checklistTitle: 'Poster', itemId: 'a', n: 1, text: 'Cover photo', question: 'Which photo goes first?', replies: ['Harbour', 'Market'], askedAt: 1, askId: 'q1' },
    { checklistId: 'c', checklistTitle: 'Poster', itemId: 'b', n: 2, text: 'Print day', question: 'The printer is closed on Friday. Is Thursday fine?', replies: ['Thursday', 'Next week'], askedAt: 2, askId: 'q2' }
]
const posts: any[] = []
const state = { refuses: false, silent: '', holds: false, fails: false, held: [] as (() => void)[] }
// the page's own limit, forty times sooner
const limit = AbortSignal.timeout.bind(AbortSignal)
AbortSignal.timeout = (ms) => limit(ms / 40)
let draw = () => {}
Object.assign(window, { posts, state })
window.fetch = (async (url: string, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    const never = () => new Promise<never>((_, no) => init?.signal?.addEventListener('abort', () => no(init.signal!.reason)))
    if (init?.method !== 'POST') {
        if (state.fails) return json({ error: 'error', message: 'no list' }, 500)
        const answer = json({ questions, upNext: [] })
        if (state.holds) await new Promise<void>((resolve) => state.held.push(resolve))
        return state.silent === 'GET' ? never() : answer
    }
    const body = JSON.parse(String(init.body))
    posts.push([new URL(url, 'http://phone').pathname, body])
    if (state.silent === body.itemId) return never()
    if (state.refuses) return json({ error: 'ask_changed', message: 'The question changed since you read it — read the new one first.' }, 409)
    if (body.text) {
        questions = questions.filter((one) => one.itemId !== body.itemId)
        return json({ status: 'answered' })
    }
    questions = questions.map(({ read, ...one }) => ({ ...one, ...((one.itemId === body.itemId ? body.read : read) ? { read: true } : {}) }))
    return json({ status: 'marked' })
}) as never
function Page() {
    const [open, setOpen] = useState(false)
    const [, again] = useState(0)
    draw = () => again((n) => n + 1)
    const close = useCallback(() => setOpen(false), [])
    const read = questions.filter((one) => one.read).length
    const bots = [{ name: 'scout', sessionId: null, needsYou: 2, ...(read ? { needsYouRead: read } : {}), todo: 1 }]
    return <main className="phone-root"><PhoneBotsGroup data={{ sessions: [], sessionFolders: [], bots } as any} macName="Studio" activeId={null} canDrive={canAnswer} onLead={() => {}} onOpened={() => {}} onItems={() => setOpen(true)} />
        {open && <PhoneBotQuestionsSheet bot="scout" title="scout" openedAt="needs-you" canAnswer={canAnswer} onClose={close} onAnswered={() => draw()} />}</main>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

const SHOTS = process.env.T2249_SHOTS
interface Probe { posts: unknown[][]; state: { refuses: boolean; silent: string; holds: boolean; fails: boolean; held: (() => void)[] } }
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
    await view.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(390, 700))
})
test.beforeEach(async () => load(''))
test.afterAll(async () => view?.close())

async function load(search: string): Promise<void> {
    const url = new URL(view.page.url())
    url.search = search
    await view.page.goto(url.href)
    // the phone page loads its own styles after the shared ones; here they come first
    await view.page.evaluate(() => {
        const own = Array.from(document.styleSheets).flatMap((sheet) => Array.from(sheet.cssRules)).filter((rule) => (rule as CSSStyleRule).selectorText?.includes('.phone-'))
        document.head.append(Object.assign(document.createElement('style'), { textContent: own.map((rule) => rule.cssText).join('\n') }))
    })
    await expect(needs()).toBeVisible()
}
const needs = (): Locator => view.page.getByTestId('phone-bot-needs')
const card = (id: string): Locator => view.page.locator(`[data-testid="phone-bot-question"][data-item-id="${id}"]`)
const mark = (id: string): Locator => card(id).getByTestId('phone-bot-question-read')
const posts = (): Promise<unknown[][]> => view.page.evaluate(() => (window as unknown as Probe).posts)
const colour = (): Promise<string> => needs().locator('.phone-bot-count').evaluate((el) => getComputedStyle(el).backgroundColor)
const shot = async (name: string): Promise<void> => {
    if (SHOTS) await view.page.screenshot({ path: path.join(SHOTS, `phone-390-${process.env.T2249_LABEL ?? 'after'}-${name}.png`) })
}

test('T2249 both read: one less, then grey with both still there to answer; unread again on the second press', async () => {
    await shot('list')
    await needs().click()
    await expect(card('b')).toBeVisible()
    await shot('sheet')
    if (process.env.T2249_BEFORE) return
    const yellow = await colour()
    await card('a').getByTestId('phone-bot-answer-input').fill('the harbour one')
    const before = (await card('b').boundingBox())!
    await mark('a').click()
    await expect(mark('a')).toHaveAccessibleName('Mark as unread')
    await expect(needs()).toHaveAttribute('data-count', '1')
    expect((await card('b').boundingBox())!, 'nothing moves').toEqual(before)
    await expect(card('a').getByTestId('phone-bot-answer-input')).toHaveValue('the harbour one')
    await mark('b').click()
    await expect(needs()).toHaveAttribute('data-read', 'true')
    await expect(needs()).toHaveAttribute('data-count', '2')
    expect(await colour()).not.toBe(yellow)
    await expect(view.page.getByTestId('phone-bot-reply')).toHaveCount(4)
    await shot('sheet-read')
    await mark('b').click()
    await expect(needs()).toHaveAttribute('data-count', '1')
    expect(await posts()).toEqual([['a', true], ['b', true], ['b', false]].map(([itemId, read]) => ['/api/phone/checklist-items/read', { checklistId: 'c', itemId, read, askId: itemId === 'a' ? 'q1' : 'q2' }]))
    await mark('b').click()
    await expect(needs()).toHaveAttribute('data-count', '2')
    await view.page.getByTestId('phone-bot-questions-close').click()
    await shot('list-read')
})

test('T2249 the button is a finger wide and apart from the quick replies', async () => {
    await needs().click()
    const at = (await mark('a').boundingBox())!
    expect(Math.min(at.width, at.height)).toBeGreaterThanOrEqual(44)
    for (const reply of await card('a').getByTestId('phone-bot-reply').all()) expect((await reply.boundingBox())!.y - (at.y + at.height)).toBeGreaterThanOrEqual(8)
})

test('T2249 refused, it says why and stays unread; a device that only watches has no button', async () => {
    await needs().click()
    await view.page.evaluate(() => { (window as unknown as Probe).state.refuses = true })
    await mark('a').click()
    await expect(view.page.getByTestId('phone-bot-answer-problem')).toContainText('The question changed')
    await expect(mark('a')).toHaveAccessibleName('Mark as read')
    await expect(needs()).toHaveAttribute('data-count', '2')
    await load('?watch')
    await needs().click()
    await expect(card('a')).toBeVisible()
    await expect(mark('a')).toHaveCount(0)
})

test('T2249 one that gets no answer says so and can be pressed again; the others are not held up by it', async () => {
    const silent = (what: string): Promise<void> => view.page.evaluate((value) => { (window as unknown as Probe).state.silent = value }, what)
    await needs().click()
    await silent('a')
    await mark('a').click()
    await mark('b').click()
    await expect(mark('b')).toHaveAccessibleName('Mark as unread')
    await expect(view.page.getByTestId('phone-bot-answer-problem')).toContainText('the Mac did not answer')
    await expect(mark('a')).toHaveAccessibleName('Mark as read')
    await silent('GET')
    await mark('a').click()
    await expect(mark('a'), 'the list is not read again').toHaveAccessibleName('Mark as unread')
    await mark('a').click()
    await expect(mark('a')).toHaveAccessibleName('Mark as read')
    expect((await posts()).map(([, body]) => Object.values(body as object).slice(1, 3))).toEqual([['a', true], ['b', true], ['a', true], ['a', false]])
})

test('T2249 one answered goes when the list comes, also with another marked read meanwhile, which stays read', async () => {
    const held = (): Promise<number> => view.page.evaluate(() => (window as unknown as Probe).state.held.length)
    await needs().click()
    await expect(mark('b')).toBeVisible()
    await view.page.evaluate(() => { (window as unknown as Probe).state.holds = true })
    await card('a').getByTestId('phone-bot-reply').first().click()
    await expect.poll(held).toBe(1)
    await view.page.evaluate(() => Object.assign((window as unknown as Probe).state, { holds: false, fails: true }))
    await mark('b').click()
    await expect(mark('b')).toHaveAccessibleName('Mark as unread')
    await view.page.evaluate(() => (window as unknown as Probe).state.held[0]())
    await expect(card('a')).toHaveCount(0)
    await expect(mark('b')).toHaveAccessibleName('Mark as unread')
})

test('T2249 pressed while writing, the keyboard stays in the box', async () => {
    await needs().click()
    const box = card('a').getByTestId('phone-bot-answer-input')
    await box.fill('the harbour one')
    const { x, y, width, height } = (await mark('a').boundingBox())!
    const device = await view.page.context().newCDPSession(view.page)
    await device.send('Input.synthesizeTapGesture', { x: x + width / 2, y: y + height / 2, gestureSourceType: 'touch' })
    await expect(mark('a')).toHaveAccessibleName('Mark as unread')
    await expect(box).toBeFocused()
    await mark('a').click()
    await expect(mark('a')).toHaveAccessibleName('Mark as read')
    await expect(box).toBeFocused()
    await expect(box).toHaveValue('the harbour one')
})
