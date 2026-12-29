import { expect, test } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { YourTurn } from '@r/components/Board/WorkTurns'
import { WorkContext } from '@r/components/Board/WorkRows'
import { DEFAULT_BOARD_DISPLAY } from '@r/utils/board'

const root = createRoot(document.getElementById('root')!)
const cards = new Map(['first', 'second', 'new', 'linked'].map(id => [id, { id, name: id, state: 'done', line: '', lineKind: 'line', chat: true }]))
const finished = id => ({ id, key: 'finished:' + id, kind: 'finished', at: 1 })
const request = { id: 'new', key: 'request:n', kind: 'request', requestId: 'n', text: 'Urgent', at: 2 }
const linked = { ...request, id: 'linked', key: 'request:p', requestId: 'p', url: 'https://example.com/x' }
window.api = {
    openExternal: url => { window.opened = url },
    checkYourTurn: async () => ({ status: 'done' }),
    getConversation: async () => null,
    sendChatMessage: () => new Promise(resolve => { window.finish = () => resolve({ status: 'sent' }) })
}
window.show = ids => root.render(
    <WorkContext.Provider value={{ display: DEFAULT_BOARD_DISPLAY, live: false }}>
        <YourTurn turns={ids.map(id => id === 'new' ? request : id === 'linked' ? linked : finished(id))} cards={cards} now={5000} linkSchemes={[]} />
    </WorkContext.Provider>
)
window.show(['first', 'second'])
`

let ctx: ComponentPage
test.beforeEach(async () => { ctx = await openComponentPage(ENTRY) })
test.afterEach(async () => { await ctx.close() })

const row = (id: string) => ctx.page.locator(`[data-work-turn="${id}"]`)
const button = (id: string, part: string) => row(id).locator(`[data-work-turn-${part}]`)
async function show(...ids: string[]) {
    await ctx.page.evaluate(list => (window as any).show(list), ids)
    await expect(ctx.page.locator('[data-work-turn]')).toHaveCount(ids.length)
}

for (const part of ['done', 'reply', 'open']) {
    test('T1887 a new request above the focused ' + part + ' button keeps focus', async () => {
        const target = button('first', part)
        await target.focus()
        await show('new', 'first', 'second')
        await expect(target).toBeFocused({ timeout: 1000 })
    })
}

test('T1887 removing the row above Done keeps focus', async () => {
    const target = button('second', 'done')
    await target.focus()
    await show('second')
    await expect(target).toBeFocused({ timeout: 1000 })
})

test('T1887 closing a reply with Enter keeps focus on Reply', async () => {
    const target = button('second', 'reply')
    await target.press('Enter')
    await expect(row('second').locator('textarea')).toBeFocused()
    await target.press('Enter')
    await expect(row('second').locator('textarea')).toHaveCount(0)
    await expect(target).toBeFocused({ timeout: 1000 })
})

test('T1887 a reply above finishes sending while a lower button has focus', async () => {
    const first = button('first', 'reply')
    await first.click()
    const input = row('first').locator('textarea')
    await input.fill('answer')
    await input.press('Enter')
    await expect(row('first').getByTestId('inbox-reply-status')).toHaveAttribute('data-state', 'sending')
    const target = button('second', 'done')
    await target.focus()
    await ctx.page.evaluate(() => (window as any).finish())
    await expect(input).toHaveCount(0)
    await expect(target).toBeFocused({ timeout: 1000 })
})

test('T1887 opening and closing a reply above keeps the lower editor and returns focus to the pressed button', async () => {
    await button('second', 'reply').press('Enter')
    const lower = row('second').locator('textarea')
    await lower.fill('계속')
    const first = button('first', 'reply')
    await first.press('Enter')
    await expect(row('first').locator('textarea')).toBeFocused()
    await first.press('Enter')
    await expect(row('first').locator('textarea')).toHaveCount(0)
    await expect(first).toBeFocused()
    await expect(lower).toHaveValue('계속')
})

for (const action of ['Open page', 'Unsent reply']) {
    for (const change of ['a new row arrives', 'the reply above finishes sending']) {
        test(`T1887 ${action} keeps keyboard focus when ${change}`, async () => {
            const arrives = change === 'a new row arrives'
            await show(...(arrives ? ['linked', 'first'] : ['first', 'linked']))
            const kept = action === 'Unsent reply'
            if (kept) {
                await button('linked', 'reply').click()
                const draft = row('linked').locator('textarea')
                await draft.fill('half')
                await draft.press('Escape')
                await expect(button('linked', 'reply')).toBeFocused()
            }
            await button('first', 'reply').click()
            const input = row('first').locator('textarea')
            await expect(input).toBeFocused()
            if (!arrives) {
                await input.fill('go')
                await input.press('Enter')
                await expect(row('first').getByTestId('inbox-reply-status')).toHaveAttribute('data-state', 'sending')
            }
            const target = kept ? row('linked').getByTestId('inbox-reply-kept') : button('linked', 'page')
            await button('linked', kept ? 'done' : 'open').focus()
            await ctx.page.keyboard.press('Tab')
            await expect(target).toBeFocused()
            if (arrives) {
                await show('new', 'linked', 'first')
                await expect(ctx.page.locator('[data-work-turn]').last()).toHaveAttribute('data-work-turn', 'linked')
            } else {
                await ctx.page.evaluate(() => (window as any).finish())
                await expect(input).toHaveCount(0)
                await show('linked')
            }
            await expect(target).toBeFocused({ timeout: 1000 })
            await ctx.page.keyboard.press('Enter')
            if (kept) await expect(row('linked').locator('textarea')).toHaveValue('half')
            else expect(await ctx.page.evaluate(() => (window as any).opened)).toBe('https://example.com/x')
        })
    }
}
