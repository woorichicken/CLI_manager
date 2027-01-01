import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2220 — A message of files alone belongs to the conversation they were attached in, as written words do: in another one
 * the first press asks, and while the conversation is not known. In its own it goes at once.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'

const sent = []
let changed = () => {}, revision = 0, target = 'A', held = null, heldSend = null, refuse = false, failing = false
const transport = {
    getConversation: async (sessionId) => {
        if (held) await held
        if (failing) throw new Error('not read')
        return { sessionId, agent: 'claude', draftTarget: target ?? undefined, working: false, inputShown: true, revision,
            turns: [{ role: 'assistant', ts: '2026-01-01T00:00:00Z', parts: [{ kind: 'text', text: 'Answer ' + target }] }],
            totalTurns: 1, truncated: false, queued: [], meta: null, prompt: null }
    },
    subscribe: (_, fn) => { changed = () => fn(++revision); return () => {} },
    send: async (_, text, options) => {
        if (heldSend) await heldSend
        if (options?.draftTarget !== undefined && options.draftTarget !== target) return { status: 'rejected', reason: 'conversation_changed', currentTarget: target, message: 'changed' }
        if (refuse) return { status: 'rejected', reason: 'not_running', message: 'The agent is not running.' }
        sent.push([text, options?.draftTarget ?? null])
        return { status: 'sent' }
    },
    attachFile: async (_, file) => ({ status: 'attached', path: '/w/' + file.name }),
    listCommands: async () => [], listBackgroundTasks: async () => ({ tasks: [] }), searchFiles: async () => []
}
const root = createRoot(document.getElementById('root'))
const show = (id) => root.render(<div key={id} data-testid={'chat-of-' + id}><ChatView sessionId={id} transport={transport} onOpenTerminal={() => {}} /></div>)
Object.assign(window, { sent, show,
    showTwice: (id) => root.render(['one', 'two'].map(key => <ChatView key={key} sessionId={id} transport={transport} onOpenTerminal={() => {}} />)),
    failReads: () => { failing = true }, become: (next) => { target = next },
    holdSend: () => { heldSend = new Promise(done => { window.releaseSend = () => { heldSend = null; done() } }) },
    update: (next) => { target = next; changed() },
    hold: () => { held = new Promise(done => { window.release = () => { held = null; done() } }) },
    refusing: (on) => { refuse = on } })
root.render(<p>ready</p>)
`

let view: ComponentPage
const run = <T>(code: string): Promise<T> => view.page.evaluate(code) as Promise<T>
const field = () => view.page.getByTestId('chat-composer')
const files = () => view.page.getByTestId('chat-attachment')
const note = () => view.page.getByTestId('chat-composer-note')
const answer = (of: string): Promise<void> => expect(view.page.getByTestId('chat-answer')).toContainText(`Answer ${of}`)
const attach = async (): Promise<void> => {
    await view.page.getByTestId('chat-attach-input').setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('plan') })
    await expect(files()).toHaveAttribute('data-state', 'ready')
}
const over = async (to: string): Promise<void> => {
    await run(`update('${to}')`)
    await answer(to)
}
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await run('localStorage.clear()')
    await view.page.reload()
    await run(`show('s')`)
    await answer('A')
})
test.afterAll(async () => view?.close())

test('T2220 files alone ask once before they go to another conversation', async () => {
    await attach()
    await over('B')
    await field().press('Enter')
    await expect(note()).toContainText('The conversation changed. Send again to send here.')
    expect(await run('sent')).toEqual([])
    await expect(files()).toHaveCount(1)
    await field().press('Enter')
    await expect.poll(() => run('sent')).toEqual([['@/w/plan.txt', 'B']])
    await expect(files()).toHaveCount(0)
})

test('T2220 files alone go at once to the conversation they were attached in', async () => {
    await attach()
    await field().press('Enter')
    await expect.poll(() => run('sent')).toEqual([['@/w/plan.txt', 'A']])
    await attach()
    await over('B')
    await over('A')
    await field().press('Enter')
    await expect.poll(() => run('sent')).toEqual([['@/w/plan.txt', 'A'], ['@/w/plan.txt', 'A']])
})

test('T2220 files of two conversations ask in either one', async () => {
    await attach()
    await over('B')
    await view.page.getByTestId('chat-attach-input').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
    await expect(files()).toHaveCount(2)
    await expect(files().last()).toHaveAttribute('data-state', 'ready')
    await over('A')
    await field().press('Enter')
    await expect(note()).toContainText('The conversation changed. Send again to send here.')
    await over('B')
    await field().press('Enter')
    await expect(note()).toContainText('The conversation changed. Send again to send here.')
    expect(await run('sent')).toEqual([])
    await field().press('Enter')
    await expect.poll(() => run('sent')).toEqual([['@/w/plan.txt @/w/notes.txt', 'B']])
})

const openAgainUnread = async (): Promise<void> => {
    await run(`show('other')`)
    await expect(files()).toHaveCount(0)
    await run(`hold(); show('s')`)
    await expect(files()).toHaveCount(1)
}

test('T2220 files alone sent before their chat is read ask once, and go to their conversation', async () => {
    await attach()
    await openAgainUnread()
    await field().press('Enter')
    await expect(note()).toContainText('Conversation unknown. Send again to send here.')
    await run('release()')
    await answer('A')
    expect(await run('sent')).toEqual([])
    await field().press('Enter')
    await expect.poll(() => run('sent')).toEqual([['@/w/plan.txt', 'A']])
})

test('T2220 files alone can be sent when the conversation cannot be read', async () => {
    await attach()
    await run(`show('other')`)
    await expect(files()).toHaveCount(0)
    await run(`failReads(); show('s')`)
    await expect(files()).toHaveCount(1)
    await field().press('Enter')
    await field().press('Enter')
    await expect.poll(() => run('sent')).toEqual([['@/w/plan.txt', null]])
    await expect(files()).toHaveCount(0)
})

test('T2220 a file attached again after the press does not go by itself', async () => {
    await attach()
    await openAgainUnread()
    await field().press('Enter')
    if (await files().count()) await files().getByRole('button').last().click()
    await expect(files()).toHaveCount(0)
    await attach()
    const before = await run('sent.length')
    await run(`become('B'); release()`)
    await answer('B')
    await view.page.waitForTimeout(500)
    expect(await run('sent.length')).toBe(before)
    await expect(files()).toHaveCount(1)
})

test('T2220 files alone sent from two boxes of one session go once', async () => {
    await attach()
    await run(`show('other')`)
    await expect(files()).toHaveCount(0)
    await run(`hold(); showTwice('s')`)
    await expect(field()).toHaveCount(2)
    for (const box of [0, 1]) await field().nth(box).press('Enter')
    await run('release()')
    await expect(view.page.getByTestId('chat-answer')).toHaveCount(2)
    await view.page.waitForTimeout(500)
    for (const box of [0, 1]) await field().nth(box).press('Enter')
    await expect.poll(() => run('sent.length')).toBe(1)
    await view.page.waitForTimeout(300)
    expect(await run('sent.length')).toBe(1)
})

test('T2220 files attached before the conversation is known go without asking', async () => {
    await run(`show('other')`)
    await run(`hold(); show('s')`)
    await expect(view.page.getByTestId('chat-answer')).toHaveCount(0)
    await attach()
    await run('release()')
    await answer('A')
    await field().press('Enter')
    await expect.poll(() => run('sent')).toEqual([['@/w/plan.txt', 'A']])
})

test('T2220 files refused after that question do not ask it again', async () => {
    await attach()
    await over('B')
    await field().press('Enter')
    await expect(note()).toContainText('The conversation changed.')
    await run('refusing(true)')
    await field().press('Enter')
    await expect(note()).toContainText('The agent is not running.')
    await expect(files()).toHaveCount(1)
    await run('refusing(false)')
    await field().press('Enter')
    await expect.poll(() => run('sent')).toEqual([['@/w/plan.txt', 'B']])
})

test('T2220 blanks typed beside files of another conversation are no words of this one', async () => {
    await attach()
    await over('B')
    await field().fill('   ')
    await field().press('Enter')
    await expect(note()).toContainText('The conversation changed.')
    expect(await run('sent')).toEqual([])
})

test('T2220 files refused while the conversation is not known keep the one they were attached in', async () => {
    await attach()
    await run('update(null)')
    await answer('null')
    await field().press('Enter')
    await expect(note()).toContainText('Conversation unknown.')
    await run('refusing(true)')
    await field().press('Enter')
    await expect(note()).toContainText('The agent is not running.')
    await run('refusing(false)')
    await over('C')
    await field().press('Enter')
    await expect(note()).toContainText('The conversation changed.')
    expect(await run('sent')).toEqual([])
})

test('T2220 blanks written beside files attached before the conversation was known belong to that conversation', async () => {
    await run(`show('other')`)
    await run(`hold(); show('s')`)
    await expect(view.page.getByTestId('chat-answer')).toHaveCount(0)
    await attach()
    await run('release()')
    await answer('A')
    await field().fill('   ')
    await over('B')
    await field().press('Enter')
    await expect(note()).toContainText('The conversation changed.')
    expect(await run('sent')).toEqual([])
})

test('T2220 words written in another conversation beside files of the first one ask before both go', async () => {
    await attach()
    await over('B')
    await field().fill('look at this')
    await field().press('Enter')
    await expect(note()).toContainText('The conversation changed.')
    expect(await run('sent')).toEqual([])
    await field().press('Enter')
    await expect.poll(() => run('sent.length')).toBe(1)
    expect(await run('sent[0][1]')).toBe('B')
})

test('T2220 files refused after their chat was left can be sent from its box while the conversation cannot be read', async () => {
    await attach()
    await run('holdSend(); refusing(true)')
    await field().press('Enter')
    await expect(files()).toHaveCount(0)
    await run(`show('other')`)
    await expect(view.page.getByTestId('chat-of-other')).toBeVisible()
    await run('releaseSend()')
    await expect.poll(() => run(`JSON.parse(localStorage.getItem('chat-drafts') ?? '{}').s ?? ''`)).toContain('plan.txt')
    await run(`refusing(false); failReads(); show('s')`)
    await expect(field()).toContainText('plan.txt')
    await field().press('Enter')
    await expect.poll(() => run('sent')).toEqual([['@/w/plan.txt', null]])
})
