import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2032 — «Waiting for you» and «Your turn» on the phone are a line each: what a press unfolds, that it sends nothing by itself, and that words outlive the fold. */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PhoneWorkPanel } from '@r/phone/PhoneWorkPanel'
import '@r/phone/phone-theme.css'
import '@r/phone/phone.css'

const calls = []
Object.assign(window, { calls, prompts: {}, answers: {} })
window.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined
    if (init?.method === 'POST') calls.push([url, body])
    const id = String(url).match(/chat[/]([^/]+)[/]conversation/)?.[1]
    const lost = new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal.reason)))
    const answer = id ? await window.prompts[id] : await Promise.race([window.answers[url], lost]) ?? { status: 'sent' }
    if (answer?.drops) throw new TypeError('Failed to fetch')
    if (answer?.cut) return new Response(new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode('{"status":"answ')); setTimeout(() => stream.error(new TypeError('network error')), 50) } }))
    if (typeof answer?.raw === 'string') return new Response(answer.raw, { status: answer.http ?? 200 })
    return new Response(JSON.stringify(id ? { prompt: answer ?? null } : answer.body ?? answer), { status: answer?.http ?? 200 })
}
function Page() {
    const [state, setState] = useState({ data: null, role: 'drive' })
    window.show = (data) => setState((before) => ({ ...before, data }))
    return <main className="phone-shell" style={{ position: 'fixed', inset: 0, display: 'flex' }}><PhoneWorkPanel data={state.data} role={state.role} onClose={() => {}} onOpen={(s) => calls.push(['open', s.id])} onOpenBotSession={() => {}} onChanged={() => {}} /></main>
}
createRoot(document.getElementById('root')).render(<Page />)
`

type Shown = Window & { calls: unknown[][]; prompts: Record<string, unknown>; answers: Record<string, unknown>; show(data: object): void }

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
})
test.afterAll(async () => view.close())

const at = (id: string) => view.page.getByTestId(id)
const show = (data: object): Promise<void> => view.page.evaluate((d) => (window as unknown as Shown).show(d), data)
const answer = (url: string, value: unknown): Promise<void> => view.page.evaluate(([u, v]) => { (window as unknown as Shown).answers[u as string] = v }, [url, value])
/** A press as a person makes it: once the row has stood still (usePressGuard). */
const press = async (id: string): Promise<void> => {
    await view.page.waitForTimeout(550)
    await at(id).click()
}
const calls = (): Promise<unknown[][]> => view.page.evaluate(() => (window as unknown as Shown).calls)

const session = (id: string, state: string, more: object = {}) => ({ id, name: id, workspaceId: 'w', workspaceName: 'Shop', agent: 'claude', state, ...more })
const SEND = '/api/phone/chat/plan/send'
const DONE = '/api/phone/work/done'
const turn = (time: number, target: string | null = 'first', text = `Answer ${time}.`) => ({ kind: 'finished', key: 'finished:plan', sessionId: 'plan', at: time, text, ...(target ? { target } : {}) })
const data = (turns: object[], more: object = {}): object => ({ worksHere: true, sessionFolders: [], sessions: [session('plan', 'done')], work: { turns, finished: [], checking: 0, otherBots: [] }, ...more })

const prompt = (name: string, more: object = {}) => ({ kind: 'question', question: `${name} question?`, context: [`${name} context`], answerable: true, dialog: name, signature: `sig-${name}`, options: [{ index: 0, number: 1, label: `${name} yes` }, { index: 1, number: 2, label: 'No' }], ...more })
const ANSWER = '/api/phone/chat/ship/answer'
const CUSTOM = { index: 2, number: 3, label: 'Type something', custom: true }
const asks = (name: string, more: object = {}) => prompt(name, { options: [...prompt(name).options, CUSTOM], ...more })
const reads = (id: string, menu: unknown): Promise<void> => view.page.evaluate(([session, p]) => { (window as unknown as Shown).prompts[session as string] = p }, [id, menu])
const ship = (question: string) => session('ship', 'waiting', { question })
const openLines = () => view.page.locator('[data-testid="phone-board-list"] [aria-expanded="true"]')

test('T2032 a question and a turn are one line each, with no box; a press unfolds one at a time and sends nothing', async () => {
    await reads('ship', asks('Asked'))
    await show(data([turn(100)], { sessions: [session('plan', 'done'), ship('Listed question?')] }))
    const [question, answered] = [at('phone-work-question'), at('phone-work-turn')]
    for (const line of [question, answered]) {
        expect((await line.boundingBox())!.height).toBeLessThanOrEqual(46)
        expect(await line.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).borderLeftWidth])).toEqual(['rgba(0, 0, 0, 0)', '0px'])
    }
    const left = (line: typeof question) => line.locator('.phone-row-name').evaluate((el) => el.getBoundingClientRect().left)
    expect(await left(question)).toBe(await left(answered))
    await expect(at('phone-row-answers')).toHaveCount(0)
    await expect(at('phone-work-reply-input')).toHaveCount(0)

    await at('phone-work-question-open').dblclick()
    await expect(openLines()).toHaveCount(0)
    await at('phone-work-question-open').click()
    await expect(at('phone-work-question-open')).toHaveAttribute('aria-expanded', 'true')
    await expect(at('phone-work-question-text')).toHaveText('Asked question?')
    await expect(at('phone-row-answer')).toHaveCount(2)
    await at('phone-work-turn-open').click()
    await expect(openLines()).toHaveCount(1)
    await expect(at('phone-work-reply-input')).toBeVisible()
    await expect(at('phone-work-reply-input'), 'no keyboard over what was to be read').not.toBeFocused()
    await expect(at('phone-row-answers')).toHaveCount(0)
    expect(await calls()).toEqual([])
})

test('T2032 each option has a row of its own, tall enough for a finger, with all of its words', async () => {
    const long = 'Move the reports first and leave the invoices for Monday, when somebody from accounting can watch it happen'
    await reads('ship', asks('Asked', { question: `${'A very long question that goes on. '.repeat(14)}Now?`, options: [{ index: 0, number: 1, label: long }, { index: 1, number: 2, label: 'No' }, CUSTOM] }))
    await show(data([], { sessions: [ship('Listed question?')] }))
    await at('phone-work-question-open').click()
    const options = at('phone-row-answer')
    await expect(options).toHaveCount(2)
    const boxes = await options.evaluateAll((all) => all.map((el) => ({ top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom, height: el.getBoundingClientRect().height, isCut: el.scrollHeight > el.clientHeight + 1 })))
    expect(boxes[1].top).toBeGreaterThanOrEqual(boxes[0].bottom)
    for (const box of boxes) {
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(box.isCut).toBe(false)
    }
    expect(await at('phone-work-question-text').evaluate((el) => el.scrollHeight > el.clientHeight + 1)).toBe(false)
})

test('T2032 the line pressed stays under the finger when a tall one above it folds', async () => {
    await view.page.setViewportSize({ width: 390, height: 620 })
    await reads('ship', asks('Asked', { question: 'A long question that goes on. '.repeat(20) }))
    await show(data([turn(100, 'first', 'Answer. '.repeat(60))], { sessions: [session('plan', 'done'), ship('Listed question?'), ...Array.from({ length: 12 }, (_, i) => session(`idle-${i}`, 'idle'))] }))
    await at('phone-work-question-open').click()
    await expect(at('phone-row-answer')).toHaveCount(2)
    const line = at('phone-work-turn-open')
    await line.scrollIntoViewIfNeeded()
    const before = (await line.boundingBox())!.y
    await line.click()
    await expect(at('phone-work-reply-input')).toBeInViewport({ ratio: 1 })
    await view.page.waitForTimeout(200)
    const after = (await line.boundingBox())!.y
    const top = (await at('phone-board-list').boundingBox())!.y
    expect(after).toBeGreaterThanOrEqual(top)
    expect(after).toBeLessThanOrEqual(before + 1)
})

test('T2032 words outlive the fold, each with its own question or turn', async () => {
    await reads('ship', asks('Asked'))
    await show(data([turn(100)], { sessions: [session('plan', 'done'), ship('Listed question?')] }))
    await at('phone-work-question-open').click()
    await at('phone-work-own-input').fill('Both')
    await at('phone-work-turn-open').click()
    await at('phone-work-reply-input').fill('Friday')
    await expect(at('phone-work-question').getByTestId('phone-work-draft')).toBeVisible()
    await at('phone-work-turn-open').click()
    await expect(at('phone-work-turn').getByTestId('phone-work-draft')).toBeVisible()
    await at('phone-work-question-open').click()
    await expect(at('phone-work-own-input')).toHaveValue('Both')
    await at('phone-work-turn-open').click()
    await expect(at('phone-work-reply-input')).toHaveValue('Friday')
    expect(await calls()).toEqual([])
})

test('T2032 another question takes the options of the one before with it, before it is read itself', async () => {
    await reads('ship', asks('First'))
    await show(data([], { sessions: [ship('First listed?')] }))
    await at('phone-work-question-open').click()
    await expect(at('phone-row-answer').first()).toHaveText('1. First yes')
    await view.page.evaluate(() => { (window as unknown as Shown).prompts.ship = new Promise((resolve) => { (window as unknown as { read: (p: unknown) => void }).read = resolve }) })
    await show(data([], { sessions: [ship('Second listed?')] }))
    await expect(at('phone-work-question-text')).toHaveText('Second listed?')
    await expect(at('phone-row-answer')).toHaveCount(0)
    await view.page.evaluate((p) => (window as unknown as { read: (p: unknown) => void }).read(p), asks('Second'))
    await expect(at('phone-row-answer').first()).toHaveText('1. Second yes')
    await expect(at('phone-work-question')).not.toContainText('First')

    // gone, and a later one of that session: folded again
    await show(data([], { sessions: [session('ship', 'working')] }))
    await expect(at('phone-work-question')).toHaveCount(0)
    await reads('ship', asks('Third'))
    await show(data([], { sessions: [ship('Third listed?')] }))
    await expect(at('phone-work-question-open')).toHaveAttribute('aria-expanded', 'false')
    expect(await calls()).toEqual([])
})

test('T2032 an answer refused while its line is folded is said there', async () => {
    await reads('ship', asks('Asked'))
    await show(data([], { sessions: [ship('Listed question?')] }))
    await at('phone-work-question-open').click()
    await view.page.evaluate((url) => { (window as unknown as Shown).answers[url] = new Promise((resolve) => { (window as unknown as { refuse: () => void }).refuse = () => resolve({ status: 'rejected', reason: 'prompt_changed', message: '' }) }) }, ANSWER)
    await view.page.waitForTimeout(550)
    await at('phone-row-answer').first().click()
    await at('phone-work-question-open').click()
    await view.page.evaluate(() => (window as unknown as { refuse: () => void }).refuse())
    await expect(at('phone-work-question').getByRole('alert')).toContainText('The question changed on the Mac')
    expect(await calls()).toEqual([[ANSWER, { answer: { signature: 'sig-Asked', optionIndex: 0 } }]])
})

for (const [name, more] of [['with several to pick', { multi: true }], ['with nothing to pick', { options: [] }]] as const) {
    test(`T2032 a question ${name} is read here and answered in its session`, async () => {
        await reads('ship', prompt('Asked', more))
        await show(data([], { sessions: [ship('Listed question?')] }))
        await at('phone-work-question-open').click()
        await expect(at('phone-work-question-text')).toHaveText('Asked question?')
        await expect(at('phone-work-question')).toContainText('Asked context')
        await expect(at('phone-row-answer')).toHaveCount(0)
        await at('phone-work-open-to-answer').click()
        expect(await calls()).toEqual([['open', 'ship']])
    })
}

test('T2032 by keyboard: the line folds, Done is its own stop with a name, and Done is on the folded line', async () => {
    await show(data([turn(100)]))
    const line = view.page.getByRole('button', { name: /plan.*Answer 100/ })
    await line.focus()
    await view.page.keyboard.press('Enter')
    await expect(at('phone-work-turn-open')).toHaveAttribute('aria-expanded', 'true')
    await expect(view.page.locator(`[id="${await at('phone-work-turn-open').getAttribute('aria-controls')}"]`)).toContainText('Answer 100.')
    await view.page.keyboard.press('Space')
    await expect(at('phone-work-turn-open')).toHaveAttribute('aria-expanded', 'false')
    await view.page.keyboard.press('Tab')
    const done = view.page.getByRole('button', { name: 'Done: plan' })
    await expect(done).toBeFocused()
    const box = (await done.boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
    await view.page.keyboard.press('Enter')
    await expect.poll(calls).toEqual([[DONE, { turns: [{ id: 'plan', at: 100 }] }]])
})

/** Where an element is now, to press there whatever comes up in its place. */
const spotOf = async (id: string, nth = 0): Promise<{ x: number; y: number }> => {
    const box = (await at(id).nth(nth).boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
const DONE_OF = (id: string, time: number) => [[DONE, { turns: [{ id, at: time }] }]]
const TURNS = [turn(100), { ...turn(200), key: 'finished:other', sessionId: 'other' }]
const TWO = { sessions: [session('plan', 'done'), session('other', 'done')] }

test('T2032 Done pressed where another row has just come up checks nothing off; a moment later it does', async () => {
    await show(data(TURNS, TWO))
    const spot = await spotOf('phone-work-done')
    await view.page.waitForTimeout(550)
    await show(data(TURNS.slice(1), TWO))
    await expect(at('phone-work-turn')).toHaveCount(1)
    await view.page.mouse.click(spot.x, spot.y)
    expect(await calls()).toEqual([])
    await view.page.waitForTimeout(550)
    await view.page.mouse.click(spot.x, spot.y)
    await expect.poll(calls).toEqual(DONE_OF('other', 200))
})

test('T2032 Done held while its row becomes the next turn checks nothing off', async () => {
    await show(data([turn(100)]))
    const spot = await spotOf('phone-work-done')
    await view.page.waitForTimeout(550)
    await view.page.mouse.move(spot.x, spot.y)
    await view.page.mouse.down()
    await show(data([turn(200)]))
    await view.page.waitForTimeout(600)
    await view.page.mouse.up()
    await view.page.waitForTimeout(100)
    expect(await calls()).toEqual([])
})

test('T2032 a row that only got longer, or was scrolled to, is pressed at once', async () => {
    await view.page.setViewportSize({ width: 390, height: 300 })
    await show(data(TURNS, TWO))
    await at('phone-work-turn-open').nth(1).click()
    await view.page.waitForTimeout(550)
    await at('phone-work-reply-input').fill('One\nTwo\nThree')
    await at('phone-board-list').evaluate((list) => list.scrollBy(0, 30))
    await at('phone-work-reply-send').click()
    await expect.poll(calls).toEqual([['/api/phone/chat/other/send', { sendId: expect.any(String), text: 'One\nTwo\nThree', draftTarget: 'first' }], ...DONE_OF('other', 200)])
})

test('T2032 the second press of a double tap does not answer the question that came up in between; the keyboard is not held up', async () => {
    await reads('ship', asks('First'))
    await show(data([], { sessions: [ship('First listed?')] }))
    await at('phone-work-question-open').click()
    await expect(at('phone-row-answer')).toHaveCount(2)
    await view.page.waitForTimeout(550)
    const spot = await spotOf('phone-row-answer')
    await answer(ANSWER, { status: 'answered' })
    await view.page.mouse.click(spot.x, spot.y)
    await expect(at('phone-row-answer-sent')).toBeVisible()
    await reads('ship', asks('Second'))
    await show(data([], { sessions: [ship('First listed?')] }))
    await expect(at('phone-row-answer').first()).toHaveText('1. Second yes')
    await view.page.mouse.move(spot.x, spot.y)
    await view.page.mouse.down({ clickCount: 2 })
    await view.page.mouse.up({ clickCount: 2 })
    await view.page.waitForTimeout(700)
    await view.page.mouse.down({ clickCount: 2 })
    await view.page.mouse.up({ clickCount: 2 })
    expect(await calls()).toHaveLength(1)
    await at('phone-row-answer').first().focus()
    await view.page.keyboard.press('Enter')
    await expect.poll(async () => (await calls())[1]).toEqual([ANSWER, { answer: { signature: 'sig-Second', optionIndex: 0 } }])
})

test('T2032 a question that went and came back with the same words is another one to the words being written', async () => {
    const asked = [ship('Listed question?')]
    await reads('ship', asks('Asked'))
    await show(data([], { sessions: asked }))
    await at('phone-work-question-open').click()
    await at('phone-work-own-input').fill('Both')
    await expect(at('phone-work-own-send')).toBeEnabled()
    await reads('ship', null)
    await show(data([], { sessions: [...asked] }))
    await expect(at('phone-row-answer')).toHaveCount(0)
    await reads('ship', asks('Asked'))
    await show(data([], { sessions: [ship('Listed question?')] }))
    await expect(at('phone-row-answer')).toHaveCount(2)
    await expect(at('phone-work-own-input')).toHaveValue('Both')
    await expect(at('phone-work-own-send')).toHaveCount(0)
    await view.page.locator('.phone-work-reply form').evaluate((form: HTMLFormElement) => form.requestSubmit())
    expect(await calls()).toEqual([])
    await answer(ANSWER, { status: 'answered' })
    await press('phone-work-own-use')
    await press('phone-work-own-send')
    await expect.poll(calls).toEqual([[ANSWER, { answer: { signature: 'sig-Asked', customText: 'Both' } }]])
})

test('T2032 a failed turn\'s words are not the next failure\'s, also when it comes with nothing in between', async () => {
    const failed = (time: number, text: string) => ({ ...turn(time), kind: 'error', key: 'error:plan', text })
    await show(data([failed(100, 'Run the first again?')]))
    await at('phone-work-turn-open').click()
    await at('phone-work-reply-input').fill('Yes')
    await show(data([failed(200, 'Cancel the second?')]))
    await expect(at('phone-work-words')).toHaveText('Cancel the second?')
    await view.page.waitForTimeout(550)
    await view.page.locator('.phone-work-reply form').evaluate((form: HTMLFormElement) => form.requestSubmit())
    await view.page.waitForTimeout(100)
    expect(await calls()).toEqual([])
    await expect(at('phone-work-reply-input')).toHaveValue('Yes')
    await expect(at('phone-work-reply-use')).toBeVisible()
})

/** The answer to `url` waits until `settle` says what it is. */
const hold = (url: string): Promise<void> => view.page.evaluate((u) => {
    (window as unknown as Shown).answers[u] = new Promise((resolve) => { (window as unknown as { settle: (v: unknown) => void }).settle = resolve })
}, url)
const settle = (value: unknown): Promise<void> => view.page.evaluate((v) => (window as unknown as { settle: (v: unknown) => void }).settle(v), value)
const pickFirst = async (): Promise<void> => {
    await expect(at('phone-row-answer')).toHaveCount(2)
    await view.page.waitForTimeout(550)
    await at('phone-row-answer').first().click()
}

test('T2032 nothing can be written while an option is on its way, so its success takes no words along', async () => {
    await reads('ship', asks('Asked'))
    await show(data([], { sessions: [ship('Listed question?')] }))
    await at('phone-work-question-open').click()
    await hold(ANSWER)
    await pickFirst()
    await at('phone-work-own-input').focus()
    await view.page.keyboard.type('Wait')
    await expect(at('phone-work-own-input')).toHaveValue('')
    await settle({ status: 'rejected', reason: 'not_running', message: 'Not now.' })
    await expect(at('phone-row-answer-refused')).toHaveText('Not now.')
    await view.page.keyboard.type('Wait')
    await expect(at('phone-work-own-input')).toHaveValue('Wait')
})

test('T2032 a row drawn again finds its answer still on the way, and hears what became of it', async () => {
    await reads('ship', asks('Asked'))
    const world = data([], { sessions: [ship('Listed question?'), session('other', 'idle')] })
    await show(world)
    await at('phone-work-question-open').click()
    await hold(ANSWER)
    await pickFirst()
    await at('phone-work-find').click()
    await at('phone-work-find-input').fill('other')
    await expect(at('phone-work-question')).toHaveCount(0)
    await at('phone-work-find-input').fill('')
    await at('phone-work-question-open').click()
    await expect(at('phone-row-answer')).toHaveCount(2)
    for (const option of await at('phone-row-answer').all()) await expect(option).toBeDisabled()
    await view.page.waitForTimeout(550)
    await at('phone-row-answer').last().click({ force: true })
    expect(await calls()).toHaveLength(1)
    await settle({ status: 'answered' })
    await expect(at('phone-row-answer-sent')).toBeVisible()
    expect(await calls()).toHaveLength(1)
})

test('T2032 a refusal that comes when the list has another question is not said of that one', async () => {
    await reads('ship', asks('First'))
    await show(data([], { sessions: [ship('First question?')] }))
    await at('phone-work-question-open').click()
    await hold(ANSWER)
    await pickFirst()
    await reads('ship', asks('Second'))
    await show(data([], { sessions: [ship('Second question?')] }))
    await expect(at('phone-row-answer').first()).toHaveText('1. Second yes')
    await settle({ status: 'rejected', reason: 'not_running', message: 'Not now.' })
    await expect(at('phone-row-answer').first()).toBeEnabled()
    await expect(at('phone-work-question')).not.toContainText('Not now.')
})

test('T2032 the keyboard on an option of one question is not on the next one\'s', async () => {
    await reads('ship', asks('First'))
    await show(data([], { sessions: [ship('Listed question?')] }))
    await at('phone-work-question-open').click()
    await at('phone-row-answer').first().focus()
    await show(data([], { sessions: [ship('Listed question?')] }))
    await view.page.waitForTimeout(100)
    await expect(at('phone-row-answer').first()).toBeFocused()
    await reads('ship', asks('Second'))
    await show(data([], { sessions: [ship('Listed question?')] }))
    await expect(at('phone-row-answer').first()).toHaveText('1. Second yes')
    await view.page.keyboard.press('Enter')
    await view.page.waitForTimeout(100)
    expect(await calls()).toEqual([])
    await expect(at('phone-row-answer').first()).not.toBeFocused()
})

/** The time limit of a write, kept in `waits` and over in a moment. */
const shortWaits = (): Promise<void> => view.page.evaluate(() => {
        const page = window as unknown as { waits: number[] }
        page.waits = []
        AbortSignal.timeout = (ms) => {
            page.waits.push(ms)
            const controller = new AbortController()
            setTimeout(() => controller.abort(new DOMException('late', 'TimeoutError')), 400)
            return controller.signal
        }
    })
const UNSURE = 'The Mac did not say whether it took your last answer. Look at the chat before you answer again.'

test('T2032 an answer the Mac never gives lets go of the question after a while, and says to look first', async () => {
    await reads('ship', asks('Asked'))
    await show(data([], { sessions: [ship('Listed question?')] }))
    await at('phone-work-question-open').click()
    await shortWaits()
    await hold(ANSWER)
    await pickFirst()
    await expect(at('phone-row-answer').first()).toBeDisabled()
    await expect(at('phone-row-answer-refused')).toHaveText(UNSURE)
    expect(await view.page.evaluate(() => (window as unknown as { waits: number[] }).waits)).toEqual([20_000])
    await expect(at('phone-row-answer').first()).toBeEnabled()
    await answer(ANSWER, { status: 'answered' })
    await pickFirst()
    await expect(at('phone-row-answer-sent')).toBeVisible()
    expect(await calls()).toHaveLength(2)
})

for (const [name, id] of [['Done', 'phone-work-done'], ['Send', 'phone-work-reply-send'], ['«Use it here»', 'phone-work-reply-use']]) {
    test(`T2032 the keyboard on ${name} of one turn is not on the next one's`, async () => {
        await show(data([turn(100)]))
        await at('phone-work-turn-open').click()
        await at('phone-work-reply-input').fill('Yes')
        if (id === 'phone-work-reply-use') await show(data([turn(200)]))
        await at(id).focus()
        await expect(at(id)).toBeFocused()
        await show(data([turn(300)]))
        await expect(at('phone-work-words')).toHaveText('Answer 300.')
        await view.page.keyboard.press('Enter')
        await view.page.waitForTimeout(100)
        expect(await calls()).toEqual([])
        await expect(at('phone-work-reply-use')).toBeVisible()
        await expect(at('phone-work-reply-send')).toHaveCount(0)
    })
}

/** Everything a POST may come to, and what is said of it; null: it was taken. */
const COMES_TO = (taken: object, unsure: string): Array<[string, unknown, string | null]> => [
    ['200 with no body', { raw: '' }, unsure],
    ['200 cut short', { cut: true }, unsure],
    ['200 that is null', { raw: 'null' }, unsure],
    ['200 of a page', { raw: '<html>Sign in</html>' }, unsure],
    ['200 with no status', { body: { ok: true } }, unsure],
    ['200 with a status of its own', { body: { status: 'later' } }, unsure],
    ['200 refused without a word', { body: { status: 'rejected' } }, unsure],
    ['200 refused', { body: { status: 'rejected', reason: 'not_running', message: 'Not now.' } }, 'Not now.'],
    ['4xx', { http: 403, body: { error: 'view_only', message: 'Only watching.' } }, 'Only watching.'],
    ['5xx', { http: 502, raw: 'Bad gateway' }, unsure],
    ['5xx in the shape of a success', { http: 502, body: taken }, unsure],
    ['no connection', { drops: true }, unsure],
    ['no answer', 'never', unsure],
    ['a browser that fails at the time limit', 'limit fails', unsure],
    ['a browser with no time limit', 'no limit', 'Not now.'],
    ['200', taken, null]
]
const comeTo = async (url: string, value: unknown): Promise<void> => {
    if (value === 'never') return hold(url)
    if (value !== 'no limit' && value !== 'limit fails') return answer(url, value)
    await view.page.evaluate((fails) => Object.assign(AbortSignal, { timeout: fails ? () => { throw new Error('no') } : undefined }), value === 'limit fails')
    return answer(url, { status: 'rejected', reason: 'not_running', message: 'Not now.' })
}

test('T2032 whatever an answer to a question comes to, the question is let go and what is known is said', async () => {
    await reads('ship', asks('Asked'))
    await show(data([], { sessions: [ship('Listed question?')] }))
    await at('phone-work-question-open').click()
    await shortWaits()
    for (const [name, value, said] of COMES_TO({ status: 'answered' }, UNSURE)) {
        await comeTo(ANSWER, value)
        await pickFirst()
        if (said === null) await expect(at('phone-row-answer-sent'), name).toBeVisible()
        else {
            await expect(at('phone-row-answer-refused'), name).toHaveText(said)
            await expect(at('phone-row-answer').first(), name).toBeEnabled()
        }
    }
    expect(await calls()).toHaveLength(COMES_TO({}, '').length - 1)
})

test('T2032 whatever a reply or a Done comes to, its buttons come back, and only words that were taken go', async () => {
    await show(data([turn(100)]))
    await at('phone-work-turn-open').click()
    await at('phone-work-reply-input').fill('Yes')
    await shortWaits()
    for (const [name, value, said] of COMES_TO({ status: 'sent', notice: { words: 'odd' } }, 'The Mac did not answer. Look at the chat before you send it again.')) {
        await comeTo(DONE, value)
        await press('phone-work-done')
        await expect(at('phone-work-done'), `Done: ${name}`).toBeEnabled()
        await answer(DONE, { status: 'done' })
        await comeTo(SEND, value)
        await press('phone-work-reply-send')
        if (said === null) break
        await expect(at('phone-work-reply-problem'), name).toHaveText(said)
        await expect(at('phone-work-reply-input'), name).toHaveValue('Yes')
        await expect(at('phone-work-reply-send'), name).toBeEnabled()
    }
    await expect(at('phone-work-reply-input')).toHaveCount(0)
    await expect(at('phone-board-panel')).toContainText('Sent to plan.')
})

test('T2032 a highlight that moves on the Mac leaves the keyboard on its option, and the press goes with the new signature', async () => {
    await reads('ship', asks('Asked'))
    await show(data([], { sessions: [ship('Listed question?')] }))
    await at('phone-work-question-open').click()
    await at('phone-row-answer').last().focus()
    await answer(ANSWER, { status: 'answered' })
    await reads('ship', asks('Asked', { signature: 'sig-moved' }))
    await show(data([], { sessions: [ship('Listed question?')] }))
    await view.page.waitForTimeout(150)
    await expect(at('phone-row-answer').last()).toBeFocused()
    await view.page.keyboard.press('Enter')
    await expect.poll(calls).toEqual([[ANSWER, { answer: { signature: 'sig-moved', optionIndex: 1 } }]])
})
