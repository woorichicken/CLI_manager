import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1447 — What is typed on the phone's Terminal is not lost: back after a while away the terminal opens a fresh socket, as
 * the chat does (the old one can look open and be dead) and shows the same lines as before, and a line the server would refuse
 * stays in the box with no Enter sent in its place.
 */

const LIMIT = 16_000
const HISTORY_LINES = 200

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { PhoneTerminal } from '@r/phone/PhoneTerminal'

const HISTORY = Array.from({ length: ${HISTORY_LINES} }, (_, n) => 'line ' + n).join('\\r\\n')
const state = { sockets: [] as FakeSocket[], delivered: [] as string[] }
class FakeSocket {
    static OPEN = 1
    readyState = 1
    dead = false
    onmessage: ((event: { data: string }) => void) | null = null
    onclose: (() => void) | null = null
    constructor() {
        state.sockets.push(this)
        setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: 'snapshot', data: HISTORY, cols: 80, rows: 24, role: 'drive' }) }), 0)
    }
    send(raw: string) {
        if (this.dead) return
        const { data } = JSON.parse(raw)
        if (data.length > ${LIMIT}) this.onmessage?.({ data: JSON.stringify({ type: 'error', reason: 'too_large', message: 'Input is limited.' }) })
        else state.delivered.push(data)
    }
    close() { this.readyState = 3 }
}
Object.assign(window, {
    WebSocket: FakeSocket,
    phone: state,
    away(ms: number) {
        const show = (value: string) => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
            document.dispatchEvent(new Event('visibilitychange'))
        }
        show('hidden')
        const now = Date.now
        Date.now = () => now() + ms
        if (ms > 5_000) state.sockets.forEach((socket) => { socket.dead = true })
        show('visible')
    }
})
createRoot(document.getElementById('root')!).render(<PhoneTerminal sessionId="s-1" deviceRole="drive" />)
`

let view: ComponentPage

test.beforeEach(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
    await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'live')
    await view.page.getByTestId('phone-terminal-type').click()
})
test.afterEach(async () => view.close())

const delivered = (): Promise<string[]> => view.page.evaluate(() => (window as any).phone.delivered)
const type = async (text: string): Promise<void> => {
    await view.page.getByTestId('phone-terminal-line').fill(text)
    await view.page.getByTestId('phone-terminal-send').click()
}

test('a line goes with its Enter', async () => {
    await type('ls')
    await expect.poll(delivered).toEqual(['ls', '\r'])
})

test('a line typed after the phone was away reaches the Mac', async () => {
    await view.page.evaluate(() => (window as any).away(60_000))
    await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'live')
    await type('ls')
    await expect.poll(delivered).toEqual(['ls', '\r'])
})

test('a short look elsewhere keeps the connection', async () => {
    await view.page.evaluate(() => (window as any).away(2_000))
    await type('ls')
    await expect.poll(delivered).toEqual(['ls', '\r'])
    expect(await view.page.evaluate(() => (window as any).phone.sockets.length)).toBe(1)
})

test('lines read further up are still there after the phone was away', async () => {
    const top = view.page.locator('.xterm-rows > div').first()
    await expect(top).toHaveText('line 176')
    const rows = await view.page.locator('.xterm-rows > div').count()
    // a page is a row less than the screen; each is drawn a moment after its press
    const topAfter = (pagesUp: number): string => `line ${HISTORY_LINES - rows - pagesUp * (rows - 1)}`
    for (const pagesUp of [1, 2]) {
        await view.page.getByLabel('Page up').click()
        await expect(top).toHaveText(topAfter(pagesUp))
    }
    await view.page.evaluate(() => (window as any).away(60_000))
    await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'live')
    await view.page.waitForTimeout(500)
    await expect(top).toHaveText(topAfter(2))
})

test('the wrapped view stays where it was read after the phone was away', async () => {
    await view.page.addStyleTag({ content: '[data-testid="phone-terminal-fold"] { height: 200px; overflow-y: auto }' })
    await view.page.getByTestId('phone-terminal-wrap').click()
    const wrapped = view.page.getByTestId('phone-terminal-fold')
    await expect(wrapped).toContainText('line 199')
    const place = (): Promise<{ top: number; end: number }> => wrapped.evaluate((element) => ({ top: Math.round(element.scrollTop), end: element.scrollHeight - element.clientHeight }))
    const back = async (): Promise<void> => {
        await view.page.evaluate(() => (window as any).away(60_000))
        await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'live')
        await view.page.waitForTimeout(500)
    }
    await wrapped.evaluate((element) => { element.scrollTop = 60 })
    expect((await place()).end).toBeGreaterThan(100)
    await back()
    expect((await place()).top).toBe(60)

    await wrapped.evaluate((element) => { element.scrollTop = element.scrollHeight })
    await back()
    const { top, end } = await place()
    expect(end - top).toBeLessThanOrEqual(1)
})

test('a line over the limit stays in the box and sends no Enter', async () => {
    const long = 'x'.repeat(LIMIT + 1)
    await type(long)
    await view.page.waitForTimeout(300)
    expect(await delivered()).not.toContain('\r')
    await expect(view.page.getByTestId('phone-terminal-line')).toHaveValue(long)
})
