import { expect, test, type Locator, type Page } from '@playwright/test'
import { MAC, PHONE, SCENES, callsOf, chatEntry, show, type Shown } from './fixtures/chat-parts-page'
import { composeAndPress } from './fixtures/compose'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

let mac: ComponentPage
let phone: ComponentPage
test.beforeAll(async () => {
    ;[mac, phone] = await Promise.all([openComponentPage(chatEntry(MAC), { appStyles: true }), openComponentPage(chatEntry(PHONE), { appStyles: true })])
    mac.page.setDefaultTimeout(5_000)
    phone.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => { await Promise.all([mac?.close(), phone?.close()]) })

const boxOf = async (locator: Locator) => (await locator.boundingBox())!
type Box = Awaited<ReturnType<typeof boxOf>>
const expectApart = (boxes: Box[]): void => {
    for (const [at, one] of boxes.entries()) for (const other of boxes.slice(at + 1)) {
        expect(one.x + one.width <= other.x || other.x + other.width <= one.x || one.y + one.height <= other.y || other.y + other.height <= one.y, JSON.stringify([one, other])).toBe(true)
    }
}
const focusIs = (page: Page, selector: string): Promise<boolean> => page.evaluate((wanted) => document.activeElement?.matches(wanted) ?? false, selector)

test('T2001 a question answered from its card: words, ticks', async () => {
    const page = await show(mac, 'question')
    const field = page.getByTestId('chat-prompt-custom-input')
    const send = page.getByTestId('chat-prompt-custom-send')
    await expect(field).toHaveCSS('height', '28px')
    await expect(send).toHaveCSS('height', '28px')
    await expect(send).toBeDisabled()
    await field.fill('In the archive')
    await field.press('Enter')
    await expect(field).toHaveValue('')
    expect(await callsOf(page)).toEqual([['answer', { signature: 's', customText: 'In the archive' }]])
    await page.getByTestId('chat-prompt-option').nth(1).click()
    expect((await callsOf(page))[1]).toEqual(['answer', { signature: 's', optionIndex: 1 }])

    await show(mac, 'multi')
    await page.getByTestId('chat-prompt-option').nth(1).click()
    await page.getByTestId('chat-prompt-multi-submit').click()
    expect(await callsOf(page)).toEqual([['answer', { signature: 's', optionIndices: [0, 1] }]])
})

test('T2001 the find field: steps, Esc closes it once and gives the keyboard back', async () => {
    const page = await show(mac, 'turns')
    await page.getByTestId('chat-find-open').click()
    const field = page.getByTestId('chat-find-input')
    await expect(field).toBeFocused()
    await field.fill('export')
    await expect(page.getByTestId('chat-find-count')).toHaveText('1 / 2')
    await field.press('Enter')
    await expect(page.getByTestId('chat-find-count')).toHaveText('2 / 2')
    expect((await boxOf(page.getByTestId('chat-find'))).height).toBe(28)
    await field.press('Escape')
    await expect(page.getByTestId('chat-find')).toHaveCount(0)
    await expect.poll(() => focusIs(page, '.chat-composer textarea')).toBe(true)
})

test('T2001 the message being written stays through the buttons around it', async () => {
    const page = await show(mac, 'turns')
    const box = page.locator('.chat-composer textarea')
    await box.fill('half a thought')
    await page.getByTestId('chat-turn').last().hover()
    await page.getByTestId('chat-reply').last().click()
    await expect(page.getByTestId('chat-reply-card')).toBeVisible()
    await expect(box).toHaveValue('half a thought')
    await box.focus()
    await page.getByTestId('chat-reply-remove').click()
    await expect(page.getByTestId('chat-reply-card')).toHaveCount(0)
    await expect(box).toBeFocused()

    await page.getByTestId('chat-turn').last().hover()
    await page.getByTestId('chat-star').last().click()
    await expect(box).toBeFocused()
    const note = page.getByTestId('chat-star-note')
    await note.fill('the slow one')
    await note.press('Enter')
    await expect(note).toHaveCount(0)
    expect(await callsOf(page)).toContainEqual(['note', 'the slow one'])
    await expect(box).toHaveValue('half a thought')

    await box.focus()
    await page.getByTestId('chat-fork').last().click({ modifiers: ['Shift'] })
    await expect(page.getByTestId('chat-fork-message')).toBeFocused()
    await page.keyboard.type('Look at the invoices')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('chat-fork-dialog')).toHaveCount(0)
    await expect(box).toBeFocused()
    await expect(box).toHaveValue('half a thought')
    await page.getByTestId('chat-fork').last().click({ modifiers: ['Shift'] })
    await page.keyboard.type('Look at the invoices')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect(page.getByTestId('chat-fork-notice')).toBeVisible()
    await expect(box).toBeFocused()
    await page.getByTestId('chat-fork').last().click({ modifiers: ['Shift'] })
    await page.getByTestId('chat-fork-submit').click()
    await expect(box).toBeFocused()
    await expect(box).toHaveValue('half a thought')
    expect((await callsOf(page)).find(([name]) => name === 'fork')?.[1]).toMatchObject({ scope: 'whole', message: 'Look at the invoices' })
})

test('T2001 a key that ends a Korean syllable sends nothing, closes nothing and keeps the words', async () => {
    for (const [view, at] of [[mac, {}], [phone, { width: 390, height: 780, phone: '1', mouse: '1' }]] as const) {
        const page = await show(view, 'question', at)
        const answer = page.getByTestId('chat-prompt-custom-input')
        await composeAndPress(answer, '한', 'Enter')
        expect(await callsOf(page)).toEqual([])
        await answer.press('Enter')
        await expect.poll(() => callsOf(page)).toEqual([['answer', { signature: 's', customText: '한' }]])

        await show(view, 'multi', at)
        await composeAndPress(answer, '한', 'Enter')
        expect(await callsOf(page)).toEqual([])
        await answer.press('Enter')
        await expect.poll(() => callsOf(page)).toEqual([['answer', { signature: 's', optionIndices: [0], customText: '한' }]])

        await show(view, 'fork', at)
        await SCENES.fork(page)
        const first = page.getByTestId('chat-fork-message')
        await composeAndPress(first, '한', 'Escape')
        await composeAndPress(first, '글', 'ControlOrMeta+Enter')
        expect(await callsOf(page)).toEqual([])
        await first.press('ControlOrMeta+Enter')
        await expect.poll(async () => (await callsOf(page)).map(([name, request]) => [name, (request as { message: string }).message])).toEqual([['fork', '한글']])

        await show(view, 'turns', at)
        const box = page.locator('.chat-composer textarea')
        await composeAndPress(box, '한', 'Enter')
        expect(await callsOf(page)).toEqual([])
        await box.press('Enter')
        await expect.poll(async () => (await callsOf(page)).map(([name, text]) => [name, (text as string).trim()])).toEqual([['send', '한']])
    }
})

test('T2001 the same in the find field, a star’s note, a thread’s panel and the rule window', async () => {
    const page = await show(mac, 'turns')
    await page.getByTestId('chat-find-open').click()
    const find = page.getByTestId('chat-find-input')
    await composeAndPress(find, '한', 'Escape')
    await composeAndPress(find, '글', 'Enter')
    await find.press('Escape')
    await expect(page.getByTestId('chat-find')).toHaveCount(0)

    await page.getByTestId('chat-turn').last().hover()
    await page.getByTestId('chat-star').last().click()
    const note = page.getByTestId('chat-star-note')
    await composeAndPress(note, '한', 'Escape')
    await composeAndPress(note, '글', 'Enter')
    expect(await callsOf(page)).toEqual([])
    await note.press('Enter')
    await expect.poll(() => callsOf(page)).toEqual([['note', '한글']])

    await show(mac, 'thread')
    await page.getByTestId('chat-thread-rename').click()
    const name = page.getByTestId('chat-thread-rename-input')
    await name.fill('')
    await composeAndPress(name, '한', 'Escape')
    await composeAndPress(name, '글', 'Enter')
    expect(await callsOf(page)).toEqual([])
    await name.press('Enter')
    await expect.poll(() => callsOf(page)).toEqual([['rename', '한글']])
    // Esc on a syllable in the thread's own message box: the panel stays with it
    const reply = page.getByTestId('chat-thread-panel').locator('.chat-composer textarea')
    await composeAndPress(reply, '한', 'Escape')
    await expect(page.getByTestId('chat-thread-panel')).toBeVisible()

    await show(mac, 'turns')
    await page.getByTestId('chat-turn').first().locator('.chat-user-bubble').click({ button: 'right' })
    await page.getByTestId('chat-menu-hide').click()
    const rule = page.getByRole('dialog', { name: 'Hide messages like this' }).getByLabel('Rule name')
    await composeAndPress(rule, '한', 'Escape')
    await composeAndPress(rule, '글', 'Enter')
    expect(await callsOf(page)).toEqual([])
    await rule.press('Enter')
    await expect.poll(async () => (await callsOf(page)).map(([kind, saved]) => [kind, (saved as { name: string }).name])).toEqual([['rule', '한글']])
})

/** The test id of what a press at the middle, or `dx` from it, lands on. */
const pressedAt = async (page: Page, box: Box, dx = 0): Promise<string | null> =>
    page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('data-testid') ?? null, [box.x + box.width / 2 + dx, box.y + box.height / 2])

test('T2002 copying says whether it worked, and no button of its row moves', async () => {
    const answer = 'Done. The export now reads each order once, and the names are the same.'
    const page = await show(mac, 'turns')
    const foot = page.getByTestId('chat-turn').last().getByTestId('chat-turn-foot')
    await foot.hover()
    expect((await boxOf(foot)).height).toBeLessThanOrEqual(18)
    const row = await foot.locator('button').all()
    const before = await Promise.all(row.map(boxOf))
    await page.clock.install()
    const heard = foot.getByRole('status').filter({ hasText: /./ })
    for (const [id, copied] of [['chat-copy-markdown', answer], ['chat-copy-text', answer], ['chat-copy-for-agent', /climanager:[^]*Done\. The export/], ['chat-copy-meta', /climanager:/]] as const) {
        const button = foot.getByTestId(id)
        const box = await boxOf(button)
        expect(box).toMatchObject({ width: 28, height: 28 })
        await button.click()
        await expect(heard).toHaveText('Copied')
        const [, text] = (await callsOf(page)).at(-1)!
        if (typeof copied === 'string') expect(text).toBe(copied)
        else expect(text).toMatch(copied)
        expect(await Promise.all(row.map(boxOf))).toEqual(before)
        expect(await pressedAt(page, box, 13)).toBe(id)
        await page.clock.runFor(1_600)
        await expect(heard).toHaveCount(0)
        expect(await Promise.all(row.map(boxOf))).toEqual(before)

        await page.evaluate(() => { (window as unknown as Shown).refuseCopy = true })
        await button.click()
        await expect(heard).toHaveText('Could not copy')
        await expect(button).toHaveCSS('color', 'rgb(248, 113, 113)')
        expect(await Promise.all(row.map(boxOf))).toEqual(before)
        await page.clock.runFor(1_600)
        await expect(heard).toHaveCount(0)
        await page.evaluate(() => { (window as unknown as Shown).refuseCopy = false })
    }
    expect((await callsOf(page)).filter(([name]) => name !== 'copy')).toEqual([])

    await show(mac, 'queue')
    const queued = page.getByTestId('chat-queued-item').first()
    const actions = await queued.locator('.chat-queued-actions button').all()
    const were = await Promise.all(actions.map(boxOf))
    await queued.getByRole('button', { name: 'Copy message' }).click()
    await expect(queued.getByRole('status')).toHaveText('Copied')
    expect(await Promise.all(actions.map(boxOf))).toEqual(were)
    expect(await callsOf(page)).toEqual([['copy', 'Then run the tests']])
    await queued.getByTestId('chat-queued-send-now').click()
    await expect(page.getByTestId('chat-queued-error')).toHaveText('A question is on screen.')
})

test('T2002 every copy is read out, also while the last result still shows, and a late one does not replace it', async () => {
    const page = await show(mac, 'turns')
    await page.clock.install()
    const foot = page.getByTestId('chat-turn').last().getByTestId('chat-turn-foot')
    await foot.hover()
    await foot.evaluate((row) => {
        const said: string[] = []
        Object.assign(window, { said })
        for (const status of Array.from(row.querySelectorAll('[role="status"]'))) new MutationObserver((changes) => {
            if (status.textContent && changes.some((change) => change.type === 'characterData' || change.addedNodes.length > 0)) said.push(status.textContent)
        }).observe(status, { childList: true, characterData: true, subtree: true })
    })
    const said = () => page.evaluate(() => (window as unknown as { said: string[] }).said)
    const expected: string[] = []
    const copy = async (id: string, result: 'Copied' | 'Could not copy'): Promise<void> => {
        await page.evaluate((refuse) => { (window as unknown as Shown).refuseCopy = refuse }, result !== 'Copied')
        await foot.getByTestId(id).click()
        expected.push(result)
        await expect.poll(said, `${id}: ${result}`).toEqual(expected)
    }
    for (const id of ['chat-copy-markdown', 'chat-copy-text']) {
        for (const result of ['Copied', 'Copied', 'Could not copy', 'Could not copy', 'Copied'] as const) await copy(id, result)
    }
    for (const id of ['chat-copy-for-agent', 'chat-copy-meta', 'chat-copy-text', 'chat-copy-markdown']) await copy(id, 'Copied')

    await page.evaluate(() => {
        const shown = window as unknown as Shown & { failHeld: () => void }
        shown.holdCopy = new Promise((_, reject) => { shown.failHeld = () => reject(new Error('late')) })
    })
    await foot.getByTestId('chat-copy-text').click()
    await page.evaluate(() => { (window as unknown as Shown).holdCopy = undefined })
    await copy('chat-copy-meta', 'Copied')
    await page.evaluate(async () => {
        ;(window as unknown as { failHeld: () => void }).failHeld()
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    })
    expect(await said()).toEqual(expected)
    await expect(foot.getByTestId('chat-copy-meta')).toHaveCSS('color', 'rgb(110, 231, 183)')

    // the next copy hangs: the result before it goes at its own time, and the late one is still told
    const shows = foot.getByRole('status').filter({ hasText: /./ })
    await page.evaluate(() => {
        const shown = window as unknown as Shown & { finishHeld: () => void }
        shown.holdCopy = new Promise((resolve) => { shown.finishHeld = resolve })
    })
    await foot.getByTestId('chat-copy-text').click()
    await page.clock.runFor(1_600)
    await expect(shows).toHaveCount(0)
    await expect(foot.getByTestId('chat-copy-meta')).not.toHaveCSS('color', 'rgb(110, 231, 183)')
    await page.evaluate(() => (window as unknown as { finishHeld: () => void }).finishHeld())
    expected.push('Copied')
    await expect.poll(said).toEqual(expected)
    await expect(foot.getByTestId('chat-copy-text')).toHaveCSS('color', 'rgb(110, 231, 183)')
    await page.clock.runFor(1_600)
    await expect(shows).toHaveCount(0)
})

test('T2002 every button of a thread’s answer can be pressed at 300% in a window 900 wide', async () => {
    const page = await show(mac, 'thread', { width: 900, zoom: '3' })
    const panel = page.getByTestId('chat-thread-panel')
    const foot = panel.getByTestId('chat-turn-foot').last()
    await foot.scrollIntoViewIfNeeded()
    await foot.hover()
    const edge = await boxOf(panel)
    const buttons = await foot.locator('button').all()
    expect(buttons.length).toBeGreaterThan(4)
    for (const button of buttons) {
        await button.scrollIntoViewIfNeeded()
        // sideways the panel does not scroll for a person: what Playwright moved goes back
        await button.evaluate((element) => { for (let up = element.parentElement; up; up = up.parentElement) up.scrollLeft = 0 })
        const box = await boxOf(button)
        expect(box.x).toBeGreaterThanOrEqual(edge.x)
        expect(box.x + box.width).toBeLessThanOrEqual(edge.x + edge.width)
        expect(await pressedAt(page, box)).toBe(await button.getAttribute('data-testid'))
    }
    await foot.getByTestId('chat-copy-meta').click()
    await expect.poll(async () => (await callsOf(page)).length).toBe(1)
    expectApart(await Promise.all(buttons.map(boxOf)))
})

test('T2002 the first message of a thread can be made taller', async () => {
    const page = await show(mac, 'fork', { width: 900 })
    await SCENES.fork(page)
    const field = page.getByTestId('chat-fork-message')
    const box = await boxOf(field)
    await page.mouse.move(box.x + box.width - 4, box.y + box.height - 4)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 4, box.y + box.height + 76, { steps: 4 })
    await page.mouse.up()
    expect((await boxOf(field)).height).toBeGreaterThan(box.height + 50)
})

test('T2002 a thread panel and an answer keep their buttons apart when they are narrow', async () => {
    for (const width of [1280, 900]) {
        const page = await show(mac, 'thread', { width })
        await page.evaluate(() => { const panel = document.querySelector<HTMLElement>('[data-testid="chat-thread-panel"]')!; panel.dataset.resized = 'true'; panel.style.setProperty('--chat-thread-panel-width', '300px') })
        const panel = await boxOf(page.getByTestId('chat-thread-panel'))
        expect(Math.round(panel.width)).toBe(300)
        const header = page.locator('.chat-thread-panel-header')
        const { height } = await boxOf(header)
        await page.getByTestId('chat-thread-rename').click()
        expect(Math.abs((await boxOf(header)).height - height)).toBeLessThanOrEqual(1)
        await page.getByTestId('chat-thread-rename-input').press('Escape')
        const parts = await Promise.all([page.locator('.chat-thread-panel-status'), ...['chat-thread-open-session', 'chat-thread-end', 'chat-thread-panel-close'].map((id) => page.getByTestId(id))].map(boxOf))
        for (const box of parts) expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width)
        expectApart(parts)
    }
    const page = await show(mac, 'turns', { width: 340 })
    await page.getByTestId('chat-turn').last().hover()
    const buttons = await page.getByTestId('chat-turn-foot').last().locator('button').all()
    expect(buttons.length).toBeGreaterThan(5)
    expectApart(await Promise.all(buttons.map(boxOf)))
})

test('T2003 the phone keeps its own look, with a finger and with a mouse', async () => {
    for (const mouse of ['0', '1']) {
        const at = { width: 390, height: 780, phone: '1', theme: 'light', mouse }
        const page = await show(phone, 'busy', at)
        await SCENES.busy(page)
        const clear = page.getByTestId('chat-input-busy-clear')
        await expect(clear).toHaveCSS('min-height', '30px')
        await expect(clear).toHaveCSS('color', 'rgb(17, 17, 18)')
        await clear.click()
        await expect(page.getByTestId('chat-input-busy-confirm')).toHaveCSS('background-color', 'rgb(192, 31, 55)')

        await show(phone, 'turns', at)
        const copy = page.getByTestId('chat-copy-markdown').last()
        const side = mouse === '1' ? 16 : 44
        expect(await boxOf(copy)).toMatchObject({ width: side, height: side })
        await page.getByTestId('chat-turn').last().hover()
        await copy.click()
        await expect.poll(async () => (await callsOf(page)).length).toBe(1)
        expect((await boxOf(copy)).width).toBe(side)
        await page.evaluate(() => { (window as unknown as Shown).refuseCopy = true })
        for (const id of ['chat-copy-markdown', 'chat-copy-meta']) {
            const button = page.getByTestId(id).last()
            await button.click()
            await expect(button).toHaveCSS('color', 'rgb(192, 31, 55)')
            expect((await boxOf(button)).width).toBe(side)
        }

        await show(phone, 'fork', at)
        await SCENES.fork(page)
        await expect(page.getByRole('dialog', { name: 'Reply in thread' })).toHaveCSS('background-color', 'rgb(252, 252, 252)')
        await expect(page.getByTestId('chat-fork-submit')).toHaveCSS('background-color', 'rgb(37, 99, 235)')
    }
})
