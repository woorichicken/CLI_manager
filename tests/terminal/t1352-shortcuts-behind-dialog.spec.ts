import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1352 — With a window over the app (New session, Send to agent, a file preview) the session behind it is out of
 * sight: ⌘W must not end it, ⌘⇧W not close its tab, ⌘K not clear it, on whatever keys the person put them. Keys that
 * lose nothing (a new session, the sidebar, the next session) work there as they always did. A window nobody can see —
 * kept in a page tab that went behind — stops nothing.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useKeyboardShortcuts } from '@r/hooks/useKeyboardShortcuts'

const did: string[] = []
Object.assign(window, { did, api: { onPluginFrameShortcut: () => () => {} } })
const nothing = () => {}
const note = (what: string) => () => { did.push(what) }
function Page() {
    const [dialog, setDialog] = useState<string | null>(null)
    Object.assign(window, { show: setDialog })
    const [pane, setPane] = useState<number | null>(null)
    Object.assign(window, { split: setPane })
    const session = { id: 's1', name: 'One', cwd: '/tmp', type: 'regular', createdAt: 1 }
    const workspace = { id: 'w1', name: 'Work', path: '/tmp', sessions: [session, { ...session, id: 's2', name: 'Two' }], createdAt: 1 }
    useKeyboardShortcuts({
        settings: { keyboard: { shortcuts: { closeOtherTabs: { key: 'Y', modifiers: ['mod', 'shift'], code: 'y' } } } }, activeWorkspace: workspace, activeSession: session, workspacesInSidebarOrder: [workspace], splitLayout: pane === null ? null : { sessionIds: ['s1', 's2'] }, activeSplitIndex: pane ?? 0,
        settingsOpen: false, fileSearchOpen: false, pageTabInFront: ['drawer', 'in s1, a page over it', 'in the page'].includes(dialog ?? '') || dialog === 'autocron drawer', templates: [],
        onSelectSession: note('select'), onStepTab: note('step tab'), onTabAction: (action) => { did.push(action) }, onSetActiveSplitIndex: nothing, onSetFileSearchOpen: note('file search'), onSetFileSearchMode: nothing,
        onToggleSidebar: note('sidebar'), onSearchSessions: note('search sessions'), onToggleSettings: nothing, onToggleRelated: nothing, onToggleChecklists: nothing,
        onAddSession: note('new session'), onCloseSession: (_workspace, id) => { did.push(pane === null ? 'end session' : 'end ' + id) }, onClearSession: note('clear'), onRenameSession: note('rename'),
        onToggleMemo: nothing, onMemoAction: nothing, onOpenSessionPath: nothing, onToggleChatView: nothing, onFocusChatInput: nothing, onScrollPane: nothing,
        onToggleDictation: nothing, onFindInChat: nothing, onChatChip: nothing, onSessionHistory: nothing, onViewShortcut: nothing
    } as never)
    return <div data-ready>
        {dialog === 'dialog' && <div role="dialog" aria-modal="true"><input id="field" /><button id="button">Create</button></div>}
        {dialog === 'unmarked layer' && <div className="fixed inset-0" style={{ position: 'fixed', inset: 0 }}><button id="button">Save</button></div>}
        {dialog === 'hidden' && <div style={{ visibility: 'hidden' }}><div role="dialog" aria-modal="true">Install?</div><div data-file-preview>A file</div><div className="fixed inset-0" /></div>}
        {dialog === 'in the page' && <div data-map-page><div data-session-peek="s1" data-session-id="s1"><div role="dialog" aria-modal="true">Reply in the page</div></div></div>}
        {dialog?.startsWith('in s1') && <div data-session-id="s1" style={{ position: 'relative' }}><div style={{ position: 'absolute', inset: 0 }}><div role="dialog" aria-modal="true">Reply in thread<textarea id="reply" /></div></div></div>}
        {dialog === 'autocron drawer' && <div role="dialog" aria-modal="true" data-autocron-list-drawer="">Loops</div>}
        {dialog === 'drawer' && <div role="dialog" aria-modal="true" data-loop-list-drawer="">Loops</div>}
        {dialog === 'preview' && <div data-file-preview><button id="button">Close</button></div>}
    </div>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
const STOPPED = { [`${MOD}+w`]: 'end session', [`${MOD}+Shift+w`]: 'closeTab', [`${MOD}+Shift+y`]: 'closeOtherTabs', [`${MOD}+k`]: 'clear' }
const HARMLESS = { [`${MOD}+t`]: 'new session', [`${MOD}+b`]: 'sidebar', [`${MOD}+]`]: 'select', [`${MOD}+Shift+s`]: 'search sessions', [`${MOD}+r`]: 'rename', [`${MOD}+Shift+p`]: 'toggleTabPin' }
type Probe = { did: string[]; show: (what: string | null) => void; split: (pane: number | null) => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.locator('[data-ready]')).toHaveCount(1)
})
test.afterAll(async () => view.close())

const did = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Probe).did)
const show = (what: string | null): Promise<void> => view.page.evaluate((name) => (window as unknown as Probe).show(name), what)

for (const [key, what] of Object.entries(STOPPED)) {
    for (const [window_, focus] of [['dialog', '#field'], ['dialog', '#button'], ['preview', '#button'], ['unmarked layer', '#button']]) {
        test(`${key} does nothing behind a ${window_} (keyboard in ${focus})`, async () => {
            await show(window_)
            await view.page.locator(focus).focus()
            await view.page.keyboard.press(key)
            await view.page.waitForTimeout(700)
            expect(await did()).toEqual([])
            await show(null)
            await view.page.keyboard.press(key)
            await expect.poll(did).toEqual([what])
        })
    }
}

for (const [key, what] of Object.entries(HARMLESS)) {
    for (const window_ of ['dialog', 'preview', 'unmarked layer']) {
        test(`${key} works behind a ${window_}`, async () => {
            await show(window_)
            await view.page.locator('#button').focus()
            await view.page.keyboard.press(key)
            await expect.poll(did).toEqual([what])
        })
    }
}

for (const [key, what] of Object.entries({ ...STOPPED, ...HARMLESS })) {
    test(`${key} works while a window waits in a page tab that is behind`, async () => {
        await show('hidden')
        await expect(view.page.getByText('Install?')).toHaveCount(1)
        await view.page.keyboard.press(key)
        await expect.poll(did).toEqual([what])
    })
}

test('a window inside one split pane stops the keys for that pane only', async () => {
    const pane = (index: number): Promise<void> => view.page.evaluate((active) => (window as unknown as Probe).split(active), index)
    await show('in s1')
    await pane(0)
    await view.page.keyboard.press(`${MOD}+w`)
    await view.page.waitForTimeout(200)
    expect(await did()).toEqual([])
    await pane(1)
    await view.page.keyboard.press(`${MOD}+w`)
    await expect.poll(did).toEqual(['end s2'])
})

test('while the person types in a window inside one pane, the keys leave the other pane alone', async () => {
    await show('in s1')
    await view.page.evaluate(() => (window as unknown as Probe).split(1))
    await view.page.locator('#reply').fill('and the tests?')
    await view.page.keyboard.press(`${MOD}+w`)
    await view.page.keyboard.press(`${MOD}+Shift+w`)
    await view.page.waitForTimeout(200)
    expect(await did()).toEqual([])
    await view.page.locator('#reply').blur()
    await view.page.keyboard.press(`${MOD}+w`)
    await expect.poll(did).toEqual(['end s2'])
})

test('a window left in the Chat under a page tab does not stop the page\'s keys; one in the page does', async () => {
    await show('in s1, a page over it')
    await expect(view.page.getByText('Reply in thread')).toHaveCount(1)
    await view.page.keyboard.press(`${MOD}+w`)
    await expect.poll(did).toEqual(['end session'])
    await show('in the page')
    await expect(view.page.getByText('Reply in the page')).toHaveCount(1)
    await view.page.keyboard.press(`${MOD}+w`)
    await view.page.waitForTimeout(200)
    expect(await did()).toEqual(['end session'])
})

for (const drawer of ['drawer', 'autocron drawer']) {
    test(`the narrow Loop tab's ${drawer} is no window: the close key still closes the tab`, async () => {
        await show(drawer)
        await expect(view.page.getByText('Loops')).toBeVisible()
        await view.page.keyboard.press(`${MOD}+w`)
        await expect.poll(did).toEqual(['end session'])
    })
}
