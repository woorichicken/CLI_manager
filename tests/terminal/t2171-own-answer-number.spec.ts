import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { SMALL_CHAT } from './fixtures/small-chat-page'

/** T2171 — The question card's «type your own answer» has the number the screen gives it, and that number typed in the message box goes to it. */

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(SMALL_CHAT, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const open = async (query: string): Promise<void> => {
    const url = new URL(view.page.url())
    url.search = query
    await view.page.evaluate(() => localStorage.clear())
    await view.page.goto(url.href)
    await expect(view.page.getByTestId('chat-prompt-option')).toHaveCount(3)
}
const box = () => view.page.getByTestId('chat-composer')
const sent = (): Promise<unknown[]> => view.page.evaluate(() => (window as unknown as { sent: unknown[] }).sent)
const type = async (text: string): Promise<void> => {
    await box().fill(text)
    await view.page.getByTestId('chat-send').click()
}

test('T2171 the Mac: its number stands before the field, and typed in the box it moves there', async () => {
    await open('?place=mac&question')
    await expect(view.page.getByTestId('chat-prompt-own-number')).toHaveText('3')
    await type('3')
    await expect(view.page.getByTestId('chat-prompt-custom-input')).toBeFocused()
    await expect(box()).toHaveValue('')
    await expect(view.page.getByTestId('chat-composer-note')).toHaveCount(0)
    await view.page.keyboard.type('Two pages')
    await view.page.keyboard.press('Enter')
    await expect.poll(sent).toEqual([{ signature: 's', customText: 'Two pages' }])
})

for (const [name, query] of [['the Mac', '?place=mac&question'], ['a phone whose card has the field', '?place=phone&question&steps']]) {
    test(`T2171 ${name}: folded, the card opens and the number goes to its field`, async () => {
        await open(query)
        await view.page.getByTestId('chat-prompt-collapse').click()
        await expect(view.page.getByTestId('chat-prompt-custom-input')).toHaveCount(0)
        await type('3')
        await expect(view.page.getByTestId('chat-prompt-custom-input')).toBeFocused()
        await expect(box()).toHaveValue('')
        await view.page.keyboard.type('Two pages')
        await view.page.keyboard.press('Enter')
        await expect.poll(sent).toEqual([{ signature: 's', customText: 'Two pages' }])
    })
}

test('T2171 while an answer is on its way its field takes no words: the number stays in the box and the reason is said', async () => {
    await open('?place=mac&question&slow')
    await view.page.getByTestId('chat-prompt-option').first().click()
    await expect(view.page.getByTestId('chat-prompt-custom-input')).toBeDisabled()
    await type('3')
    await expect(box()).toHaveValue('3')
    await expect(view.page.getByTestId('chat-composer-note')).toContainText('Answer the question above first')
})

test('T2171 the other numbers pick their option as before, one that is not there is refused', async () => {
    await open('?place=mac&question')
    await type('2')
    await expect(view.page.getByTestId('chat-prompt-picked')).toContainText('Option 2 picked')
    await open('?place=mac&question')
    await type('9')
    await expect(view.page.getByTestId('chat-composer-note')).toContainText('Answer the question above first')
    expect(await sent()).toEqual([])
})

test('T2171 the phone: the card says which number it is, and that number alone is asked about before it is the answer', async () => {
    await open('?place=phone&question')
    await expect(view.page.getByTestId('chat-prompt-own')).toHaveText('3 Type your own answer below')
    await type('3')
    await expect(view.page.getByTestId('chat-composer-note')).toContainText('Type your answer here')
    expect(await sent()).toEqual([])
    await type('Two pages')
    await expect.poll(sent).toEqual([{ signature: 's', customText: 'Two pages' }])
    await open('?place=phone&question')
    await type('3')
    expect(await sent()).toEqual([])
    await view.page.getByTestId('chat-send').click()
    await expect.poll(sent).toEqual([{ signature: 's', customText: '3' }])
})

test('T2171 a question with boxes to tick has no number there', async () => {
    await open('?place=mac&question&multi')
    await expect(view.page.getByTestId('chat-prompt-custom-input')).toBeVisible()
    await expect(view.page.getByTestId('chat-prompt-own-number')).toHaveCount(0)
})
