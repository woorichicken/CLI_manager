import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1353 — Stepping to a split pane that shows Chat puts the keyboard in its message box. Its terminal is still drawn
 * under the Chat: with the keyboard there, what the person types goes into the agent's own box, out of sight. A session that is
 * also a thread's card in another pane's Chat gets it in its own pane.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useKeyboardShortcuts } from '@r/hooks/useKeyboardShortcuts'

Object.assign(window, { api: { onPluginFrameShortcut: () => () => {} } })
const nothing = () => {}
const session = (id: string) => ({ id, name: id, cwd: '/tmp', type: 'regular', createdAt: 1 })
const workspace = { id: 'w1', name: 'Work', path: '/tmp', sessions: [session('a'), session('b'), session('c')], createdAt: 1 }
function Pane({ id, chat, card }: { id: string; chat: boolean; card?: string }) {
    return <div data-session-id={id} style={{ position: 'relative', height: 100 }}>
        <div className="xterm"><textarea className="xterm-helper-textarea" data-kind="terminal" /></div>
        {chat && <div className="chat-view" style={{ position: 'absolute', inset: 0, background: 'white' }}><textarea data-app-shortcuts="true" data-kind="chat" />
            {card && <aside data-testid="chat-thread-panel" data-session-id={card}><div className="chat-view" data-session-id={card}><textarea data-app-shortcuts="true" data-kind="card" /></div></aside>}
        </div>}
    </div>
}
function Page() {
    const [index, setIndex] = useState(0)
    const [cInChat, setCInChat] = useState(false)
    Object.assign(window, { showCInChat: () => setCInChat(true) })
    useKeyboardShortcuts({
        settings: {}, activeWorkspace: workspace, activeSession: null, workspacesInSidebarOrder: [workspace], splitLayout: { sessionIds: ['a', 'b', 'c'] }, activeSplitIndex: index,
        settingsOpen: false, fileSearchOpen: false, templates: [], onSetActiveSplitIndex: setIndex,
        onSelectSession: nothing, onStepTab: nothing, onTabAction: nothing, onSetFileSearchOpen: nothing, onSetFileSearchMode: nothing, onToggleSidebar: nothing,
        onSearchSessions: nothing, onToggleSettings: nothing, onToggleRelated: nothing, onToggleChecklists: nothing, onAddSession: nothing, onCloseSession: nothing,
        onClearSession: nothing, onRenameSession: nothing, onToggleMemo: nothing, onMemoAction: nothing, onOpenSessionPath: nothing, onToggleChatView: nothing,
        onFocusChatInput: nothing, onScrollPane: nothing, onToggleDictation: nothing, onFindInChat: nothing, onChatChip: nothing, onSessionHistory: nothing, onViewShortcut: nothing
    } as never)
    return <><Pane id="a" chat={false} /><Pane id="b" chat card="c" /><Pane id="c" chat={cInChat} /></>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
})
test.afterAll(async () => view.close())

const keyboardAt = (): Promise<string> =>
    view.page.evaluate(() => {
        const active = document.activeElement as HTMLElement
        return `${active.closest('[data-session-id]')?.getAttribute('data-session-id')} ${active.dataset.kind}`
    })

test('the next and the previous pane take the keyboard where the person can see it', async () => {
    await view.page.locator('[data-session-id="a"] textarea').focus()
    await view.page.keyboard.press(`${MOD}+BracketRight`)
    await expect.poll(keyboardAt).toBe('b chat')
    await view.page.keyboard.type('hello')
    expect(await view.page.locator('[data-session-id="b"] [data-kind="chat"]').inputValue()).toBe('hello')
    expect(await view.page.locator('[data-session-id="b"] [data-kind="terminal"]').inputValue()).toBe('')
    await view.page.keyboard.press(`${MOD}+BracketRight`)
    await expect.poll(keyboardAt).toBe('c terminal')
    await view.page.keyboard.press(`${MOD}+BracketLeft`)
    await expect.poll(keyboardAt).toBe('b chat')
    await view.page.keyboard.press(`${MOD}+BracketLeft`)
    await expect.poll(keyboardAt).toBe('a terminal')
})

test('a session shown as Chat in its own pane takes it there, not in its card', async () => {
    await view.page.reload()
    await expect(view.page.locator('[data-kind="terminal"]')).toHaveCount(3)
    await view.page.evaluate(() => (window as unknown as { showCInChat: () => void }).showCInChat())
    await expect(view.page.locator('[data-kind="chat"]')).toHaveCount(2)
    await view.page.locator('[data-session-id="a"] textarea').focus()
    await view.page.keyboard.press(`${MOD}+BracketRight`)
    await expect.poll(keyboardAt).toBe('b chat')
    await view.page.keyboard.press(`${MOD}+BracketRight`)
    await expect.poll(keyboardAt).toBe('c chat')
})
