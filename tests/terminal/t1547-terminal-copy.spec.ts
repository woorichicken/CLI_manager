import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1547 — a view whose drawing step failed asks once for a whole copy: the Mac's window from main, the phone by a new
 * connection. When main's own copy is not the program's screen either, the window goes on with what it has.
 */

const FAILING = `
import { Terminal } from '@xterm/xterm'
const steps = Object.getPrototypeOf((new Terminal() as any)._core._inputHandler)
const feed = steps.lineFeed
const step = { fail: false }
let last: Terminal | null = null
const open = Terminal.prototype.open
Terminal.prototype.open = function (box) {
    last = this
    return open.call(this, box)
}
steps.lineFeed = function () {
    if (!step.fail) return feed.call(this)
    step.fail = false
    throw new Error('a drawing step that fails')
}
`

const WINDOW = `
import { createRoot } from 'react-dom/client'
${FAILING}
import { TerminalView } from '@r/components/TerminalView'
const state = { asked: 0, attached: [] as number[], next: { snapshot: 'from main', damage: undefined as string | undefined }, hold: false, answer: null as null | (() => void), ptySizes: [] as number[][] }
let data: (text: string) => void = () => undefined
let redraw: () => void = () => undefined
const off = () => undefined
const known = {
    createTerminal: (_id: string, _cwd: string, cols: number, rows: number) => {
        const attachToken = ++state.asked
        const { snapshot, damage } = state.next
        const said = { existed: true, snapshot: attachToken === 1 ? 'first\\r\\nsecond' : snapshot, snapshotSize: { cols, rows }, attachToken, ...(attachToken > 1 && damage ? { damage } : {}) }
        return new Promise((resolve) => {
            if (state.hold) state.answer = () => resolve(said)
            else resolve(said)
        })
    },
    terminalAttached: (_id: string, token: number) => state.attached.push(token),
    resizeTerminal: (_id: string, cols: number, rows: number) => state.ptySizes.push([cols, rows]),
    onTerminalData: (_id: string, listener: typeof data) => { data = listener; return off },
    onTerminalRedraw: (_id: string, listener: typeof redraw) => { redraw = listener; return off }
}
Object.assign(window, {
    api: new Proxy(known, { get: (api, name) => (api as any)[name] ?? ((...args: unknown[]) => (String(name).startsWith('on') ? off : Promise.resolve(undefined))) }),
    state,
    print: (text: string) => data(text),
    failNext: () => { step.fail = true },
    term: () => last,
    redraw: () => redraw()
})
createRoot(document.getElementById('root')!).render(
    <div style={{ width: 640, height: 320 }}><TerminalView id="s-1" cwd="/" visible fontSize={14} /></div>
)
`

const PHONE = `
import { createRoot } from 'react-dom/client'
${FAILING}
import { PhoneTerminal } from '@r/phone/PhoneTerminal'
const state = { sockets: [] as FakeSocket[], sent: [] as string[], sentOn: [] as number[], screen: 'first', wait: false, answer: () => undefined as void }
class FakeSocket {
    static OPEN = 1
    readyState = 1
    onmessage: ((event: { data: string }) => void) | null = null
    onclose: (() => void) | null = null
    constructor() {
        state.sockets.push(this)
        const answer = () => this.tell({ type: 'snapshot', data: state.screen, cols: 60, rows: 12, role: 'drive' })
        if (state.wait) state.answer = answer
        else setTimeout(answer, 0)
    }
    tell(message: object) { this.onmessage?.({ data: JSON.stringify(message) }) }
    send(raw: string) {
        state.sent.push(JSON.parse(raw).data)
        state.sentOn.push(state.sockets.indexOf(this))
    }
    close() { this.readyState = 3 }
}
Object.assign(window, {
    WebSocket: FakeSocket,
    state,
    print: (data: string) => state.sockets[state.sockets.length - 1].tell({ type: 'output', data }),
    failNext: () => { step.fail = true },
    term: () => last
})
createRoot(document.getElementById('root')!).render(<PhoneTerminal sessionId="s-1" deviceRole="drive" />)
`

let view: ComponentPage
test.afterEach(async () => view.close())

const screen = (): Promise<string> => view.page.locator('.xterm-rows').innerText()
const run = (name: string, value = ''): Promise<void> => view.page.evaluate(([fn, arg]) => void (window as any)[fn](arg), [name, value])
const asked = (): Promise<number> => view.page.evaluate(() => (window as any).state.asked)

async function openWindow(): Promise<void> {
    view = await openComponentPage(WINDOW)
    await expect.poll(screen).toContain('first')
}
async function loseAStep(): Promise<void> {
    await run('failNext')
    await run('print', '\r\nnext')
}

test('T1547 the window takes main\'s copy, once', async () => {
    await openWindow()
    await loseAStep()
    await expect.poll(screen).toContain('from main')
    expect(await screen()).not.toContain('first')
    await run('print', '\r\nafter')
    await expect.poll(screen).toContain('after')
    await loseAStep()
    await run('print', '\r\nlast')
    await expect.poll(screen).toContain('last')
    expect(await asked()).toBe(2)
})

test('T1547 main\'s copy is not the program\'s screen either: the window goes on with its own, and nothing is left out', async () => {
    await openWindow()
    await view.page.evaluate(() => Object.assign((window as any).state, { hold: true, next: { snapshot: 'from main', damage: 'text' } }))
    await loseAStep()
    await expect.poll(asked).toBe(2)
    await run('print', '\r\nmeanwhile')
    await view.page.evaluate(() => (window as any).state.answer())
    await expect.poll(screen).toContain('meanwhile')
    await run('print', '\r\nlast')
    await expect.poll(screen).toContain('last')
    expect(await screen()).toContain('first')
    expect(await screen()).not.toContain('from main')
    expect(await view.page.evaluate(() => (window as any).state.attached)).toEqual([1, 2])
})

/** The box gets narrower, and with it the terminal and its pty; the copy main sends is still of the size before. */
const narrow = (width: number): Promise<void> => view.page.evaluate((to) => { document.querySelector<HTMLElement>('#root > div')!.style.width = `${to}px` }, width)
const cols = (): Promise<number> => view.page.evaluate(() => (window as any).term().cols)

test('T1547 the box changes before main answers: the view keeps the size it took', async () => {
    await openWindow()
    await view.page.waitForTimeout(400)
    const before = await cols()
    await view.page.evaluate(() => { (window as any).state.hold = true })
    await loseAStep()
    await expect.poll(asked).toBe(2)
    await narrow(440)
    await expect.poll(async () => (await cols()) < before).toBe(true)
    const taken = await cols()
    await view.page.evaluate(() => (window as any).state.answer())
    await expect.poll(screen).toContain('from main')
    await view.page.waitForTimeout(300)
    expect(await cols()).toBe(taken)
    expect(await view.page.evaluate(() => (window as any).state.ptySizes.at(-1)[0])).toBe(taken)
})

test('T1547 the box changes while the copy waits its turn: the view keeps the size it took', async () => {
    await openWindow()
    await view.page.waitForTimeout(400)
    const before = await cols()
    await view.page.evaluate(() => { (window as any).state.hold = true })
    await loseAStep()
    await expect.poll(asked).toBe(2)
    await view.page.evaluate(() => {
        const { state, term } = window as any
        // a second or so of drawing in front of it, without a new line
        term().write('\x1b[Hbusy'.repeat(3_000_000))
        state.answer()
        document.querySelector<HTMLElement>('#root > div')!.style.width = '440px'
    })
    await expect.poll(screen, { timeout: 20_000 }).toContain('from main')
    await view.page.waitForTimeout(300)
    const taken = await cols()
    expect(taken).toBeLessThan(before)
    expect(await view.page.evaluate(() => (window as any).state.ptySizes.at(-1)[0])).toBe(taken)
})

test('T1547 a redraw main asks for meanwhile is still made', async () => {
    await openWindow()
    await view.page.evaluate(() => Object.assign((window as any).state, { hold: true, next: { snapshot: 'from main', damage: 'text' } }))
    await loseAStep()
    await expect.poll(asked).toBe(2)
    await run('redraw')
    await view.page.evaluate(() => {
        const { state } = window as any
        Object.assign(state, { hold: false, next: { snapshot: 'filled again' } })
        state.answer()
    })
    await expect.poll(screen).toContain('filled again')
    expect(await asked()).toBe(3)
})

test('T1547 the phone connects once more, and not again for the next one', async () => {
    view = await openComponentPage(PHONE)
    await expect.poll(screen).toContain('first')
    const connections = (): Promise<number> => view.page.evaluate(() => (window as any).state.sockets.length)
    await view.page.evaluate(() => { (window as any).state.screen = 'a new screen' })
    await loseAStep()
    await expect.poll(screen).toContain('a new screen')
    expect(await connections()).toBe(2)
    await loseAStep()
    await run('print', '\r\nlast')
    await expect.poll(screen).toContain('last')
    expect(await connections()).toBe(2)
})

test('T1547 the phone draws a new copy after what was still waiting, and stays where it was read', async () => {
    view = await openComponentPage(PHONE)
    await expect.poll(screen).toContain('first')
    const LINES = Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\r\n')
    await run('print', `\r\n${LINES}`)
    await expect.poll(screen).toContain('line 59')
    const place = await view.page.evaluate(async (lines) => {
        const { state, term, print } = window as any
        const buffer = () => term().buffer.active
        term().scrollLines(-7)
        const socket = state.sockets[state.sockets.length - 1]
        print('\r\nstill waiting')
        socket.tell({ type: 'snapshot', data: lines, cols: 50, rows: 10, role: 'drive' })
        socket.tell({ type: 'size', cols: 44, rows: 10 })
        await new Promise((resolve) => setTimeout(resolve, 200))
        const text = Array.from({ length: buffer().length }, (_, i) => buffer().getLine(i).translateToString(true)).join('\n')
        return { above: buffer().baseY - buffer().viewportY, old: text.includes('still waiting'), first: text.split('\n')[0], cols: term().cols }
    }, LINES)
    expect(place).toEqual({ above: 8, old: false, first: 'line 0', cols: 44 })
})

test('T1547 the line being written on the phone stays over the new connection, with what is typed meanwhile, and goes once', async () => {
    view = await openComponentPage(PHONE)
    await expect.poll(screen).toContain('first')
    await view.page.getByTestId('phone-terminal-type').click()
    const line = view.page.getByTestId('phone-terminal-line')
    await line.fill('one two')
    await view.page.evaluate(() => Object.assign((window as any).state, { wait: true, screen: 'a new screen' }))
    await loseAStep()
    await expect.poll(() => view.page.evaluate(() => (window as any).state.sockets.length)).toBe(2)
    await expect(line).toHaveValue('one two')
    await line.fill('one two three')
    await view.page.evaluate(() => (window as any).state.answer())
    await expect.poll(screen).toContain('a new screen')
    await expect(line).toHaveValue('one two three')
    const sent = (): Promise<string[]> => view.page.evaluate(() => (window as any).state.sent)
    expect(await sent()).toEqual([])
    await expect(view.page.getByTestId('phone-terminal-send')).toBeEnabled()
    await view.page.getByTestId('phone-terminal-send').click()
    await expect.poll(async () => (await sent()).join('')).toBe('one two three\r')
    await view.page.waitForTimeout(200)
    expect((await sent()).join('')).toBe('one two three\r')
})

test('T1547 a step fails between a line sent from the phone and its Enter: both go once on that connection, and then it connects anew', async () => {
    view = await openComponentPage(PHONE)
    await expect.poll(screen).toContain('first')
    await view.page.getByTestId('phone-terminal-type').click()
    await view.page.getByTestId('phone-terminal-line').fill('one two')
    await expect(view.page.getByTestId('phone-terminal-send')).toBeEnabled()
    const state = (): Promise<{ sent: string[]; sentOn: number[]; connections: number }> => view.page.evaluate(() => {
        const { sent, sentOn, sockets } = (window as any).state
        return { sent: [...sent], sentOn: [...sentOn], connections: sockets.length }
    })
    await view.page.evaluate(() => {
        const page = window as any
        page.state.screen = 'a new screen'
        // the step fails while the Enter is still to come
        const { send } = page.state.sockets[0]
        page.state.sockets[0].send = function (raw: string) {
            send.call(this, raw)
            if (JSON.parse(raw).data !== 'one two') return
            page.failNext()
            page.print('\r\nnext')
        }
    })
    await view.page.getByTestId('phone-terminal-send').click()
    await expect.poll(async () => (await state()).connections).toBe(2)
    await expect.poll(screen).toContain('a new screen')
    await view.page.waitForTimeout(200)
    expect(await state()).toEqual({ sent: ['one two', '\r'], sentOn: [0, 0], connections: 2 })
})
