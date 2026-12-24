import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1462 — On the phone's Terminal, Ctrl and then a letter is that control key wherever the caret stands in the line; the line
 * itself stays as it was. Sent as a letter it would change the command the person is about to run.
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
