import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

const ENTRY = `
import { createRoot } from 'react-dom/client'

document.hasFocus = () => true
const agent = (id) => ({ id, name: id, cwd: '/w', type: 'regular', notificationStatus: 'none', createdAt: 1, cliToolName: 'claude', cliSessionId: id })
const heard = { session: [], threads: [], loops: [], plugins: [], crons: [] }
const hear = (list) => (listener) => { list.push(listener); return () => list.splice(list.indexOf(listener), 1) }
const tell = (list, event) => [...list].forEach((listener) => listener(event))
const typed = []
let threads = [{ childId: 'kid', name: 'kid', turnTs: '2026-12-25T01:00:00.000Z', turnIndex: 1, forkedAt: 1, status: 'idle', lastActivityAt: 1 }]
const threadIsGone = () => { threads = []; tell(heard.threads, { sessionId: 'one' }) }
let loops = ['a', 'b']
const loopState = () => ({
    projects: loops.map((id) => ({ id, name: 'loop ' + id, path: '/w', sourceWorkspaceId: 'w', createdAt: 1 })),
    sessions: loops.map((id) => ({ id: 's' + id, loopProjectId: id, terminalId: 'loop-' + id, cliToolName: 'claude', status: 'ready', loopCount: 0, lastLoopAt: null, startedAt: 1 }))
})
const loopIsGone = (id) => { loops = loops.filter((loop) => loop !== id); tell(heard.loops, { state: loopState() }) }
let plugin = 'running'
const ran = (sessionId, at) => ({ id: 'run-' + sessionId, cronId: 'job', plannedAt: at, at, status: 'started', trigger: 'schedule', missedCount: 0, sessionId, note: null })
let runs = [ran('one', 1)]
const cronState = () => ({ crons: [{ id: 'job', name: 'Night build', enabled: true, mode: 'new', agent: 'claude', cwd: '/w', prompt: 'build', schedule: '0 8 * * *', missed: { policy: 'once', withinMinutes: 360 }, createdBy: 'app', nextRunAt: null, lastRun: runs[0] }], runs })
const jobRunsAgain = (sessionId = 'kid') => { runs = [ran(sessionId, runs.length + 1), ...runs]; tell(heard.crons, cronState()) }
const jobHasNoSession = () => { runs = []; tell(heard.crons, cronState()) }
let threadsFail = false
let answered = Promise.resolve()
let answer = () => {}
const turns = [
    { role: 'user', ts: '2026-12-25T00:59:00.000Z', parts: [{ kind: 'text', text: 'a question' }] },
    { role: 'assistant', ts: '2026-12-25T01:00:00.000Z', parts: [{ kind: 'text', text: 'an answer' }] }
]
const api = {
    getSettings: async () => ({ hasCompletedOnboarding: true, showSessionTabs: true, previewSessionTabs: false }),
    saveSettings: async () => true,
    getWorkspaces: async () => answered.then(() => [{ id: 'w', name: 'Work', path: '/w', createdAt: 1, sessions: [agent('one'), agent('kid'), agent('third')] }]),
    getFolders: async () => [],
    getTemplates: async () => [],
    getSessionTabs: async () => ({ ids: [], activeId: null, previewIds: [] }),
    getSessionRelations: async () => [],
    getRecentSessions: async () => [],
    syncWorktreeWorkspaces: async () => ({ success: true }),
    createTerminal: async () => ({ existed: true, snapshot: '', attachToken: 1 }),
    writeTerminal: (id, data) => { typed.push(id + ' < ' + data) },
    listBots: async () => ({ root: '/bots', bots: [] }),
    listRemoteBots: async () => [],
    listRemoteHosts: async () => [],
    getChecklists: async () => [],
    getInbox: async () => [],
    getSharedWork: async () => ({ macs: [], items: [] }),
    getRemoteSessionStates: async () => ({}),
    getHostCatalog: async () => ({ hosts: [] }),
    getConversation: async (id) => ({ sessionId: id, agent: 'claude', turns, totalTurns: 2, truncated: false, working: false, prompt: null, queued: [], revision: 1 }),
    getChatThreads: async (id) => { if (threadsFail) throw new Error('unreadable'); return id === 'one' ? threads : [] },
    onChatThreadsChanged: hear(heard.threads),
    listChatCommands: async () => [],
    sendChatMessage: async (id, text) => { typed.push(id + ' < ' + text); return { status: 'sent' } },
    hasRunningProcess: async () => false,
    endSessionWithUndo: async () => false,
    killTerminal: async () => {},
    removeSession: async () => { setTimeout(threadIsGone, 100); return true },
    listLoops: async () => ({ success: true, data: loopState() }),
    onLoopUpdate: hear(heard.loops),
    listCrons: async () => ({ success: true, data: cronState() }),
    onCronState: hear(heard.crons),
    runCron: async () => { jobRunsAgain(); return { success: true } },
    openLoopTerminal: async () => ({ success: true }),
    removeLoopProject: async (id) => { loopIsGone(id); return { success: true, data: loopState() } },
    pluginsOverview: async () => ({ enabled: true, plugins: [{ id: 'notes', name: 'Notes', version: '1', description: '', source: { kind: 'folder', path: '/p' }, enabled: true, state: plugin, reason: null, log: [], panel: { title: 'Notes' }, mentions: null, network: [], feedback: { enabled: false, open: 0 } }] }),
    onPluginsChanged: hear(heard.plugins),
    openPluginPanel: async () => ({ status: 'ok', url: 'data:text/html,<input id="note">' }),
    onControlApiSession: hear(heard.session)
}
const rest = (own) => new Proxy(own, { get: (_, name) => own[name] ?? (/^on[A-Z]/.test(String(name)) ? () => () => {} : rest(() => new Promise(() => {}))) })
Object.assign(window, {
    api: rest(api), typed, loopIsGone,
    threadIsClosed: () => { tell(heard.session, { type: 'closed', workspaceId: 'w', sessionId: 'kid' }); threadIsGone() },
    jobRunsAgain, jobHasNoSession,
    threadsCannotBeRead: () => { threadsFail = true; tell(heard.threads, { sessionId: 'one' }) },
    lookupsWait: () => { answered = new Promise((done) => { answer = done }) },
    lookupsAnswer: () => answer(),
    pluginStops: () => { plugin = 'crashed'; tell(heard.plugins) }
})

import('@r/App').then(({ default: App }) => createRoot(document.getElementById('root')).render(<App />))
`
type Shown = Window & { typed: string[]; threadIsClosed(): void; loopIsGone(id: string): void; pluginStops(): void; jobRunsAgain(sessionId?: string): void; jobHasNoSession(): void; threadsCannotBeRead(): void; lookupsWait(): void; lookupsAnswer(): void }

const SETTLED_MS = 1_300
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    await view.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900))
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.evaluate(() => {
        localStorage.clear()
        localStorage.setItem('sidebar-view-mode', 'folders')
        localStorage.setItem('session-view-modes', JSON.stringify({ one: 'chat', kid: 'chat' }))
    })
    await view.page.reload()
    await view.page.locator('[data-session-item="one"]').click()
    await parentBox().click()
})
test.afterAll(async () => view.close())

const parentBox = () => view.page.locator('[data-session-pane="one"] .chat-main').first().getByTestId('chat-composer')
const card = () => view.page.getByTestId('chat-thread-panel')
const typed = () => view.page.evaluate(() => (window as unknown as Shown).typed)
const typeOn = async (): Promise<void> => {
    await view.page.keyboard.type('the rest', { delay: 80 })
    await view.page.keyboard.press('Enter')
    await view.page.waitForTimeout(SETTLED_MS)
}

test.describe('the card of a reply thread', () => {
    test.beforeEach(async () => {

        await view.page.waitForTimeout(SETTLED_MS)
        await view.page.getByTestId('chat-thread-chip').first().click()
        await card().getByTestId('chat-composer').click()
        await view.page.keyboard.type('half a thought ')
    })

    test('T1646 its session is closed elsewhere: what is typed on goes to nobody, and the words before it are kept', async () => {
        await view.page.evaluate(() => (window as unknown as Shown).threadIsClosed())
        await typeOn()
        await expect(card()).toHaveCount(0)
        expect(await typed()).toEqual([])
        await expect(parentBox()).toHaveValue('')

        const drafts = await view.page.evaluate(() => JSON.parse(localStorage.getItem('chat-drafts') ?? '{}') as Record<string, string>)
        expect(Object.keys(drafts)).toEqual(['kid'])
        expect(drafts.kid).toContain('half a thought ')
    })

    test('T1646 its session is closed elsewhere while the person writes its memo: the chat beside it gets none of it', async () => {
        await card().locator('[data-session-memo-toggle="kid"]').click()
        await card().locator('[data-session-memo-panel="kid"] textarea').click()
        await view.page.keyboard.type('to do ')
        await view.page.evaluate(() => (window as unknown as Shown).threadIsClosed())
        await typeOn()
        expect(await typed()).toEqual([])
        await expect(parentBox()).toHaveValue('')
    })

    test('T1646 the list of threads cannot be read once: the card stays, with the words typed on', async () => {
        await view.page.evaluate(() => (window as unknown as Shown).threadsCannotBeRead())
        await view.page.waitForTimeout(SETTLED_MS)
        await view.page.keyboard.type('the rest')
        await expect(card().getByTestId('chat-composer')).toHaveValue('half a thought the rest')
        await expect(parentBox()).toHaveValue('')
    })

    test('T1646 its session is closed elsewhere with nothing written in the card: the keyboard goes to the chat beside it', async () => {
        await card().getByTestId('chat-composer').fill('')
        await view.page.evaluate(() => (window as unknown as Shown).threadIsClosed())
        await expect(card()).toHaveCount(0)
        await expect(parentBox()).toBeFocused()
    })

    test('T1646 the person closes the card: the keyboard goes to the chat beside it', async () => {
        await card().getByTestId('chat-thread-panel-close').click()
        await expect(parentBox()).toBeFocused()
    })

    test('T1646 the person ends the thread: the keyboard goes to the chat beside it', async () => {
        await card().getByTestId('chat-thread-end').click()
        await expect(card()).toHaveCount(0)
        await expect(parentBox()).toBeFocused()
    })
})

test.describe('the terminal of a loop', () => {
    const openLoops = () => view.page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:loop', title: 'Loop' } })))
    const toSessionAndBack = async (meanwhile = async () => {}): Promise<void> => {
        await view.page.locator('[data-session-item="one"]').click()
        await meanwhile()
        await openLoops()
        await view.page.waitForTimeout(SETTLED_MS)
    }
    const row = (id: string) => view.page.locator(`[data-loop-project="${id}"]`)
    test.beforeEach(async () => {
        await openLoops()

        await view.page.locator('[data-loop-page] .xterm:visible').click()
        await view.page.waitForTimeout(SETTLED_MS)
        await row('b').click()
        await view.page.locator('[data-loop-page] .xterm:visible').click()
        await view.page.keyboard.type('x')
        await expect.poll(typed).toEqual(['loop-b < x'])
    })

    test('T1646 the loop is removed elsewhere: what is typed on does not reach the next loop', async () => {
        await view.page.evaluate(() => (window as unknown as Shown).loopIsGone('b'))
        await typeOn()
        expect((await typed()).filter((line) => line.startsWith('loop-a'))).toEqual([])
    })

    test('T1646 the loop is removed elsewhere: the next one has the keyboard when the person comes back to it', async () => {
        await view.page.evaluate(() => (window as unknown as Shown).loopIsGone('b'))
        await view.page.waitForTimeout(SETTLED_MS)
        for (const key of ['1', '2']) {
            await toSessionAndBack()
            await view.page.keyboard.type(key)
        }
        expect(await typed()).toEqual(['loop-b < x', 'loop-a < 1', 'loop-a < 2'])
    })

    test('T1646 the loop is removed elsewhere while the person is in a session: back in the Loop tab, the next one has the keyboard', async () => {
        await toSessionAndBack(() => view.page.evaluate(() => (window as unknown as Shown).loopIsGone('b')))
        await view.page.keyboard.type('1')
        expect(await typed()).toEqual(['loop-b < x', 'loop-a < 1'])
    })

    test('T1646 the loop is removed elsewhere while the person looks at Autocron: back in Loops, the next one has the keyboard', async () => {
        await view.page.getByTestId('loop-tab-autocron').click()
        await view.page.evaluate(() => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
            ;(window as unknown as Shown).loopIsGone('b')
        })
        await expect(row('b')).toHaveCount(0)
        await view.page.getByTestId('loop-tab-loops').click()
        await view.page.waitForTimeout(SETTLED_MS)
        await view.page.keyboard.type('z')
        expect(await typed()).toEqual(['loop-b < x', 'loop-a < z'])
    })

    test('T1646 the person removes the loop: the keyboard goes to the next one', async () => {
        await view.page.getByTitle('Remove from Loop Dashboard').click()
        await view.page.waitForTimeout(SETTLED_MS)
        await view.page.keyboard.type('y')
        expect(await typed()).toEqual(['loop-b < x', 'loop-a < y'])
    })
})

test.describe('the last run of a job', () => {
    const chat = () => view.page.getByTestId('autocron-chat')
    const box = () => chat().getByTestId('chat-composer')
    const showsNewRun = () => expect(chat()).toHaveAttribute('data-session-id', 'kid')
    test.beforeEach(async () => {
        await view.page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:loop', title: 'Loop' } })))
        await view.page.getByTestId('loop-tab-autocron').click()
        await view.page.getByTestId('autocron-view-chat').click()
        await box().click()
    })

    test('T1646 the job runs again while the person writes to it: the rest does not go to the new run', async () => {
        await view.page.keyboard.type('half a thought ')
        await view.page.evaluate(() => (window as unknown as Shown).jobRunsAgain())
        await showsNewRun()
        await typeOn()
        expect(await typed()).toEqual([])
        await expect(box()).toHaveValue('')
    })

    test('T1646 the job runs twice more before the first new run is found: the rest goes to neither', async () => {
        await view.page.keyboard.type('half a thought ')
        await view.page.evaluate(() => { (window as unknown as Shown).lookupsWait(); (window as unknown as Shown).jobRunsAgain() })
        await expect(view.page.getByTestId('autocron-chat-notice')).toBeVisible()
        await view.page.evaluate(() => (window as unknown as Shown).jobRunsAgain('third'))
        await view.page.evaluate(() => (window as unknown as Shown).lookupsAnswer())
        await expect(chat()).toHaveAttribute('data-session-id', 'third')
        await typeOn()
        expect(await typed()).toEqual([])
        await expect(box()).toHaveValue('')
    })

    test('T1646 the job has no session for a while and then runs again: the rest does not go to the new run', async () => {
        await view.page.keyboard.type('half a thought ')
        await view.page.evaluate(() => (window as unknown as Shown).jobHasNoSession())
        await expect(view.page.getByTestId('autocron-chat-notice')).toBeVisible()
        await view.page.evaluate(() => (window as unknown as Shown).jobRunsAgain())
        await showsNewRun()
        await typeOn()
        expect(await typed()).toEqual([])
    })

    test('T1646 the person presses «Run now» after such a run: the new run has the keyboard', async () => {
        await view.page.keyboard.type('half a thought ')
        await view.page.evaluate(() => (window as unknown as Shown).jobRunsAgain('third'))
        await expect(chat()).toHaveAttribute('data-session-id', 'third')
        await view.page.getByTestId('autocron-run-now').click()
        await showsNewRun()
        await expect(box()).toBeFocused()
    })

    test('T1646 the job runs again with nothing written: the new run has the keyboard', async () => {
        await view.page.evaluate(() => (window as unknown as Shown).jobRunsAgain())
        await showsNewRun()
        await expect(box()).toBeFocused()
    })

    test('T1646 the person presses «Run now» with words left in the last run: the new run has the keyboard', async () => {
        await view.page.keyboard.type('half a thought ')
        await view.page.getByTestId('autocron-run-now').click()
        await showsNewRun()
        await expect(box()).toBeFocused()
    })
})

test.describe('the page of a plugin', () => {
    test.beforeEach(async () => {
        await view.page.locator('[data-plugin-header-button="notes"]').click()
        await view.page.frameLocator('[data-plugin-frame="notes"]').locator('#note').click()
        await view.page.keyboard.type('a note')
    })

    test('T1646 the plugin stops: what is typed on does not reach the session under it', async () => {
        await view.page.evaluate(() => (window as unknown as Shown).pluginStops())
        await typeOn()
        await expect(view.page.locator('[data-page-tab="notes"]')).toHaveCount(0)
        expect(await typed()).toEqual([])
        await expect(parentBox()).toHaveValue('')
    })

    test('T1646 the person closes its tab: the keyboard goes back to the session', async () => {
        await view.page.locator('[data-page-tab-close="notes"]').click()
        await expect(parentBox()).toBeFocused()
    })
})
