import { test, expect } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'
import { ThreadPanel } from '@r/components/ChatView/ThreadPanel'
import { useKeyboardShortcuts } from '@r/hooks/useKeyboardShortcuts'

const did: string[] = []
Object.assign(window, { did, api: { onPluginFrameShortcut: () => () => {} } })
const turns = Array.from({ length: 30 }, (_, i) => ({
    role: 'user', ts: new Date(i * 1000).toISOString(), parts: [{ kind: 'text', text: 'Line ' + i }],
    via: i === 2 ? { kind: 'api' } : undefined
}))
function transport(which: string) {
    return {
        getConversation: async () => ({
            sessionId: 'shown', agent: 'claude', turns, totalTurns: turns.length, truncated: false,
            working: false, inputShown: true, prompt: null, queued: [], meta: null, revision: 1
        }),
        subscribe: () => () => {}, listCommands: async () => [], searchFiles: async () => [],
        listBackgroundTasks: async () => ({ tasks: [], moreRunning: 0, serverTime: 1 }),
        dictation: {
            status: async () => ({ available: true, reason: null, locale: 'en_US', speech: 'authorized', mic: 'authorized' }),
            start: async () => { did.push('mic ' + which); return { status: 'started', id: 1 } },
            stop: async () => {}, cancel: async () => {}, report: async () => {}, onEvent: () => () => {}
        }
    }
}
function Page() {
    const behind = () => did.push('behind')
    useKeyboardShortcuts({
        settings: {}, activeSession: { id: 'covered' }, pageTabInFront: true,
        onToggleMemo: id => did.push('toggle ' + id),
        onMemoAction: (action, id) => did.push(action + ' ' + id),
        onToggleChatView: behind, onFocusChatInput: behind, onScrollPane: behind,
        onToggleDictation: behind, onFindInChat: behind, onChatChip: behind,
        onClearSession: behind, onOpenSessionPath: behind
    } as never)
    return <>
        <style>{'.chat-scroll {height: 90px; overflow: auto} .chat-scroll::after {content: ""; display: block; height: 600px}'}</style>
        <section hidden><ChatView sessionId="shown" focusOnShow={false} transport={transport('behind')} /></section>
        <div data-board-page data-active="true">
            <button id="outside">Work</button>
            <ThreadPanel session thread={{childId:'shown', name:'Shown'}} onClose={() => {}} onOpenSession={() => {}}>
                <ChatView sessionId="shown" inPanel transport={transport('panel')} />
            </ThreadPanel>
        </div>
    </>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

test('T1890 Work and Map shortcuts stay in the focused panel even with another Chat of the same session behind it', async () => {
    const view = await openComponentPage(ENTRY)
    try {
        const { page } = view
        const panel = page.locator('[data-session-peek]')
        const box = panel.getByTestId('chat-composer')
        const scroll = panel.getByTestId('chat-scroll')
        const press = (key: string) => page.keyboard.press(`${MOD}+${key}`)
        const did = () => page.evaluate(() => (window as unknown as { did: string[] }).did)
        await expect(panel.getByTestId('chat-dictation')).toBeVisible()
        await page.locator('#outside').focus()
        for (const key of ['Shift+d', 'f', 'Alt+m', 'j', 'Alt+n']) await press(key)
        expect(await did()).toEqual([])
        await expect(page.getByTestId('chat-find')).toHaveCount(0)
        await box.focus()
        await press('f')
        await expect(panel.getByTestId('chat-find-input')).toBeFocused()
        await expect(page.getByTestId('chat-find')).toHaveCount(1)
        await press('Shift+i')
        await expect(box).toBeFocused()
        await press('Alt+m')
        await expect(scroll).toHaveAttribute('data-only-mine', 'true')
        await expect(page.locator('[data-only-mine="true"]')).toHaveCount(1)
        await press('Alt+m')
        await press('Alt+g')
        await expect(panel.getByTestId('chat-hide-agents')).toHaveAttribute('aria-pressed', 'true')
        const bottom = await scroll.evaluate(el => {
            el.scrollTop = el.scrollHeight
            return el.scrollTop
        })
        expect(bottom).toBeGreaterThan(0)
        await press('Shift+PageUp')
        expect(await scroll.evaluate(el => el.scrollTop)).toBeLessThan(bottom)
        await press('Shift+PageDown')
        expect(await scroll.evaluate(el => el.scrollTop)).toBe(bottom)
        for (const key of ['Shift+m', 'k', 'Shift+o', 'Shift+e', 'j', 'Alt+n', 'Shift+d']) await press(key)
        await expect.poll(did).toEqual(['toggle shown', 'memoNewPage shown', 'mic panel'])
    } finally {
        await view.close()
    }
})
