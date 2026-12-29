import { expect, type Locator } from '@playwright/test'

/** Types a Korean syllable the input method has not finished, and presses `key` on it: the page is told it is composing. */
export async function composeAndPress(field: Locator, text: string, key: string): Promise<void> {
    const page = field.page()
    const keys = await page.context().newCDPSession(page)
    try {
        await field.focus()
        const had = await field.inputValue()
        await keys.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
        await expect(field).toHaveValue(had + text)
        await page.evaluate(() => {
            delete document.body.dataset.composing
            window.addEventListener('keydown', (event) => { document.body.dataset.composing = String(event.isComposing) }, { once: true, capture: true })
        })
        await page.keyboard.press(key)
        await expect(page.locator('body')).toHaveAttribute('data-composing', 'true')
        // it ends as the input method ends it: the syllable stays
        await keys.send('Input.insertText', { text })
        // the key DevTools presses also breaks the line of a box with several, which an input method's does not
        await expect.poll(async () => (await field.inputValue()).trimEnd()).toBe(had + text)
        await expect(field).toBeFocused()
    } finally {
        await keys.detach()
    }
}
