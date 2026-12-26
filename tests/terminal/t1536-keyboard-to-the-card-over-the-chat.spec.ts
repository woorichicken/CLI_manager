import fs from 'fs'
import path from 'path'
import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1536 — In a narrow pane a thread's card is drawn over the whole Chat. Giving that session's Chat the keyboard (its row in
 * the sidebar, ⌘⇧I) puts it in the card the person sees, and what is typed goes to the thread. In a wide pane the card is
 * beside the Chat, whose own message box gets it. The real ChatView with a stand-in transport.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'
import { sendChatCommand } from '@r/components/ChatView/chatContext'
import { setOpenThread } from '@r/components/ChatView/threadSelection'

const at = '2026-01-01T00:00:00.000Z'
const snapshot = (id: string) => ({ sessionId: id, sessionName: id, cwd: '/w', home: '/w', agent: 'claude', inputShown: true, working: false, truncated: false, totalTurns: 2, revision: 1,
    queued: [], unsent: [], metadata: {}, prompt: null, suggestion: null, turns: [{ role: 'user', ts: at, parts: [{ kind: 'text', text: 'hi' }] }, { role: 'assistant', ts: at, parts: [{ kind: 'text', text: 'answer' }] }] })
const sent: string[] = []
const thread = { childId: 'thread', name: 'A thread', turnTs: at, turnIndex: 1, forkedAt: 1, status: 'idle', lastActivityAt: 1, replies: 1 }
const transport = {
    getConversation: async (id: string) => snapshot(id),
    subscribe: () => () => {},
    send: async (id: string, text: string) => { sent.push(id + ': ' + text); return { status: 'sent' } },
    listCommands: async () => [],
    listBackgroundTasks: async () => ({ tasks: [] }),
    searchFiles: async () => [],
    getThreads: async (id: string) => id === 'parent' ? [thread] : [],
    subscribeThreads: () => () => {}
}
Object.assign(window, { sent, giveKeyboard: () => sendChatCommand('parent', 'focus'), api: new Proxy({}, { get: () => () => () => {} }) })
setOpenThread('parent', 'thread')
const width = Number(new URLSearchParams(location.search).get('width'))
createRoot(document.getElementById('root')!).render(<div data-session-id="parent" style={{ position: 'relative', display: 'flex', width, height: 500 }}>
    <ChatView sessionId="parent" transport={transport as never} onOpenTerminal={() => {}} />
</div>)
`

type Shown = Window & { sent: string[]; giveKeyboard(): boolean }
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const typeAfterFocus = async (width: number): Promise<string[]> => {
    const url = new URL(view.page.url())
    url.search = `?width=${width}`
    await view.page.goto(url.href)
    await view.page.addStyleTag({ content: fs.readFileSync(path.join(__dirname, '../../src/renderer/src/components/ChatView/chat.css'), 'utf8') })
    const card = view.page.getByTestId('chat-thread-panel')
    await expect(card.locator('textarea')).toBeVisible()
    await expect(view.page.locator('.chat-main textarea').first()).toBeVisible()
    expect(await view.page.evaluate(() => (window as unknown as Shown).giveKeyboard())).toBe(true)
    await view.page.keyboard.type('hello')
    await view.page.keyboard.press('Enter')
    await expect.poll(() => view.page.evaluate(() => (window as unknown as Shown).sent.length)).toBe(1)
    return view.page.evaluate(() => (window as unknown as Shown).sent)
}

test('T1536 the card covers the Chat: what is typed goes to the thread', async () => {
    expect(await typeAfterFocus(600)).toEqual(['thread: hello'])
})

test('T1536 the card is beside the Chat: its own message box gets the keyboard, as before', async () => {
    expect(await typeAfterFocus(1200)).toEqual(['parent: hello'])
})
