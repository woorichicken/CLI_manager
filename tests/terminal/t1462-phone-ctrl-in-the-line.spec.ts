import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1462 — On the phone's Terminal, Ctrl and then a letter is that control key wherever the caret stands in the line; the line
 * itself stays as it was. Sent as a letter it would change the command the person is about to run. A word the keyboard corrects
 * is no typed letter: the line is corrected and nothing is sent.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { PhoneTerminal } from '@r/phone/PhoneTerminal'

const sent: unknown[] = []
class Socket {
    static OPEN = 1
    readyState = 1
    onmessage: ((event: { data: string }) => void) | null = null
    onclose: (() => void) | null = null
    constructor() { setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: 'snapshot', data: 'ready', cols: 40, rows: 5, role: 'drive' }) }), 0) }
    send(message: string) { sent.push(JSON.parse(message)) }
    close() {}
}
Object.assign(window, { sent, WebSocket: Socket })
createRoot(document.getElementById('root')!).render(<PhoneTerminal sessionId="s" deviceRole="drive" />)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'live')
    await view.page.getByTestId('phone-terminal-type').click()
    await line().fill('git status')
})
test.afterAll(async () => view.close())

const line = () => view.page.getByTestId('phone-terminal-line')
const ctrl = () => view.page.locator('.phone-key[data-key="ctrl"]')
const sent = (): Promise<unknown[]> => view.page.evaluate(() => (window as unknown as { sent: unknown[] }).sent)
const select = (from: number, to: number): Promise<void> =>
    line().evaluate((field, [start, end]) => { field.focus(); (field as HTMLInputElement).setSelectionRange(start, end) }, [from, to])

for (const [where, from, to] of [['at the start', 0, 0], ['in the middle', 4, 4], ['over a selection', 0, 3], ['at the end', 10, 10]] as const) {
    test(`T1462 Ctrl and a letter ${where} of the line is the control key`, async () => {
        await ctrl().click()
        await select(from, to)
        await view.page.keyboard.press('c')
        await expect.poll(sent).toEqual([{ type: 'input', data: '\x03' }])
        await expect(line()).toHaveValue('git status')
        await expect(ctrl()).toHaveAttribute('aria-pressed', 'false')
    })
}

test('T1462 without Ctrl, or for a key that removes a letter, the line is edited', async () => {
    await select(0, 0)
    await view.page.keyboard.press('c')
    await expect(line()).toHaveValue('cgit status')
    await ctrl().click()
    await select(1, 1)
    await view.page.keyboard.press('Backspace')
    await expect(line()).toHaveValue('git status')
    expect(await sent()).toEqual([])
})

/** What a phone's keyboard does with a suggested word: the line changes at once, with one input event and the caret behind the word. */
const correct = (after: string, caret: number, inputType: string, data: string): Promise<void> =>
    line().evaluate((field, change) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, change.after)
        ;(field as HTMLInputElement).setSelectionRange(change.caret, change.caret)
        field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: change.inputType, data: change.data }))
    }, { after, caret, inputType, data })

for (const [what, before, stood, after, stands, inputType, data] of [
    ['a letter added in it', 'git comit -m x', 9, 'git commit -m x', 10, 'insertCompositionText', 'commit'],
    ['a letter added in the last word', 'ls foler', 8, 'ls folder', 9, 'insertCompositionText', 'folder'],
    ['a letter added right where the caret stood in it', 'ls foler', 6, 'ls folder', 9, 'insertCompositionText', 'folder'],
    ['another letter in it', 'the statis bar', 10, 'the status bar', 10, 'insertCompositionText', 'status'],
    ['another last letter', 'git statuz', 10, 'git status', 10, 'insertCompositionText', 'status'],
    ['a letter added at its end, put in as a word', 'gi status', 2, 'git status', 3, 'insertText', 'git'],
    ['a letter added at its end, named a replacement', 'gi status', 2, 'git status', 3, 'insertReplacementText', 'git'],
    ['a word of one letter', 'echo i', 6, 'echo I', 6, 'insertCompositionText', 'I']
] as const) {
    test(`T1462 with Ctrl held, a word the keyboard corrects is corrected in the line: ${what}`, async () => {
        await line().fill(before)
        await ctrl().click()
        await select(stood, stood)
        await correct(after, stands, inputType, data)
        await expect(line()).toHaveValue(after)
        expect(await sent()).toEqual([])
        await expect(ctrl()).toHaveAttribute('aria-pressed', 'true')
    })
}

test('T1462 Ctrl and the first letter of a selection is the control key', async () => {
    await ctrl().click()
    await select(0, 3)
    await view.page.keyboard.press('g')
    await expect.poll(sent).toEqual([{ type: 'input', data: '\x07' }])
    await expect(line()).toHaveValue('git status')
})

for (const [key, from, to, left] of [['Backspace', 6, 6, 'git satus'], ['Delete', 4, 4, 'git tatus'], ['Backspace', 0, 4, 'status'], ['Delete', 3, 9, 'gits']] as const) {
    test(`T1462 with Ctrl held, ${key} ${from === to ? 'at the caret' : 'over a selection'} takes away and sends nothing`, async () => {
        await ctrl().click()
        await select(from, to)
        await view.page.keyboard.press(key)
        await expect(line()).toHaveValue(left)
        expect(await sent()).toEqual([])
    })
}

test('T1462 with Ctrl held, a letter typed as a composition is the control key, and Hangul stays in the line', async () => {
    const cdp = await view.page.context().newCDPSession(view.page)
    const compose = (text: string): Promise<unknown> => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    await ctrl().click()
    await select(4, 4)
    for (const text of ['ㅎ', '하', '한']) {
        await compose(text)
        await expect(line()).toHaveValue(`git ${text}status`)
    }
    expect(await sent()).toEqual([])
    await cdp.send('Input.insertText', { text: '한' })
    await expect(line()).toHaveValue('git 한status')
    await select(2, 2)
    await compose('c')
    await expect.poll(sent).toEqual([{ type: 'input', data: '\x03' }])
    await expect(line()).toHaveValue('git 한status')
    // the caret is at the end of the line now, and no key press tells of it
    await ctrl().click()
    await line().focus()
    await cdp.send('Input.insertText', { text: 'd' })
    await expect.poll(async () => (await sent()).at(-1)).toEqual({ type: 'input', data: '\x04' })
    await expect(line()).toHaveValue('git 한status')
    await cdp.detach()
})

test('T1462 Ctrl and a letter is the control key for a keyboard that tells no key presses, also after a control key and after Send', async () => {
    const cdp = await view.page.context().newCDPSession(view.page)
    const put = async (text: string): Promise<void> => {
        await line().focus()
        await cdp.send('Input.insertText', { text })
    }
    const data = async (): Promise<unknown[]> => (await sent()).map((message) => (message as { data: string }).data)
    await line().fill('')
    await put('l')
    await put('s')
    await expect(line()).toHaveValue('ls')
    await ctrl().click()
    await put('c')
    await expect.poll(data).toEqual(['\x03'])
    await expect(line()).toHaveValue('ls')
    await ctrl().click()
    await put('d')
    await expect.poll(data).toEqual(['\x03', '\x04'])
    await view.page.getByTestId('phone-terminal-send').click()
    await expect(line()).toHaveValue('')
    await expect.poll(data).toEqual(['\x03', '\x04', 'ls', '\r'])
    await ctrl().click()
    await put('c')
    await expect.poll(data).toEqual(['\x03', '\x04', 'ls', '\r', '\x03'])
    await cdp.detach()
})
