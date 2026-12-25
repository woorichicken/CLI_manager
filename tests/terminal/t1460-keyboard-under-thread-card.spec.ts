import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1460 — In a narrow split pane a thread's card is drawn over the whole Chat. Stepping to that pane puts the keyboard in the
 * card the person sees, not in the message box under it, where what they type would go to the parent session.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useKeyboardShortcuts } from '@r/hooks/useKeyboardShortcuts'

Object.assign(window, { api: { onPluginFrameShortcut: () => () => {} } })
const nothing = () => {}
const session = (id: string) => ({ id, name: id, cwd: '/tmp', type: 'regular', createdAt: 1 })
const workspace = { id: 'w1', name: 'Work', path: '/tmp', sessions: [session('a'), session('b')], createdAt: 1 }
const card = new URLSearchParams(location.search).get('card')
const place = card === 'beside' ? { left: '60%', right: 0, top: 0, bottom: 0 } : { inset: 0 }
function Page() {
    const [index, setIndex] = useState(0)
    useKeyboardShortcuts({
        settings: {}, activeWorkspace: workspace, activeSession: null, workspacesInSidebarOrder: [workspace], splitLayout: { sessionIds: ['a', 'b'] }, activeSplitIndex: index,
        settingsOpen: false, fileSearchOpen: false, templates: [], onSetActiveSplitIndex: setIndex,
        onSelectSession: nothing, onStepTab: nothing, onTabAction: nothing, onSetFileSearchOpen: nothing, onSetFileSearchMode: nothing, onToggleSidebar: nothing,
        onSearchSessions: nothing, onToggleSettings: nothing, onToggleRelated: nothing, onToggleChecklists: nothing, onAddSession: nothing, onCloseSession: nothing,
        onClearSession: nothing, onRenameSession: nothing, onToggleMemo: nothing, onMemoAction: nothing, onOpenSessionPath: nothing, onToggleChatView: nothing,
        onFocusChatInput: nothing, onScrollPane: nothing, onToggleDictation: nothing, onFindInChat: nothing, onChatChip: nothing, onSessionHistory: nothing, onViewShortcut: nothing
    } as never)
    return <>
        <div data-session-id="a"><div className="xterm"><textarea className="xterm-helper-textarea" data-kind="terminal" /></div></div>
        <div data-session-id="b" style={{ position: 'relative', height: 200, width: 600 }}>
            <div className="xterm"><textarea className="xterm-helper-textarea" data-kind="terminal" /></div>
            <div className="chat-view" style={{ position: 'absolute', inset: 0, background: 'white' }}>
                <textarea data-app-shortcuts="true" data-kind="parent" style={{ position: 'absolute', left: 0, bottom: 0, width: '50%', height: 30, boxSizing: 'border-box' }} />
                <aside data-testid="chat-thread-panel" data-session-id="t" data-kind="card" tabIndex={-1} style={{ position: 'absolute', background: 'white', ...place }}>
                    {card !== 'empty' && <div className="chat-view" data-session-id="t"><textarea data-app-shortcuts="true" data-kind="thread" /></div>}
                </aside>
            </div>
        </div>
    </>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

async function stepTo(card: string): Promise<string | undefined> {
    const url = new URL(view.page.url())
    url.search = `?card=${card}`
    await view.page.goto(url.href)
    await view.page.locator('[data-session-id="a"] textarea').focus()
    await view.page.keyboard.press(`${MOD}+BracketRight`)
    await expect.poll(() => view.page.evaluate(() => document.activeElement?.closest('[data-session-id="a"]') === null)).toBe(true)
    await view.page.keyboard.type('hello')
    return view.page.evaluate(() => (document.activeElement as HTMLElement).dataset.kind)
}
const words = (kind: string): Promise<string> => view.page.locator(`textarea[data-kind="${kind}"]`).last().inputValue()

test('T1460 the card covers the Chat: the thread gets the keyboard', async () => {
    expect(await stepTo('covers')).toBe('thread')
    expect(await words('thread')).toBe('hello')
    expect(await words('parent')).toBe('')
})

test('T1460 a card without a message box: the words do not go under it', async () => {
    expect(await stepTo('empty')).toBe('card')
    expect(await words('parent')).toBe('')
})

test('T1460 the card is beside the Chat: the pane\'s own message box gets it, as before', async () => {
    expect(await stepTo('beside')).toBe('parent')
    expect(await words('parent')).toBe('hello')
})
