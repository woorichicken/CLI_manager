import { test, expect } from '@playwright/test'
import { Readable } from 'stream'
import type http from 'http'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2037 — a reply sent from the phone's Work goes into the terminal once, whatever becomes of the answers: the real panel, the real phone route and the real ConversationService, with only the network and the typing stood in for. */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PhoneWorkPanel } from '@r/phone/PhoneWorkPanel'
import '@r/phone/phone-theme.css'
import '@r/phone/phone.css'

window.fetch = async (url, init) => {
    if (!String(url).endsWith('/send')) return new Response(JSON.stringify({ status: 'done' }))
    const network = window.network
    window.bodies.push(JSON.parse(init.body))
    if (network === 'away') throw new TypeError('Failed to fetch')
    const late = new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
    const said = await Promise.race([window.mac(String(url), init.body), late])
    if (network === 'answer lost') throw new TypeError('network error')
    return new Response(said)
}
Object.assign(window, { bodies: [], network: 'fine' })
function Page() {
    const [data, setData] = useState(null)
    window.show = setData
    return <main className="phone-shell" style={{ position: 'fixed', inset: 0, display: 'flex' }}><PhoneWorkPanel data={data} role="drive" onClose={() => {}} onOpen={() => {}} onOpenBotSession={() => {}} onChanged={() => {}} /></main>
}
createRoot(document.getElementById('root')).render(<Page />)
`
type Probe = Window & { network: string; bodies: Array<Record<string, unknown>>; show(data: object): void }

const ROUTES = require.resolve('../../src/main/phone/phoneApi')
/** The phone's routes as an app that has just started has them. */
function freshRoutes(): typeof import('../../src/main/phone/phoneApi') {
    delete require.cache[ROUTES]
    return require(ROUTES)
}

let view: ComponentPage
let routes = freshRoutes()
let typed: string[] = []
let gate: Promise<void> = Promise.resolve()
let target: string | undefined
let inTerminal = ''
let service: ConversationService

function newService(): ConversationService {
    const rule = '─'.repeat(80)
    return new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: 'first', cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror: {
            screen: () => ['', rule, `❯ ${inTerminal}`, rule, '  ? for shortcuts'], flush: async () => undefined, lastOutputAt: () => 1, hasExited: () => false,
            showsAwaitingInput: () => false, inputBox: () => ({ typed: inTerminal, typedRows: 1 }), codexInput: () => ({ typed: '' })
        },
        hasTerminal: () => true, writeInput: () => undefined,
        type: async (_, text) => { await gate; typed.push(text); return true },
        onChange: () => undefined, agentProcess: async () => '4242'
    })
}

async function mac(url: string, body?: string): Promise<string> {
    let said = ''
    const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), { method: body ? 'POST' : 'GET', url, headers: {} }) as unknown as http.IncomingMessage
    const res = { setHeader: () => undefined, writeHead: () => undefined, end: (text: string) => { said = String(text) } } as unknown as http.ServerResponse
    await routes.handlePhoneApi(req, res, new URL(url, 'http://phone'), {
        access: { level: 'full', role: 'drive' }, owner: 'device:1', sessionExists: () => true, stillAllowed: () => true, recordPhoneInput: () => undefined, conversation: service,
        maskLine: (line: string) => line, listSessions: () => ({ sessionFolders: [], sessions: [{ id: 'plan', name: 'plan', workspaceId: 'w', workspaceName: 'Shop', agent: 'claude', state: 'done' }] }),
        work: () => ({ turns: [{ kind: 'finished', key: 'finished:plan', sessionId: 'plan', at: 100, text: 'Shall I go on?', target }], finished: [], checking: 0, otherBots: [] })
    } as unknown as Parameters<typeof routes.handlePhoneApi>[3])
    return said
}

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
    await view.page.exposeFunction('mac', mac)
})
test.afterAll(async () => view.close())

const at = (id: string) => view.page.getByTestId(id)
const network = (state: 'fine' | 'away' | 'answer lost'): Promise<void> => view.page.evaluate((s) => { (window as unknown as Probe).network = s }, state)
const bodies = () => view.page.evaluate(() => (window as unknown as Probe).bodies)
const send = async (): Promise<void> => {
    await view.page.waitForTimeout(550)
    await at('phone-work-reply-send').click()
}
const MAYBE_SENT = 'The Mac did not answer. Look at the chat before you send it again.'
const NOT_KNOWN = 'The Mac does not know whether it took this. Look at the chat before you send it again.'
const isSent = async (): Promise<void> => {
    await expect(at('phone-board-panel')).toContainText('Sent to plan.')
    await expect(at('phone-work-reply-input')).toHaveCount(0)
}

/** The phone reads its list from the Mac that runs now. */
const list = async (): Promise<void> => view.page.evaluate((data) => (window as unknown as Probe).show(data), JSON.parse(await mac('/api/phone/sessions?work=1')))
/** Straight to the route, as a request that took its time does. */
const post = async (more: object): Promise<{ status: string; message?: string; draft?: string }> => JSON.parse(await mac('/api/phone/chat/plan/send', JSON.stringify({ text: 'Again', ...more })))

test.beforeEach(async () => {
    routes = freshRoutes()
    service = newService()
    typed = []
    gate = Promise.resolve()
    inTerminal = ''
    target = (await service.getConversation('plan')).draftTarget
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
    await list()
    await at('phone-work-turn-open').click()
    await at('phone-work-reply-input').fill('Yes')
})
test.afterEach(() => service.forget('plan'))

test('T2037 the answer was lost: sent again it is not typed again, and ends as a reply that was sent', async () => {
    await network('answer lost')
    await send()
    await expect(at('phone-work-reply-problem')).toHaveText(MAYBE_SENT)
    expect(typed).toEqual(['Yes'])
    await send()
    await expect(at('phone-work-reply-send')).toBeEnabled()
    await network('fine')
    await send()
    await isSent()
    expect(typed).toEqual(['Yes'])
})

test('T2037 the first one is still being typed: sent again it waits for that one', async () => {
    let letThrough = (): void => undefined
    gate = new Promise((resolve) => { letThrough = resolve })
    await view.page.evaluate(() => {
        AbortSignal.timeout = () => {
            const controller = new AbortController()
            setTimeout(() => controller.abort(new DOMException('late', 'TimeoutError')), 300)
            return controller.signal
        }
    })
    await send()
    await expect(at('phone-work-reply-problem')).toHaveText(MAYBE_SENT)
    await view.page.evaluate(() => { AbortSignal.timeout = () => new AbortController().signal })
    await send()
    await view.page.waitForTimeout(100)
    expect(typed).toEqual([])
    letThrough()
    await isSent()
    await view.page.waitForTimeout(1_000)
    expect(typed).toEqual(['Yes'])
})

test('T2037 the first one never reached the Mac: sent again it is typed', async () => {
    await network('away')
    await send()
    await expect(at('phone-work-reply-problem')).toHaveText(MAYBE_SENT)
    await network('fine')
    await send()
    await isSent()
    expect(typed).toEqual(['Yes'])
})

test('T2037 other words are another message', async () => {
    await network('answer lost')
    await send()
    await expect(at('phone-work-reply-problem')).toHaveText(MAYBE_SENT)
    await network('fine')
    await at('phone-work-reply-input').fill('Yes, all of it')
    await send()
    await isSent()
    expect(typed).toEqual(['Yes', 'Yes, all of it'])
    const [first, second] = await bodies()
    expect(second.sendId).not.toBe(first.sendId)
})

const loseTheAnswer = async (): Promise<void> => {
    await network('answer lost')
    await send()
    await expect(at('phone-work-reply-problem')).toHaveText(MAYBE_SENT)
    expect(typed).toEqual(['Yes'])
    await network('fine')
}

for (const [name, first] of [['came', 'answer lost'], ['never came', 'away']] as const) {
    test(`T2037 the app was restarted since the first one ${name}: nothing is typed, that is said, and the next press sends`, async () => {
        await network(first)
        await send()
        await expect(at('phone-work-reply-problem')).toHaveText(MAYBE_SENT)
        const before = [...typed]
        routes = freshRoutes()
        await list()
        await network('fine')
        await send()
        await expect(at('phone-work-reply-problem')).toHaveText(NOT_KNOWN)
        await expect(at('phone-work-reply-input')).toHaveValue('Yes')
        expect(typed).toEqual(before)
        await send()
        await isSent()
        expect(typed).toEqual([...before, 'Yes'])
    })
}

test('T2037 a retry that is long on its way to an app restarted since is not typed', async () => {
    await loseTheAnswer()
    routes = freshRoutes()
    await network('away')
    await send()
    await view.page.waitForTimeout(700)
    const retry = (await bodies())[1]
    expect((await post({ ...retry })).status).toBe('rejected')
    expect(typed).toEqual(['Yes'])
})

test('T2037 however many others were sent since, one that was typed or is being typed is known', async () => {
    await loseTheAnswer()
    let letThrough = (): void => undefined
    gate = new Promise((resolve) => { letThrough = resolve })
    const underway = post({ sendId: 'slow', text: 'Slow' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const other = newService()
    const mine = service
    service = other
    gate = Promise.resolve()
    for (let n = 0; n < 250; n++) await post({ sendId: `other-${n}` })
    other.forget('plan')
    service = mine
    const again = post({ sendId: 'slow', text: 'Slow' })
    letThrough()
    expect([(await underway).status, (await again).status]).toEqual(['sent', 'sent'])
    await send()
    await isSent()
    await view.page.waitForTimeout(1_000)
    expect(typed.filter((text) => text !== 'Again')).toEqual(['Yes', 'Slow'])
})

test('T2037 a refusal whose answer was lost is said when sent again, and the next press sends', async () => {
    const mine = service
    service = { send: async () => ({ status: 'rejected', reason: 'input_busy', message: 'Text is in the input box.' }) } as unknown as ConversationService
    await network('answer lost')
    await send()
    await expect(at('phone-work-reply-problem')).toHaveText(MAYBE_SENT)
    service = mine
    await network('fine')
    await send()
    await expect(at('phone-work-reply-problem')).toHaveText('Text is in the input box.')
    expect(typed).toEqual([])
    await send()
    await isSent()
    expect(typed).toEqual(['Yes'])
})

test('T2037 the first one failed on the Mac: sent again that is not known, and the next press sends', async () => {
    const mine = service
    service = { send: async () => { throw new Error('no') } } as unknown as ConversationService
    await send()
    await expect(at('phone-work-reply-problem')).toHaveText(MAYBE_SENT)
    service = mine
    await send()
    await expect(at('phone-work-reply-problem')).toHaveText(NOT_KNOWN)
    expect(typed).toEqual([])
    await send()
    await isSent()
    expect(typed).toEqual(['Yes'])
})

test('T2037 the first one comes after the one sent again: typed once, or not at all once the Mac said it does not know', async () => {
    await network('away')
    await send()
    await expect(at('phone-work-reply-problem')).toHaveText(MAYBE_SENT)
    await network('fine')
    await send()
    await isSent()
    expect((await post((await bodies())[0])).status).toBe('sent')
    expect(typed).toEqual(['Yes'])
    expect((await post({ sendId: 'late', run: 'before', again: true })).status).toBe('rejected')
    expect(await post({ sendId: 'late', run: 'before' })).toMatchObject({ status: 'rejected', message: NOT_KNOWN })
    expect(typed).toEqual(['Yes'])
})

test('T2037 a first send from a list read before the restart goes, and a message with no number is typed each time, as ever', async () => {
    routes = freshRoutes()
    await send()
    await isSent()
    expect([(await post({})).status, (await post({})).status]).toEqual(['sent', 'sent'])
    expect(typed).toEqual(['Yes', 'Again', 'Again'])
})

test('T2037 what stands in the terminal is neither in the answer to a numbered message nor kept with it; one with no number gets it as ever', async () => {
    inTerminal = 'half a thought'
    const refused = { status: 'rejected', reason: 'input_busy' }
    expect(await post({})).toMatchObject({ ...refused, draft: 'half a thought' })
    const first = await post({ sendId: 'n1' })
    expect.soft(first).toMatchObject(refused)
    expect.soft(first).not.toHaveProperty('draft')
    inTerminal = ''
    const again = await post({ sendId: 'n1', again: true })
    expect.soft(again).toMatchObject(refused)
    expect.soft(again).not.toHaveProperty('draft')
    expect(typed).toEqual([])
})
