import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'
import { PHONE_INPUT_ACK_MS, type PhoneTerminalClientMessage } from '../../src/shared/phone'

test('T2276 terminal input counts time asleep and a delayed line stays editable', async () => {
    const view = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import { PhoneTerminal } from '@r/phone/PhoneTerminal'
        const phone = window.phone = { frames: [], sockets: [], sleep: 0 }
        const now = Date.now
        Date.now = () => now() + phone.sleep
        phone.lock = ms => {
            const show = value => {
                Object.defineProperty(document, 'visibilityState', { configurable: true, value })
                document.dispatchEvent(new Event('visibilitychange'))
            }
            show('hidden')
            phone.sleep += ms
            show('visible')
        }
        window.WebSocket = class {
            static OPEN = 1
            readyState = 1
            constructor() {
                phone.sockets.push(this)
                setTimeout(() => this.receive({ type: 'snapshot', data: '$ ', cols: 80, rows: 24, role: 'drive', lineAck: true }), 0)
            }
            receive(message) { this.onmessage?.({ data: JSON.stringify(message) }) }
            send(frame) { phone.frames.push(JSON.parse(frame)) }
            close() { this.readyState = 3 }
        }
        createRoot(document.getElementById('root')).render(<PhoneTerminal sessionId="s" deviceRole="drive" />)
    `)
    try {
        const { page } = view
        await page.clock.install()
        await page.reload()
        const line = page.getByTestId('phone-terminal-line')
        const enter = page.getByTestId('phone-key-bar').getByRole('button', { name: '⏎', exact: true })
        const latest = (): Promise<PhoneTerminalClientMessage> => page.evaluate(() => (window as any).phone.frames.at(-1))
        const lock = (ms: number) => page.evaluate(ms => (window as any).phone.lock(ms), ms)
        await page.getByTestId('phone-terminal-type').click()
        for (let i = 0; i < 3; i++) await lock(4_000)
        await enter.click()
        expect((await latest()).elapsedMs).toBeGreaterThanOrEqual(12_000)
        expect(await page.evaluate(() => (window as any).phone.sockets.length)).toBe(1)
        await lock(20_000)
        await expect(page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'live')
        await enter.click()
        expect((await latest()).elapsedMs).toBeLessThan(PHONE_INPUT_ACK_MS)
        expect(await page.evaluate(() => (window as any).phone.sockets.length)).toBe(2)
        await page.getByTestId('phone-key-bar').getByRole('button', { name: '↑', exact: true }).hover()
        await page.mouse.down()
        await page.clock.runFor(700)
        await page.mouse.up()
        const arrows: PhoneTerminalClientMessage[] = await page.evaluate(() => (window as any).phone.frames.slice(2))
        expect(arrows.length).toBeGreaterThan(1)
        expect(arrows.every(key => key.data === '\x1b[A')).toBe(true)
        expect(arrows.at(-1)?.elapsedMs).toBeGreaterThan(arrows[0].elapsedMs!)
        await line.fill('sample')
        await page.getByTestId('phone-terminal-send').click()
        const sent = await latest()
        if (sent.type !== 'line') throw new Error('Expected a line')
        expect(sent.elapsedMs).toBeGreaterThanOrEqual(arrows.at(-1)!.elapsedMs!)
        await page.clock.fastForward(PHONE_INPUT_ACK_MS)
        const notice = page.getByTestId('phone-terminal-notice')
        await expect(notice).toContainText('No confirmation')
        await page.evaluate(lineId => (window as any).phone.sockets.at(-1).receive({
            type: 'error', lineId, reason: 'input_refused', message: 'Input arrived too late.'
        }), sent.lineId)
        await expect(notice).toContainText('Input arrived too late.')
        await expect(line).toHaveValue(sent.data)
        await expect(line).toBeEditable()
    } finally {
        await view.close()
    }
})

type Step = { passes: number } | { asleep: number } | { clockSet: number }
const MINUTE = 60_000
for (const [name, steps] of Object.entries({
    'set ahead and back': [{ clockSet: MINUTE }, { clockSet: -MINUTE }],
    'set back': [{ clockSet: -MINUTE }],
    'set back and ahead': [{ clockSet: -MINUTE }, { clockSet: MINUTE }],
    'asleep': [{ asleep: 4_000 }, { passes: 3_000 }, { asleep: 30_000 }],
    'set ahead, then asleep, then set back': [{ clockSet: MINUTE }, { asleep: 30_000 }, { clockSet: -MINUTE }]
} satisfies Record<string, Step[]>)) test(`T2276 no key that arrives at once counts as late when the phone was ${name}`, async () => {
    const view = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import { PhoneTerminal } from '@r/phone/PhoneTerminal'
        const phone = window.phone = { frames: [], ahead: 0 }
        const now = Date.now
        Date.now = () => now() + phone.ahead
        window.WebSocket = class {
            static OPEN = 1
            readyState = 1
            constructor() { setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: 'snapshot', data: '$ ', cols: 80, rows: 24, role: 'drive', lineAck: true }) }), 0) }
            send(frame) { phone.frames.push(JSON.parse(frame)) }
            close() { this.readyState = 3 }
        }
        createRoot(document.getElementById('root')).render(<PhoneTerminal sessionId="s" deviceRole="drive" />)
    `)
    try {
        const { page } = view
        await page.clock.install()
        await page.reload()
        await page.getByTestId('phone-terminal-type').click()
        const enter = page.getByTestId('phone-key-bar').getByRole('button', { name: '⏎', exact: true })
        let onTheMac = 0
        const starts: number[] = []
        const press = async (): Promise<void> => {
            await enter.click()
            starts.push(onTheMac - (await page.evaluate(() => (window as any).phone.frames.at(-1).elapsedMs)))
        }
        await press()
        for (const step of [...steps, { passes: 1_000 }] as Step[]) {
            const [[kind, ms]] = Object.entries(step) as [string, number][]
            if (kind === 'passes') await page.clock.runFor(ms)
            else await page.evaluate((by) => { (window as any).phone.ahead += by }, ms)
            if (kind !== 'clockSet') onTheMac += ms
            await press()
        }
        starts.forEach((start, i) => expect(start - Math.min(...starts.slice(0, i + 1)), `key ${i + 1}`).toBeLessThan(PHONE_INPUT_ACK_MS / 2))
    } finally {
        await view.close()
    }
})
