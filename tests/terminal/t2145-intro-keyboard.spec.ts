import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2145 — While the first-run film covers the app, Tab goes between its own two buttons, seen, and never to what is under it. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { IntroFilm } from '@r/components/Onboarding/IntroFilm'
import '@r/design/tokens.css'

HTMLMediaElement.prototype.load = () => {}
Object.assign(window, { ended: 0 })
createRoot(document.getElementById('root')).render(<>
    <button id="under">Under the film</button>
    <IntroFilm onDone={() => window.ended++} />
    <button id="after">After it</button>
</>)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const focused = (): Promise<string> => view.page.evaluate(() => {
    const at = document.activeElement as HTMLElement
    return at.hasAttribute('data-intro-skip') ? 'skip' : at.hasAttribute('data-intro-sound') ? 'sound' : at.id || at.tagName
})

test('T2145 Tab and Shift+Tab stay on Skip intro and Sound, and Space turns the sound on', async () => {
    const { page } = view
    await expect(page.locator('[data-intro-skip]')).toBeFocused()
    const walked: string[] = []
    for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Tab']) {
        await page.keyboard.press(key)
        walked.push(await focused())
    }
    expect(walked).toEqual(['sound', 'skip', 'sound', 'skip', 'sound'])
    expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).not.toBe('none')
    await page.keyboard.press('Space')
    await expect(page.locator('[data-intro-sound]')).toHaveAttribute('data-intro-sound', 'on')
    await page.locator('#under').evaluate((button: HTMLElement) => button.focus())
    await page.keyboard.press('Tab')
    expect(await focused()).toBe('skip')
    expect(await page.evaluate(() => (window as unknown as { ended: number }).ended)).toBe(0)
})
