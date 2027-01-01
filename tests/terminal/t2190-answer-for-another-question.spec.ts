import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { readPrompt } from '../../src/main/promptScreen'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { SMALL_CHAT } from './fixtures/small-chat-page'

/**
 * T2190 — Words begun for one question do not answer the next by themselves: they stay in the card's field, and the first
 * press there only says that the question changed, each time it is come to. Questions are told apart by the question, its
 * text and the options with their descriptions. Back at their own question, or when only the highlight, the ticks or the
 * line breaks of it changed, they go at once, and so do words written over all of the old ones; a plan whose table is drawn
 * in another shape may be asked about once. The card keeps them as long as it is drawn, no longer.
 */

interface Probe { sent: unknown[]; ask: (change: object | null) => void; answerNow: (result: object) => void }
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(SMALL_CHAT, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const CHANGED = 'The question changed while you were typing — send again to answer this one.'
const FIRST = { dialog: 'd', signature: 's' }
const SECOND = { dialog: 'd2', signature: 's2', question: 'Who reads it?' }
const field = () => view.page.getByTestId('chat-prompt-custom-input')
const error = () => view.page.getByTestId('chat-prompt-error')
const sent = (): Promise<unknown[]> => view.page.evaluate(() => (window as unknown as Probe).sent)
const ask = (change: object | null): Promise<void> => view.page.evaluate((next) => (window as unknown as Probe).ask(next), change)
const open = async (query: string): Promise<void> => {
    const url = new URL(view.page.url())
    url.search = query
    await view.page.goto(url.href)
    await expect(field()).toBeVisible()
}
const askSecond = async (more: object = {}): Promise<void> => {
    await ask({ ...SECOND, ...more })
    await expect(view.page.getByTestId('chat-prompt-question')).toHaveText('Who reads it?')
}

for (const [name, query, more, value] of [
    ['a question', '?place=mac&question', {}, { customText: 'Two pages' }],
    ['boxes to tick', '?place=mac&question&multi', {}, { optionIndices: [], customText: 'Two pages' }],
    ['a plan', '?place=mac&question', { kind: 'plan' }, { customText: 'Two pages' }],
    ['a step on a phone', '?place=phone&question&steps', {}, { customText: 'Two pages' }]
] as const) {
    test(`T2190 ${name}: the next one is not answered with the words of the last`, async () => {
        await open(query)
        await ask({ ...FIRST, ...more })
        await field().fill('Two pages')
        await askSecond(more)
        await expect(field()).toHaveValue('Two pages')
        await field().press('Enter')
        await expect(error()).toHaveText(CHANGED)
        expect(await sent()).toEqual([])
        await expect(field()).toHaveValue('Two pages')
        await field().press('Enter')
        await expect.poll(sent).toEqual([{ signature: 's2', ...value }])
        await expect(field()).toHaveValue('')
        await expect(error()).toHaveCount(0)
    })
}

test('T2190 to the next question, told there, and back: the words go at once', async () => {
    await open('?place=mac&question&steps')
    await field().fill('Two pages')
    await askSecond()
    await field().press('Enter')
    await expect(error()).toHaveText(CHANGED)
    await ask(FIRST)
    await expect(view.page.getByTestId('chat-prompt-question')).toHaveText('How long should the report be?')
    await expect(error()).toHaveCount(0)
    await field().press('Enter')
    await expect.poll(sent).toEqual([{ signature: 's', customText: 'Two pages' }])
})

test('T2190 told of a question, gone to a third and back at it: told again', async () => {
    await open('?place=mac&question')
    await field().fill('Two pages')
    for (const round of [1, 2]) {
        await askSecond()
        await expect(error()).toHaveCount(0)
        await field().press('Enter')
        await expect(error()).toHaveText(CHANGED)
        await ask({ dialog: 'd3', signature: `s3-${round}`, question: 'Who signs it?' })
        await expect(view.page.getByTestId('chat-prompt-question')).toHaveText('Who signs it?')
    }
    expect(await sent()).toEqual([])
})

test('T2190 the same question drawn again, its highlight or ticks moved: the words stay and go at once', async () => {
    await open('?place=mac&question&multi')
    await field().fill('Two pages')
    for (const [signature, question] of [['moved', 'How long  should the report be?'], ['again', 'How long should the  report be?']]) {
        await ask({ ...FIRST, signature, question })
        await expect.poll(() => view.page.getByTestId('chat-prompt-question').textContent()).toBe(question)
    }
    await expect(field()).toHaveValue('Two pages')
    await field().press('Enter')
    await expect.poll(sent).toEqual([{ signature: 'again', optionIndices: [], customText: 'Two pages' }])
})

type Read = { signature: string; context: string[]; options: { label: string; description?: string }[] }
const readAt = (file: string, redraw = (screen: string): string => screen): Read => readPrompt(redraw(fs.readFileSync(path.join(__dirname, 'fixtures', 'prompts', `${file}.txt`), 'utf8').replace(/\n$/, '')).split('\n'), 'claude')!
const planAt = (name: string): Read => readAt(`claude-2.1.358-plan/${name}`)

const askPlan = async (name: string): Promise<string> => {
    const plan = planAt(name)
    await ask(plan)
    await expect(view.page.getByTestId('chat-prompt-context').locator('> div')).toHaveText(plan.context.map((line) => line.trim().replace(/\s+/g, ' ')))
    return plan.signature
}

test('T2190 a plan drawn in another width is the same plan, another plan is not', async () => {
    await open('?place=mac&question')
    await askPlan('fullscreen-hello-100')
    await field().fill('Two pages')
    await askPlan('fullscreen-hello-60')
    const signature = await askPlan('fullscreen-hello-44')
    await field().press('Enter')
    await expect.poll(sent).toEqual([{ signature, customText: 'Two pages' }])
    await expect(field()).toHaveValue('')
    await field().fill('Two pages')
    await askPlan('fullscreen-bye-100')
    await field().press('Enter')
    await expect(error()).toHaveText(CHANGED)
    expect(await sent()).toHaveLength(1)
})

test('T2190 the same words with other descriptions under the options are another question', async () => {
    const options = (...descriptions: string[]): object[] => [...descriptions.map((description, index) => ({ label: index ? 'Later' : 'Now', description, index, number: index + 1, selected: !index })), { label: 'Type something.', index: 2, number: 3, selected: false, custom: true }]
    await open('?place=mac&question')
    await ask({ ...FIRST, options: options('Ship the draft', 'Ship on Monday') })
    await field().fill('Two pages')
    await ask({ ...FIRST, dialog: 'd2', signature: 's2', options: options('Delete the draft', 'Delete on Monday') })
    await expect(view.page.getByText('Delete the draft')).toBeVisible()
    await field().press('Enter')
    await expect(error()).toHaveText(CHANGED)
    expect(await sent()).toEqual([])
})

test('T2190 what was last said is what shows: the change over an older refusal of a number, a newer refusal over the change', async () => {
    const pick = async (why: string): Promise<void> => {
        await view.page.getByTestId('chat-composer').fill('1')
        const before = (await sent()).length
        await view.page.getByTestId('chat-composer').press('Enter')
        await expect(view.page.getByTestId('chat-prompt-picked')).toBeVisible()
        await view.page.getByTestId('chat-prompt-confirm').click()
        await expect.poll(async () => (await sent()).slice(before)).toEqual([{ signature: 's2', optionIndex: 0 }])
        await view.page.evaluate((message) => (window as unknown as Probe).answerNow({ status: 'rejected', message }), why)
        await expect(error()).toHaveText(why)
    }
    await open('?place=mac&question&slow')
    await field().fill('Two pages')
    await askSecond()
    await pick('The first number was refused.')
    await field().press('Enter')
    await expect(error()).toHaveText(CHANGED)
    expect(await sent()).toHaveLength(1)
    await pick('The second number was refused.')
    await field().press('Enter')
    await expect.poll(sent).toHaveLength(3)
    expect((await sent()).at(-1)).toEqual({ signature: 's2', customText: 'Two pages' })
})

test('T2190 option names that wrap in a narrow terminal leave it the same question', async () => {
    const redraw = (first: string, second: string) => (screen: string): string => screen.replace(/1\. 금요일 배포$/m, `1. ${first}`).replace(/2\. 행사 뒤로$/m, `2. ${second}`)
    const wide = readAt('claude-2.1.351-ask-long-100', redraw('Ship on Friday evening and look again on Monday', 'Wait until the sale is over and ship then\n       The sale ends on Sunday'))
    const narrow = readAt('claude-2.1.351-ask-long-44', redraw('Ship on Friday evening and look\n       again on Monday', 'Wait until the sale is over and\n       ship then\n       The sale ends on Sunday'))
    expect(wide.options[0]).toMatchObject({ label: 'Ship on Friday evening and look again on Monday' })
    expect(narrow.options[0]).toMatchObject({ label: 'Ship on Friday evening and look', description: 'again on Monday' })
    await open('?place=mac&question')
    await ask(wide)
    await expect(view.page.getByText('look again on Monday', { exact: false })).toBeVisible()
    await field().fill('Two pages')
    await ask(narrow)
    await expect(view.page.getByText('again on Monday', { exact: true })).toBeVisible()
    await field().press('Enter')
    await expect.poll(sent).toEqual([{ signature: narrow.signature, customText: 'Two pages' }])
})

test('T2190 words written anew for the next question go at once', async () => {
    await open('?place=mac&question')
    await field().fill('Two pages')
    await askSecond()
    await field().fill('')
    await field().fill('The board')
    await field().press('Enter')
    await expect.poll(sent).toEqual([{ signature: 's2', customText: 'The board' }])
})

test('T2190 words written over all of the old ones are for the question on the card, typed, pasted or composed', async () => {
    const page = view.page
    const cdp = await page.context().newCDPSession(page)
    const writeOver: Record<string, () => Promise<unknown>> = {
        'The board': () => page.keyboard.type('The board'),
        'The editors': () => page.keyboard.insertText('The editors'),
        '위원회': async () => {
            for (const text of ['우', '위', '위우', '위원', '위원회']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
            await cdp.send('Input.insertText', { text: '위원회' })
        }
    }
    for (const [words, write] of Object.entries(writeOver)) {
        await open('?place=mac&question')
        await field().fill('Two pages')
        await askSecond()
        await field().press('ControlOrMeta+a')
        await write()
        await expect(field()).toHaveValue(words)
        await field().press('Enter')
        await expect.poll(sent).toEqual([{ signature: 's2', customText: words }])
    }
    await cdp.detach()
})

test('T2190 words only partly written over are still those of the question before', async () => {
    await open('?place=mac&question')
    await field().fill('Two pages')
    await askSecond()
    await field().press('End')
    await field().press('Shift+Alt+ArrowLeft')
    await view.page.keyboard.type('sheets')
    await expect(field()).toHaveValue('Two sheets')
    await field().press('Enter')
    await expect(error()).toHaveText(CHANGED)
    expect(await sent()).toEqual([])
})

test('T2190 a double click on Answer does not go past the word that the question changed', async () => {
    await open('?place=mac&question')
    await field().fill('Two pages')
    await askSecond()
    await view.page.getByTestId('chat-prompt-custom-send').dblclick()
    await expect(error()).toHaveText(CHANGED)
    expect(await sent()).toEqual([])
})

test('T2190 a question that went and came back, in the same words or others, finds nothing written', async () => {
    for (const next of [FIRST, SECOND]) {
        await open('?place=mac&question')
        await field().fill('Two pages')
        await ask(null)
        await expect(field()).toHaveCount(0)
        await ask(next)
        await expect(field()).toHaveValue('')
    }
})

test('T2190 the question changes while its answer is on the way: taken, the words are gone; refused, they wait', async () => {
    for (const [result, left] of [[{ status: 'answered' }, ''], [{ status: 'rejected', message: 'The question on screen changed.' }, 'Two pages']] as const) {
        await open('?place=mac&question&slow')
        await field().fill('Two pages')
        await field().press('Enter')
        await expect.poll(sent).toEqual([{ signature: 's', customText: 'Two pages' }])
        await askSecond()
        await expect(field()).toBeDisabled()
        await view.page.evaluate((answer) => (window as unknown as Probe).answerNow(answer), result)
        await expect(field()).toBeEnabled()
        await expect(field()).toHaveValue(left)
        if (!left) continue
        await field().press('Enter')
        await expect(error()).toHaveText(CHANGED)
        expect(await sent()).toHaveLength(1)
    }
})

test('T2190 the phone box that is the field asks first too', async () => {
    const url = new URL(view.page.url())
    url.search = '?place=phone&question'
    await view.page.evaluate(() => localStorage.clear())
    await view.page.goto(url.href)
    const box = view.page.getByTestId('chat-composer')
    await box.fill('Two pages')
    await askSecond()
    await view.page.getByTestId('chat-send').click()
    await expect(view.page.getByTestId('chat-composer-note')).toHaveText('Send again to answer the current question.')
    await expect(box).toHaveValue('Two pages')
    expect(await sent()).toEqual([])
})
