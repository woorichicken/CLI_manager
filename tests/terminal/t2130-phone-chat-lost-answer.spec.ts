import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2130 — On the phone, words sent from the chat whose answer was lost (the connection broke, the answer was cut short, or
 * the gateway answered because CLI Manager went away) may be with the agent already. The box keeps them and says so, as a
 * document's comment does (T1361, T1363). A retried message says the same. A refusal of the Mac's own is shown as it is.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'
import { createPhoneChatTransport } from '@r/phone/phoneChatTransport'

const at = '2026-01-01T00:00:00.000Z'
const query = new URLSearchParams(location.hash.slice(1))
const snapshot = {
    sessionId: 's', agent: 'claude', turns: [{ role: 'user', ts: at, parts: [{ kind: 'text', text: 'Hello' }] }], totalTurns: 1, truncated: false, working: false, inputShown: true,
    prompt: null, queued: [], meta: null, revision: 1,
    unsent: query.get('show') === 'unsent' ? [{ id: 'q1', text: 'kept words', reason: 'failed', message: 'Not sent.' }] : []
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const went: string[] = []
let answers = query.get('answers')
Object.assign(window, { went, answerWith: (next: string) => { answers = next } })
window.WebSocket = class { close() {} } as never
window.fetch = (async (url: string, init?: RequestInit) => {
    const action = String(url).split('?')[0].split('/').pop()!
    if (init?.method !== 'POST') return action === 'conversation' ? json(snapshot) : json({ threads: [], commands: [], files: [], sessions: [], triggers: [], groups: [], tasks: [], moreRunning: 0, serverTime: at })
    const refusals = { refused: [403, 'phone_off', 'Phone is off on the Mac.'], unpaired: [401, 'pairing_required'], gone: [404, 'unknown_session'], broken: [500, 'internal'], away: [503, 'not_ready', 'The app is starting.'], closing: [503, 'closing', 'The app is closing.'], busy: [503, 'busy', '503 error'] }
    const refusal = refusals[answers as keyof typeof refusals]
    if (refusal) return json({ error: refusal[1], message: refusal[2] }, refusal[0] as number)
    went.push(action + ' ' + JSON.stringify(JSON.parse(String(init.body))))
    if (answers === 'lost') throw new TypeError('Failed to fetch')
    if (answers === 'gateway') return new Response('<html>Bad Gateway</html>', { status: 502 })
    if (answers === 'gateway-problem') return json({ title: 'Bad Gateway', status: 502 }, 502)
    if (answers === 'gateway-words') return json({ message: 'Gateway timed out waiting for the upstream' }, 504)
    if (answers === 'gateway-status') return json({ status: 'error', message: 'Upstream is unavailable' }, 503)
    if (answers === 'cut') return new Response('{"status":"se')
    return json({ status: 'sent' })
}) as never
createRoot(document.getElementById('root')!).render(<ChatView sessionId="s" transport={createPhoneChatTransport()} touch onOpenTerminal={() => {}} />)
`

const MAY_HAVE_ARRIVED = /may have arrived.*look at the chat before you send it again/i
type Probe = { went: string[]; answerWith: (next: string) => void }
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

async function show(what: 'chat' | 'unsent', answers: string): Promise<void> {
    await view.page.evaluate((hash) => { localStorage.clear(); location.hash = hash }, `show=${what}&answers=${answers}`)
    await view.page.reload()
    await expect(view.page.getByTestId('chat-composer')).toBeVisible()
}
const went = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Probe).went)

for (const lost of ['lost', 'cut', 'gateway', 'gateway-problem', 'gateway-words', 'gateway-status']) {
    test(`T2130 a message without the Mac's answer (${lost}) stays in the box, which says it may have arrived`, async () => {
        await show('chat', lost)
        const box = view.page.getByTestId('chat-composer')
        await box.fill('ship it')
        await view.page.getByTestId('chat-send').click()
        await expect(view.page.getByText(MAY_HAVE_ARRIVED)).toBeVisible()
        await expect(box).toHaveValue('ship it')
        expect(await went()).toEqual(['send {"text":"ship it"}'])

        await view.page.evaluate(() => (window as unknown as Probe).answerWith('sent'))
        await view.page.getByTestId('chat-send').click()
        await expect(box).toHaveValue('')
        await expect(view.page.getByText(MAY_HAVE_ARRIVED)).toHaveCount(0)
        expect(await went()).toHaveLength(2)
    })

    test(`T2130 a retried message says the same (${lost})`, async () => {
        await show('unsent', lost)
        await view.page.getByTestId('chat-unsent-retry').click()
        await expect(view.page.getByTestId('chat-queued-error')).toHaveText(MAY_HAVE_ARRIVED)
        await expect(view.page.getByTestId('chat-unsent-item')).toContainText('kept words')
    })
}

test('T2130 what the Mac itself refuses is said as the Mac says it', async () => {
    await show('chat', 'refused')
    await view.page.getByTestId('chat-composer').fill('ship it')
    await view.page.getByTestId('chat-send').click()
    await expect(view.page.getByText('Phone is off on the Mac.')).toBeVisible()
    await expect(view.page.getByTestId('chat-composer')).toHaveValue('ship it')
    expect(await went()).toEqual([])
})

for (const [answers, words] of [['unpaired', '401 pairing_required'], ['gone', '404 unknown_session'], ['broken', '500 internal'], ['away', 'The app is starting.'], ['closing', 'The app is closing.'], ['busy', '503 error']]) {
    test(`T2130 an error the Mac gives its reason for (${answers}) is said as before`, async () => {
        await show('chat', answers)
        await view.page.getByTestId('chat-composer').fill('ship it')
        await view.page.getByTestId('chat-send').click()
        await expect(view.page.getByText(words)).toBeVisible()
        expect(await went()).toEqual([])
    })
}
