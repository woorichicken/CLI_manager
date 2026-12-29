import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1545 — A line typed on the phone's Terminal while it connects waits there: it is still in the field when the Mac's screen
 * comes, over another lost connection or a visit to another session too, and then goes once.
 */

const BEFORE = 'one two'
const MEANWHILE = 'three-four'
const SHELL = '~ % '

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { Terminal } from '@xterm/xterm'
import { PhoneTerminal } from '@r/phone/PhoneTerminal'

// a drawing that takes its time: what is written waits until it is let go
const paper = { slow: false, waiting: [] as (() => void)[] }
const write = Terminal.prototype.write
Terminal.prototype.write = function (data, done) {
    if (paper.slow) paper.waiting.push(() => write.call(this, data, done))
    else write.call(this, data, done)
}
// the seconds go by when told to
const LONG_MS = 2_000
const clock = { now: 0, made: 0, timers: new Map<number, { at: number; run: () => void }>() }
const { setTimeout: wait, clearTimeout: unwait } = window
window.setTimeout = ((run: () => void, ms = 0, ...rest: unknown[]) => {
    if (ms < LONG_MS) return wait.call(window, run, ms, ...rest)
    const id = -(++clock.made)
    clock.timers.set(id, { at: clock.now + ms, run })
    return id
}) as typeof window.setTimeout
window.clearTimeout = ((id?: number) => {
    if (!clock.timers.delete(id ?? 0)) unwait.call(window, id)
}) as typeof window.clearTimeout

const state = { sockets: [] as FakeSocket[], sent: [] as string[] }
class FakeSocket {
    static OPEN = 1
    readyState = 1
    onmessage: ((event: { data: string }) => void) | null = null
    onclose: (() => void) | null = null
    constructor() { state.sockets.push(this) }
    send(raw: string) { state.sent.push(JSON.parse(raw).data) }
    close() { this.readyState = 3 }
}
const last = () => state.sockets[state.sockets.length - 1]
const tell = (message: object) => last().onmessage?.({ data: JSON.stringify(message) })
const root = createRoot(document.getElementById('root')!)
Object.assign(window, {
    WebSocket: FakeSocket,
    phone: state,
    screen_(end: string, count = 200) {
        const rows = Array.from({ length: count }, (_, n) => 'line ' + n + ' and more words').join('\\r\\n')
        tell({ type: 'snapshot', data: rows + '\\r\\n' + end, cols: 80, rows: 24, role: 'drive' })
    },
    slowly() { paper.slow = true },
    drawIt() {
        paper.slow = false
        paper.waiting.splice(0).forEach((go) => go())
    },
    pass(ms: string) {
        clock.now += Number(ms)
        for (const [id, timer] of [...clock.timers]) {
            if (timer.at > clock.now) continue
            clock.timers.delete(id)
            timer.run()
        }
    },
    output(data: string) { tell({ type: 'output', data }) },
    open_(id: string) { root.render(<PhoneTerminal key={id} sessionId={id} deviceRole="drive" />) },
    exited() { tell({ type: 'exit' }) },
    // the first letter after coming back, before anything is drawn again
    awayAndTypedAtOnce(text: string) {
        (window as any).away()
        const field = document.querySelector<HTMLInputElement>('[data-testid="phone-terminal-line"]')!
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
        field.dispatchEvent(new Event('input', { bubbles: true }))
    },
    drop() {
        last().readyState = 3
        last().onclose?.()
    },
    away() {
        const show = (value: string) => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => value === 'hidden' })
            document.dispatchEvent(new Event('visibilitychange'))
        }
        show('hidden')
        const now = Date.now
        Date.now = () => now() + 60_000
        show('visible')
    }
})
root.render(<PhoneTerminal key="s-1" sessionId="s-1" deviceRole="drive" />)
`

let view: ComponentPage

const line = () => view.page.getByTestId('phone-terminal-line')
const sent = (): Promise<string[]> => view.page.evaluate(() => (window as any).phone.sent)
const connections = (): Promise<number> => view.page.evaluate(() => (window as any).phone.sockets.length)
const call = (name: string, value = ''): Promise<void> => view.page.evaluate(([fn, arg]) => (window as any)[fn](arg), [name, value])

async function screenComes(end: string): Promise<void> {
    await call('screen_', end)
    await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'live')
    await view.page.waitForTimeout(300)
}

/** The next connection is being made; its screen has not come. */
async function open(session: string): Promise<void> {
    const before = await connections()
    await call('open_', session)
    await expect.poll(connections).toBe(before + 1)
}

async function dropAndConnecting(): Promise<void> {
    const before = await connections()
    await call('drop')
    await expect.poll(connections).toBe(before + 1)
    await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'connecting')
}

const send = () => view.page.getByTestId('phone-terminal-send')

async function awayAndConnecting(): Promise<void> {
    await call('away')
    await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'connecting')
}

/** The screen has come and is still being drawn. */
async function screenComesSlowly(end: string): Promise<void> {
    await call('slowly')
    await call('screen_', end)
    await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'live')
    await expect(send()).toBeDisabled()
}

test.beforeEach(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
    await expect.poll(connections).toBe(1)
    await screenComes(SHELL)
    await view.page.getByTestId('phone-terminal-type').click()
})
test.afterEach(async () => view.close())

test('T1545 typed while it connects, it stays with the line before it and goes once', async () => {
    await line().fill(BEFORE)
    await awayAndConnecting()
    await line().fill(BEFORE + MEANWHILE)
    await screenComes(SHELL)
    await expect(line()).toHaveValue(BEFORE + MEANWHILE)
    await send().click()
    await expect.poll(sent).toEqual([BEFORE + MEANWHILE, '\r'])
    await expect(line()).toHaveValue('')
})

test('T1545 it is still there after a visit to another session', async () => {
    await awayAndConnecting()
    await line().fill(MEANWHILE)
    await open('s-2')
    await screenComes(SHELL)
    await open('s-1')
    await view.page.getByTestId('phone-terminal-type').click()
    await expect(line()).toHaveValue(MEANWHILE)
    await screenComes(SHELL)
    await expect(line()).toHaveValue(MEANWHILE)
})

test('T1545 it stays when the connection is lost again meanwhile', async () => {
    await awayAndConnecting()
    await line().fill(MEANWHILE)
    await dropAndConnecting()
    await line().fill(MEANWHILE + BEFORE)
    await dropAndConnecting()
    await screenComes(SHELL)
    await expect(line()).toHaveValue(MEANWHILE + BEFORE)
})

test('T1545 the first letters after coming back are there too', async () => {
    await call('awayAndTypedAtOnce', MEANWHILE)
    await expect(line()).toHaveValue(MEANWHILE)
    await screenComes(SHELL)
    await expect(line()).toHaveValue(MEANWHILE)
})

for (const [how, text] of [['changed', 'one'], ['emptied', '']] as const) {
    test(`T1545 a line written before and ${how} while it connects stays so`, async () => {
        await line().fill(BEFORE)
        await awayAndConnecting()
        await line().fill(text)
        await screenComes(SHELL)
        await expect(line()).toHaveValue(text)
        expect(await sent()).toEqual([])
    })
}

test('T1545 it stays under a long screen, with what follows it at once', async () => {
    await awayAndConnecting()
    await line().fill(MEANWHILE)
    await view.page.evaluate((shell) => {
        (window as any).screen_(shell, 40_000)
        ;(window as any).output('ls\r\n')
        ;(window as any).output(shell)
    }, SHELL)
    await expect(send()).toBeEnabled()
    await expect(line()).toHaveValue(MEANWHILE)
})

for (const [what, end] of [
    ['a program over the whole screen', '\u001b[?1049h\u001b[H-- INSERT --'],
    ['an empty screen', '\u001b[2J\u001b[H'],
    ['a (y/n) question', 'Continue? (y/n) ']
] as const) {
    test(`T1545 it stays under ${what}`, async () => {
        await awayAndConnecting()
        await line().fill(MEANWHILE)
        await screenComes(end)
        await expect(line()).toHaveValue(MEANWHILE)
    })
}

test('T1545 it stays under a shell that has ended', async () => {
    await awayAndConnecting()
    await line().fill(MEANWHILE)
    await call('screen_', SHELL)
    await call('exited')
    await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'exited')
    await expect(line()).toHaveValue(MEANWHILE)
    await expect(send()).toBeDisabled()
})

test('T2007 a retry keeps the shell exit visible until a new screen arrives', async () => {
    const terminal = view.page.getByTestId('phone-terminal')
    await line().fill(MEANWHILE)
    await call('exited')
    await expect(terminal).toHaveAttribute('data-status', 'exited')
    const before = await connections()
    await call('drop')
    await expect.poll(connections).toBe(before + 1)
    await expect(terminal).toHaveAttribute('data-status', 'exited', { timeout: 1000 })
    await expect(send()).toBeDisabled()
    await screenComes(SHELL)
    await expect(line()).toHaveValue(MEANWHILE)
    await expect(send()).toBeEnabled()
})

test('T1545 with no screen yet the line waits, and goes once when one comes', async () => {
    await awayAndConnecting()
    await line().fill(MEANWHILE)
    await expect(send()).toBeDisabled()
    await line().press('Enter')
    await dropAndConnecting()
    await expect(send()).toBeDisabled()
    await expect(line()).toHaveValue(MEANWHILE)
    expect(await sent()).toEqual([])
    await screenComes(SHELL)
    await expect(send()).toBeEnabled()
    await line().press('Enter')
    await expect.poll(sent).toEqual([MEANWHILE, '\r'])
    await expect(line()).toHaveValue('')
})

test('T1545 it goes though the screen is never drawn', async () => {
    await awayAndConnecting()
    await line().fill(MEANWHILE)
    await screenComesSlowly(SHELL)
    await call('pass', '2900')
    await expect(send()).toBeDisabled()
    await call('pass', '100')
    await expect(send()).toBeEnabled()
    await expect(line()).toHaveValue(MEANWHILE)
    await line().press('Enter')
    await expect.poll(sent).toEqual([MEANWHILE, '\r'])
    await expect(line()).toHaveValue('')
})

test('T1545 sent before a slow screen is drawn, it goes once and does not come back', async () => {
    await line().fill(BEFORE)
    await awayAndConnecting()
    await screenComesSlowly(SHELL)
    await call('pass', '3000')
    await expect(send()).toBeEnabled()
    await line().press('Enter')
    await expect.poll(sent).toEqual([BEFORE, '\r'])
    await line().fill(MEANWHILE)
    await call('drawIt')
    await view.page.waitForTimeout(300)
    await expect(line()).toHaveValue(MEANWHILE)
    await expect(send()).toBeEnabled()
    expect(await sent()).toEqual([BEFORE, '\r'])
})

test('T1545 the wait for one screen is not the wait for the next', async () => {
    await awayAndConnecting()
    await line().fill(MEANWHILE)
    await screenComesSlowly(SHELL)
    await call('pass', '2000')
    await dropAndConnecting()
    await call('pass', '2000')
    await expect(send()).toBeDisabled()
    await call('screen_', SHELL)
    await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'live')
    await call('pass', '2900')
    await expect(send()).toBeDisabled()
    await call('drawIt')
    await expect(send()).toBeEnabled()
    await expect(line()).toHaveValue(MEANWHILE)
    expect(await sent()).toEqual([])
})

test('T1545 a syllable being composed as the screen comes goes on', async () => {
    const cdp = await view.page.context().newCDPSession(view.page)
    const compose = (text: string): Promise<unknown> => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    await line().fill(BEFORE)
    await awayAndConnecting()
    await line().focus()
    await line().press('End')
    for (const text of ['ㅎ', '하', '한']) await compose(text)
    await expect(line()).toHaveValue(`${BEFORE}한`)
    await screenComes(SHELL)
    await compose('한그')
    await cdp.send('Input.insertText', { text: '한글' })
    await expect(line()).toHaveValue(`${BEFORE}한글`)
    expect(await sent()).toEqual([])
    await cdp.detach()
})
