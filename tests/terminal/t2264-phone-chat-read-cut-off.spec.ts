import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2264 — A phone that slept while its Chat was being read: an answer that never ends does not keep the chat as it was.
 * Back on the page after a while it is read again. A slow read goes on through a short look at something else, and a page
 * that stays in front lets a slow Mac finish.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'
import { createPhoneChatTransport } from '@r/phone/phoneChatTransport'

const state = { text: 'The first answer', stall: '', reads: 0, aborted: 0, arrive: () => {} }
let hidden = false
Object.defineProperty(document, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' })
let skipped = 0
const now = Date.now.bind(Date)
Date.now = () => now() + skipped
let socket: any
window.WebSocket = class { onmessage: any; onopen: any; constructor() { socket = this; setTimeout(() => this.onopen?.(), 0) } close() {} } as never
Object.assign(window, {
    state,
    changed: () => socket.onmessage({ data: JSON.stringify({ type: 'changed', revision: 1 }) }),
    away: (ms: number) => {
        hidden = true
        document.dispatchEvent(new Event('visibilitychange'))
        skipped += ms
        hidden = false
        document.dispatchEvent(new Event('visibilitychange'))
    }
})
const conversation = () => JSON.stringify({ sessionId: 's', agent: 'claude', turns: [{ role: 'user', ts: '2027-01-01T00:00:00Z', parts: [{ kind: 'text', text: 'Write it' }] }, { role: 'assistant', ts: '2027-01-01T00:00:01Z', parts: [{ kind: 'text', text: state.text }] }], totalTurns: 2, truncated: false, working: false, inputShown: true, prompt: null, queued: [], unsent: [], revision: 1, meta: null })
window.fetch = ((url: string, init?: RequestInit) => {
    if (!/\\/conversation/.test(String(url))) return Promise.resolve(new Response(JSON.stringify({ threads: [], commands: [], files: [], sessions: [], triggers: [], groups: [], tasks: [], moreRunning: 0, serverTime: 1 })))
    state.reads++
    const body = conversation()
    if (!state.stall) return Promise.resolve(new Response(body))
    state.stall = ''
    // the head of the answer is here, the rest is on its way
    return Promise.resolve(new Response(new ReadableStream({ start(out) {
        out.enqueue(new TextEncoder().encode(body.slice(0, 20)))
        init?.signal?.addEventListener('abort', () => { state.aborted++; out.error(init.signal!.reason) })
        state.arrive = () => { out.enqueue(new TextEncoder().encode(body.slice(20))); out.close() }
    } })))
}) as never
createRoot(document.getElementById('root')!).render(<ChatView sessionId="s" transport={createPhoneChatTransport()} touch onOpenTerminal={() => {}} />)
`

interface Probe { state: { text: string; stall: string; reads: number; aborted: number; arrive: () => void }; changed: () => void; away: (ms: number) => void }
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.getByText('The first answer')).toBeVisible()
    await probe((page) => { page.state.text = 'Half way'; page.state.stall = 'yes'; page.changed() })
    await expect.poll(() => probe((page) => page.state.stall)).toBe('')
})
test.afterAll(async () => view?.close())

const probe = <T>(run: (page: Probe) => T): Promise<T> => view.page.evaluate(`(${run.toString()})(window)`) as Promise<T>

test('T2264 back after a while, the chat is read again though the last answer never ended', async () => {
    await probe((page) => { page.state.text = 'The last answer'; page.away(180_000) })
    await expect(view.page.getByText('The last answer')).toBeVisible()
    await probe((page) => { page.state.text = 'And the next'; page.changed() })
    await expect(view.page.getByText('And the next')).toBeVisible()
})

test('T2264 a slow read goes on through a short look at something else', async () => {
    await probe((page) => page.away(3_000))
    await probe((page) => page.state.arrive())
    await expect(view.page.getByText('Half way')).toBeVisible()
    expect(await probe((page) => page.state.aborted)).toBe(0)
})

test('T2264 a slow read on a page that stays in front is left to finish', async () => {
    await view.page.waitForTimeout(1_000)
    await probe((page) => { page.state.text = 'The last answer'; page.changed() })
    await probe((page) => page.state.arrive())
    await expect(view.page.getByText('The last answer')).toBeVisible()
    expect(await probe((page) => page.state.aborted)).toBe(0)
})
