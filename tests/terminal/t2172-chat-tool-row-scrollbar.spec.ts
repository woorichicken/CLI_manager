import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { SMALL_CHAT } from './fixtures/small-chat-page'

/** T2172 — A narrow chat's row of chips scrolls sideways with a bar in the chat's own faint line colour, on no ground of its own. */

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(SMALL_CHAT, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

test('T2172 the bar under the chips takes the chat\'s line colour', async () => {
    const url = new URL(view.page.url())
    url.search = '?place=mac&width=260'
    await view.page.goto(url.href)
    const row = view.page.locator('.chat-composer-status')
    await expect(row).toBeVisible()
    await expect.poll(() => row.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
    const [bar, line] = await row.evaluate((element) => {
        const probe = element.appendChild(document.createElement('i'))
        probe.style.color = 'var(--chat-line)'
        const colour = getComputedStyle(probe).color
        probe.remove()
        return [getComputedStyle(element).scrollbarColor, colour]
    })
    expect(bar).toBe(`${line} rgba(0, 0, 0, 0)`)
})
