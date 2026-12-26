import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { ANSWER_CUT_SHORT, ANSWER_REFUSED, CHAT_REFUSED, INPUT_REFUSED } from './fixtures/screen-behind-words'

/**
 * T1546 — A message refused because the app's copy of the screen is behind the terminal: whoever sent it reads why and
 * that the terminal is the place to go on, and the words are still in the box, however often it is refused. The Chat on
 * the Mac, the phone's, and a bot's Wake line on its screen and in the sidebar, drawn with stand-in answers (that the
 * services give these answers is in the unit spec of the same number).
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'
import { BotDetail } from '@r/components/Bots/BotDetail'
import { SidebarBotRow } from '@r/components/Sidebar/SidebarBotRow'
import { SessionScreen } from '@r/phone/SessionScreen'

const at = '2026-01-01T00:00:00.000Z'
const chatRefused = ${JSON.stringify({ status: 'rejected', reason: 'no_input_line', message: CHAT_REFUSED })}
const wakeRefused = ${JSON.stringify({ ok: false, message: INPUT_REFUSED })}
const sent: string[] = []
const opened: string[] = []
const waiting = new URLSearchParams(location.search).has('waiting')
const asked = new URLSearchParams(location.search).get('asked')
const answerRefused = { status: 'rejected', reason: 'not_answerable', message: asked === 'part' ? ${JSON.stringify(ANSWER_CUT_SHORT)} : ${JSON.stringify(ANSWER_REFUSED)} }
const prompt = asked && { agent: 'claude', kind: 'question', question: 'Which colour?', context: [], multi: false, answerable: true, dialog: 'd', signature: 'p',
    options: ['Red', 'Blue'].map((label, index) => ({ index, number: index + 1, label, selected: index === 0 })) }
const snapshot = (id: string) => ({ sessionId: id, sessionName: id, cwd: '/w', home: '/w', agent: 'claude', inputShown: true, working: false, truncated: false, totalTurns: 1, revision: 1,
    queued: waiting ? [{ id: 'q1', text: 'for later', at: 1 }] : [], unsent: [], metadata: {}, prompt, suggestion: null, turns: [{ role: 'user', ts: at, parts: [{ kind: 'text', text: 'hi' }] }],
    ...(waiting ? { queueHeld: { reason: 'screen_behind', message: chatRefused.message } } : {}) })
const refuse = (text: string) => { sent.push(text); return chatRefused }
const transport = {
    getConversation: async (id: string) => snapshot(id), subscribe: () => () => {}, send: async (_id: string, text: string) => refuse(text), listCommands: async () => [],
    listBackgroundTasks: async () => ({ tasks: [] }), searchFiles: async () => [], getThreads: async () => [], subscribeThreads: () => () => {}, answerPrompt: async () => { sent.push('answer'); return answerRefused }
}
const wake = async (...given: string[]) => { sent.push(given.at(-1)!); return wakeRefused }
const api = { wakeBot: wake }
Object.assign(window, {
    sent, opened,
    api: new Proxy(api, { get: (all: any, name: string) => all[name] ?? (name.startsWith('on') ? () => () => {} : async () => null) }),
    WebSocket: class extends EventTarget { send() {} close() {} },
    fetch: async (address: string, init?: RequestInit) => {
        // each route's own shape, as phoneApi.ts answers it
        const routes: Record<string, () => unknown> = {
            conversation: () => snapshot('s1'), commands: () => ({ commands: [] }), threads: () => ({ threads: [] }), background: () => ({ tasks: [] }),
            files: () => ({ files: [] }), mentions: () => ({ sessions: [] }), 'draft-to-terminal': () => ({ status: 'placed' }), 'draft-from-terminal': () => ({ status: 'empty' }),
            send: () => refuse(JSON.parse(String(init!.body)).text), answer: () => { sent.push('answer'); return answerRefused }
        }
        const route = routes[String(address).split('?')[0].split('/').at(-1)!]
        return new Response(JSON.stringify(route ? route() : { error: 'not_found' }), { status: route ? 200 : 404, headers: { 'Content-Type': 'application/json' } })
    }
})
const none = () => {}
const bot = { key: 'scout', name: 'scout', awake: true, openItems: 0, needsYou: 0, memory: { lines: 1, canUndo: true, changedSinceTidy: false }, memoryProblem: null, details: null, detailsProblem: null, crons: [], cronsProblem: null, items: [], itemsProblem: null, webhooks: null, webhooksProblem: null }
const actions = { onTalk: async () => null, onWake: wake, onUndo: async () => null, onRefresh: async () => {} }
const row = { bot: { name: 'scout', memory: null }, sessionId: 's1', active: false, opening: false, revealed: false, onOpen: none, needsYou: 0, openItems: 0, itemsOpen: false, onItems: none, onSettings: none, onContextMenu: none, fontSize: 13 }
const places: Record<string, JSX.Element> = {
    mac: <div data-session-id="s1" style={{ display: 'flex', width: 900, height: 500 }}><ChatView sessionId="s1" transport={transport as never} onOpenTerminal={() => opened.push('terminal')} /></div>,
    phone: <SessionScreen session={{ id: 's1', name: 'Session', workspaceId: 'w', workspaceName: 'Work', agent: 'claude', state: 'idle' } as never} lens="chat" role="drive" onLens={(lens) => opened.push(lens)} onMenu={none} showMenuButton={false} />,
    bot: <BotDetail bot={bot as never} actions={actions as never} section={null} />,
    sidebar: <SidebarBotRow {...(row as any)} waking onWakeDone={() => opened.push('closed')} />
}
createRoot(document.getElementById('root')!).render(places[new URLSearchParams(location.search).get('at') ?? 'bot'])
`

type Shown = Window & { sent: string[]; opened: string[] }
let view: ComponentPage
/** An error while drawing leaves the page empty: said by `show`, not by the first thing a test looks for. */
let pageErrors: string[] = []
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.on('pageerror', (error) => pageErrors.push(error.message))
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const DRAWN = { mac: '[data-testid="chat-composer"]', phone: '[data-testid="chat-composer"]', bot: '[data-bot-wake-input]', sidebar: '[data-sidebar-bot-wake-input]' }
const show = async (search: string): Promise<void> => {
    const url = new URL(view.page.url())
    url.search = search
    pageErrors = []
    // words left in the box by the case before are a draft, and a number typed over one is asked about once more
    await view.page.evaluate(() => localStorage.clear())
    await view.page.goto(url.href)
    const drawn = view.page.locator(DRAWN[url.searchParams.get('at') as keyof typeof DRAWN])
    await expect(async () => {
        expect({ errors: pageErrors, drawn: await drawn.count() }).toEqual({ errors: [], drawn: 1 })
    }).toPass({ timeout: 5_000 })
}
const list = (name: 'sent' | 'opened'): Promise<string[]> => view.page.evaluate((key) => (window as unknown as Shown)[key], name)

for (const place of ['mac', 'phone']) {
    test(`T1546 the Chat (${place}): why, the way to the Terminal, and the words, each time it is refused`, async () => {
        await show(`?at=${place}`)
        const box = view.page.getByTestId('chat-composer')
        const note = view.page.getByTestId('chat-composer-note')
        await box.fill('words I wrote')
        for (const times of [1, 2]) {
            await view.page.getByTestId('chat-send').click()
            await expect.poll(() => list('sent')).toEqual(Array(times).fill('words I wrote'))
            await expect(note).toContainText(CHAT_REFUSED)
            await expect(box).toHaveValue('words I wrote')
        }
        await view.page.getByTestId('chat-composer-open-terminal').click()
        expect(await list('opened')).toEqual(['terminal'])
    })

    test(`T1546 the Chat (${place}): a message that waits its turn says the same and stays`, async () => {
        await show(`?at=${place}&waiting`)
        const held = view.page.getByTestId('chat-queued-held')
        await expect(held).toContainText("this app cannot read the terminal's screen right now")
        await expect(view.page.getByText('for later')).toBeVisible()
        await view.page.getByTestId('chat-queued-open-terminal').click()
        expect(await list('opened')).toEqual(['terminal'])
    })

    for (const [asked, words] of [['none', ANSWER_REFUSED], ['part', ANSWER_CUT_SHORT]]) {
        test(`T1546 the card (${place}): why it was not answered, ${asked === 'part' ? 'when a part of it went' : 'when nothing went'}, also by its number`, async () => {
            await show(`?at=${place}&asked=${asked}`)
            const why = view.page.getByTestId('chat-prompt-error')
            await view.page.getByTestId('chat-prompt-option').nth(1).click()
            await expect(why).toHaveText(words)
            await show(`?at=${place}&asked=${asked}`)
            await view.page.getByTestId('chat-composer').fill('2')
            await view.page.getByTestId('chat-send').click()
            await view.page.getByTestId('chat-prompt-confirm').click()
            await expect(why).toHaveText(words)
            expect(await list('sent')).toEqual(['answer'])
        })
    }
}

for (const [place, input, send, said] of [
    ['bot', '[data-bot-wake-input]', '[data-bot-wake-send]', '[data-bot-detail-message]'],
    ['sidebar', '[data-sidebar-bot-wake-input]', '[data-sidebar-bot-wake-send]', '[data-sidebar-bot-message]']
]) {
    test(`T1546 Wake (${place}): why, where to go on, and the line, each time it is refused`, async () => {
        await show(`?at=${place}`)
        const box = view.page.locator(input)
        await box.fill('look at the queue')
        for (const times of [1, 2]) {
            await view.page.locator(send).click()
            await expect.poll(() => list('sent')).toEqual(Array(times).fill('look at the queue'))
            await expect(view.page.locator(said)).toHaveText(INPUT_REFUSED)
            await expect(box).toHaveValue('look at the queue')
        }
        expect(await list('opened')).toEqual([])
    })
}
