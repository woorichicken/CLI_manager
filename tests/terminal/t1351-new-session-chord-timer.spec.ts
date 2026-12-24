import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1351 — ⌘T waits half a second for a template's digit and then opens a plain terminal. A render in that half second
 * (another session's name or state changing) must not stop the wait: the key would do nothing, and the next letter
 * typed into a terminal would open the session instead. A held ⌘T is one press.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useKeyboardShortcuts } from '@r/hooks/useKeyboardShortcuts'

const opened: string[] = []
const typed: string[] = []
Object.assign(window, { opened, typed, api: { onPluginFrameShortcut: () => () => {} } })
window.addEventListener('keydown', (event) => { if (!event.metaKey && !event.ctrlKey) typed.push(event.key) })

const nothing = () => {}
function Page() {
    const [names, setNames] = useState(0)
    Object.assign(window, { render: () => setNames((now) => now + 1) })
    const session = { id: 's1', name: 'One ' + names, cwd: '/tmp', type: 'regular', createdAt: 1 }
    const workspace = { id: 'w1', name: 'Work', path: '/tmp', sessions: [session], createdAt: 1 }
    useKeyboardShortcuts({
        settings: {}, activeWorkspace: workspace, activeSession: session, workspacesInSidebarOrder: [workspace], splitLayout: null, activeSplitIndex: 0,
        settingsOpen: false, fileSearchOpen: false, templates: [{ id: 't1', name: 'Claude', command: 'claude' }],
        onSelectSession: nothing, onStepTab: nothing, onTabAction: nothing, onSetActiveSplitIndex: nothing, onSetFileSearchOpen: nothing, onSetFileSearchMode: nothing,
        onToggleSidebar: nothing, onSearchSessions: nothing, onToggleSettings: nothing, onToggleRelated: nothing, onToggleChecklists: nothing,
        onAddSession: (_workspace, template) => opened.push(template?.name ?? 'plain'),
        onCloseSession: nothing, onClearSession: nothing, onRenameSession: nothing, onToggleMemo: nothing, onMemoAction: nothing, onOpenSessionPath: nothing,
        onToggleChatView: nothing, onFocusChatInput: nothing, onScrollPane: nothing, onToggleDictation: nothing, onFindInChat: nothing, onChatChip: nothing,
        onSessionHistory: nothing, onViewShortcut: nothing
    } as never)
    return <p>{names}</p>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

const NEW_SESSION = process.platform === 'darwin' ? 'Meta+t' : 'Control+t'
const CHORD_MS = 500
type Probe = { opened: string[]; typed: string[]; render: () => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.locator('p')).toHaveText('0')
})
test.afterAll(async () => view.close())

const opened = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Probe).opened)
const typed = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Probe).typed)
const render = (): Promise<void> => view.page.evaluate(() => (window as unknown as Probe).render())

test('a plain terminal opens after the wait, also when the app renders meanwhile', async () => {
    await view.page.keyboard.press(NEW_SESSION)
    await render()
    await expect(view.page.locator('p')).toHaveText('1')
    await expect.poll(opened, { timeout: CHORD_MS * 4 }).toEqual(['plain'])
    await view.page.keyboard.press('1')
    await view.page.keyboard.press('a')
    expect(await opened()).toEqual(['plain'])
    expect(await typed()).toEqual(['1', 'a'])
})

test('a digit picks the template once, also after a render', async () => {
    await view.page.keyboard.press(NEW_SESSION)
    await render()
    await view.page.keyboard.press('1')
    await view.page.waitForTimeout(CHORD_MS * 2)
    expect(await opened()).toEqual(['Claude'])
    expect(await typed()).toEqual([])
})

test('a held ⌘T opens one session', async () => {
    const [mod, key] = NEW_SESSION.split('+')
    await view.page.keyboard.down(mod)
    for (let press = 0; press < 8; press++) {
        await view.page.keyboard.down(key)
        await view.page.waitForTimeout(40)
    }
    await view.page.keyboard.up(key)
    await view.page.keyboard.up(mod)
    await expect.poll(opened, { timeout: CHORD_MS * 4 }).toEqual(['plain'])
    await view.page.waitForTimeout(CHORD_MS * 2)
    expect(await opened()).toEqual(['plain'])
})

test('two presses of ⌘T open two sessions', async () => {
    await view.page.keyboard.press(NEW_SESSION)
    await view.page.keyboard.press(NEW_SESSION)
    await expect.poll(opened, { timeout: CHORD_MS * 4 }).toEqual(['plain', 'plain'])
})
