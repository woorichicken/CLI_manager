import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1542 — A password asked for in the phone's Terminal can be fetched from another app: back after a while away, on a fresh
 * connection, its field is there again, and what is sent goes once and there only. One half typed before leaving goes nowhere.
 */

const PASSWORD = 'made-up-words-1542'

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { PhoneTerminal } from '@r/phone/PhoneTerminal'

const SCREEN = Array.from({ length: 200 }, (_, n) => 'line ' + n).join('\\r\\n') + '\\r\\n[sudo] password for tester: '
const state = { sockets: [] as FakeSocket[], sent: [] as { connection: number; data: string }[] }
class FakeSocket {
    static OPEN = 1
    readyState = 1
    onmessage: ((event: { data: string }) => void) | null = null
    onclose: (() => void) | null = null
    connection = state.sockets.push(this)
    constructor() {
        setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: 'snapshot', data: SCREEN, cols: 80, rows: 24, role: 'drive' }) }), 0)
    }
    send(raw: string) { state.sent.push({ connection: this.connection, data: JSON.parse(raw).data }) }
    close() { this.readyState = 3 }
    drop() {
        this.readyState = 3
        this.onclose?.()
    }
}
Object.assign(window, {
    WebSocket: FakeSocket,
    phone: state,
    away(ms: number, dropped: boolean) {
        const show = (value: string) => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => value === 'hidden' })
            document.dispatchEvent(new Event('visibilitychange'))
        }
        show('hidden')
        if (dropped) state.sockets.forEach((socket) => socket.drop())
        const now = Date.now
        Date.now = () => now() + ms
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
    await asked()
})
test.afterEach(async () => view.close())

const field = () => view.page.getByTestId('phone-terminal-secret')
const sent = (): Promise<unknown[]> => view.page.evaluate(() => (window as any).phone.sent)

/** The Mac's screen is drawn and asks for the password, in a field that hides it. */
async function asked(): Promise<void> {
    await view.page.waitForTimeout(500)
    await expect(field()).toBeVisible()
    await expect(field()).toHaveAttribute('type', 'password')
    await expect(field()).toHaveValue('')
}

async function awayAndBack(dropped = false): Promise<void> {
    await view.page.evaluate((lost) => (window as any).away(60_000, lost), dropped)
    await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'live')
    await asked()
    expect(await view.page.evaluate(() => (window as any).phone.sockets.length)).toBe(2)
}

async function sendsOnce(): Promise<void> {
    await field().fill(PASSWORD)
    await field().press('Enter')
    const once = [{ connection: 2, data: PASSWORD }, { connection: 2, data: '\r' }]
    await expect.poll(sent).toEqual(once)
    await view.page.waitForTimeout(300)
    expect(await sent()).toEqual(once)
    await expect(field()).toHaveValue('')
}

test('T1542 a password fetched from another app goes once, on the new connection', async () => {
    await awayAndBack()
    await sendsOnce()
})

test('T1542 also when the phone closed the connection meanwhile', async () => {
    await awayAndBack(true)
    await sendsOnce()
})

test('T1542 also with the screen wrapped', async () => {
    await view.page.getByTestId('phone-terminal-wrap').click()
    await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-wrap', 'on')
    await awayAndBack()
    await sendsOnce()
})

test('T1542 one half typed before leaving goes nowhere, and can be typed again', async () => {
    await field().fill('half-typ')
    await awayAndBack()
    expect(await sent()).toEqual([])
    await sendsOnce()
})
