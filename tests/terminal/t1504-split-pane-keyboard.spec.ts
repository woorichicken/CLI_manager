import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1504 — which split pane ⌘W ends, with the real message box, answer and shortcuts: the one the keyboard is in. Stop, ★ and Reply
 * in thread leave the keyboard in the pane being typed in; a file dropped on the other pane's Chat takes it there.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useKeyboardShortcuts } from '@r/hooks/useKeyboardShortcuts'
import { useSplitPanePress } from '@r/hooks/useSplitPanePress'
import { sessionInputOnScreen, setActiveSplitSession, trackSessionInputFocus } from '@r/utils/sessionInputFocus'
import { Composer } from '@r/components/ChatView/Composer'
import { ChatTurn } from '@r/components/ChatView/ChatTurn'

const nothing = () => {}
trackSessionInputFocus()
Object.assign(window, { api: { onPluginFrameShortcut: () => () => {} }, ended: [], pressed: [], goBack: () => sessionInputOnScreen()?.focus() })
const session = (id) => ({ id, name: id, cwd: '/tmp', type: 'regular', createdAt: 1 })
const workspace = { id: 'w1', name: 'Work', path: '/tmp', sessions: [session('a'), session('b')], createdAt: 1 }
const turn = { role: 'assistant', ts: '2026-12-25T01:00:00.000Z', parts: [{ kind: 'text', text: 'an answer' }] }
const PANES = ['a', 'b']
const did = (id, what) => window.pressed.push(id + ' ' + what)
function Box({ id, working }) {
    return <Composer sessionId={id} transport={{}} agentName="Claude" codex={false} working={working} promptOptions={null} pendingPick={false} onPick={nothing}
        onConfirmPick={nothing} onCancelPick={nothing} preferences={{}} autoFocus={false} onSend={async () => ({ status: 'sent' })} onInterrupt={async () => { did(id, 'chat-stop'); return null }} />
}
function Pane({ id, working }) {
    return <div data-session-pane={id} data-session-id={id} style={{ position: 'relative', width: 420 }}>
        <div className="chat-view" tabIndex={-1} data-session-id={id}>
            <ChatTurn turn={turn} last working={false} waiting={false} agent="claude" index={0} sessionId={id} onStar={() => did(id, 'chat-star')} onFork={() => did(id, 'chat-fork')}
                onReply={() => document.querySelector('[data-session-pane="' + id + '"] textarea').focus()} />
            <Box id={id} working={working} />
            {id === 'a' && <aside data-testid="chat-thread-panel" data-session-id="b"><div className="chat-view" data-session-id="b"><Box id="b" working={false} /></div></aside>}
        </div>
    </div>
}
function Page() {
    const [index, setIndex] = useState(0)
    setActiveSplitSession(PANES[index])
    useSplitPanePress(PANES, index, setIndex)
    useKeyboardShortcuts({
        settings: {}, activeWorkspace: workspace, activeSession: null, workspacesInSidebarOrder: [workspace], splitLayout: { sessionIds: PANES }, activeSplitIndex: index,
        settingsOpen: false, fileSearchOpen: false, templates: [], onSetActiveSplitIndex: setIndex, onCloseSession: (_w, id) => window.ended.push(id),
        onSelectSession: nothing, onStepTab: nothing, onTabAction: nothing, onSetFileSearchOpen: nothing, onSetFileSearchMode: nothing, onToggleSidebar: nothing,
        onSearchSessions: nothing, onToggleSettings: nothing, onToggleRelated: nothing, onToggleChecklists: nothing, onAddSession: nothing,
        onClearSession: nothing, onRenameSession: nothing, onToggleMemo: nothing, onMemoAction: nothing, onOpenSessionPath: nothing, onToggleChatView: nothing,
        onFocusChatInput: nothing, onScrollPane: nothing, onToggleDictation: nothing, onFindInChat: nothing, onChatChip: nothing, onSessionHistory: nothing, onViewShortcut: nothing
    })
    return <><button data-testid="elsewhere">elsewhere</button><div data-active={PANES[index]} style={{ display: 'flex' }}><Pane id="a" working={false} /><Pane id="b" working /></div></>
}
createRoot(document.getElementById('root')).render(<Page />)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
    await expect(box('b')).toBeVisible()
})
test.afterAll(async () => view.close())

const inPane = (id: string) => view.page.locator(`[data-session-pane="${id}"]`)
const box = (id: string) => inPane(id).getByTestId('chat-composer').first()
const cardBox = () => view.page.getByTestId('chat-thread-panel').getByTestId('chat-composer')
const active = () => view.page.locator('[data-active]').getAttribute('data-active')
const seen = (what: 'ended' | 'pressed') => view.page.evaluate((key) => (window as unknown as Record<string, string[]>)[key], what)

for (const button of ['chat-stop', 'chat-star', 'chat-fork']) {
    for (const typesOn of [true, false]) {
        test(`T1504 ${button} pressed in the other pane, ${typesOn ? 'typing on' : 'nothing more typed'}: ⌘W ends the pane with the keyboard`, async () => {
            await box('a').click()
            await view.page.keyboard.type('one ')
            await inPane('b').getByTestId(button).click({ force: true })
            expect(await seen('pressed')).toEqual([`b ${button}`])
            if (typesOn) await view.page.keyboard.type('two')
            await expect(box('a')).toHaveValue(typesOn ? 'one two' : 'one ')
            expect(await active()).toBe('a')
            await view.page.keyboard.press('Meta+w')
            expect(await seen('ended')).toEqual(['a'])
        })
    }
}

test('T1504 a press on an answer, its Reply and Tab take the keyboard and the active pane along', async () => {
    await box('a').click()
    await inPane('b').getByTestId('chat-answer').click()
    await expect.poll(active, { message: 'the answer' }).toBe('b')
    await box('a').click()
    await expect.poll(active).toBe('a')
    await inPane('b').getByTestId('chat-reply').click()
    await expect(box('b')).toBeFocused()
    await expect.poll(active, { message: 'Reply' }).toBe('b')
    await box('a').click()
    await expect.poll(active).toBe('a')
    const at = () => view.page.evaluate(() => document.activeElement?.closest('[data-session-pane]')?.getAttribute('data-session-pane'))
    for (let i = 0; i < 40 && (await at()) !== 'b'; i++) await view.page.keyboard.press('Tab')
    await expect.poll(active, { message: 'Tab' }).toBe('b')
})

test('T1504 the keyboard moved by itself changes nothing until something is typed there', async () => {
    await box('a').click()
    await view.page.getByTestId('elsewhere').click()
    await box('b').evaluate((element: HTMLElement) => element.focus())
    expect(await active()).toBe('a')
    await view.page.keyboard.type('x')
    await expect.poll(active).toBe('b')
})

test('T1504 the keyboard goes back to the thread\'s card it was in, with the thread in a pane of its own too', async () => {
    await box('b').click()
    await cardBox().click()
    await expect.poll(active).toBe('a')
    await view.page.getByTestId('elsewhere').focus()
    await view.page.evaluate(() => (window as unknown as { goBack: () => void }).goBack())
    await expect(cardBox()).toBeFocused()

    // a pane chosen since still wins
    await view.page.getByTestId('elsewhere').focus()
    await inPane('b').getByTestId('chat-answer').click()
    await view.page.evaluate(() => { (document.activeElement as HTMLElement).blur(); (window as unknown as { goBack: () => void }).goBack() })
    await expect(box('b')).toBeFocused()
})
