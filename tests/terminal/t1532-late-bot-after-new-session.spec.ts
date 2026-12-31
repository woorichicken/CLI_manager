import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1532 — A bot that comes up late (Talk on the bot screen, its row in the sidebar) leaves the screen and the keyboard to a
 * session the person started meanwhile, to the New session dialog, and to another bot picked on the bot screen. A session that something else opened,
 * and the bot's own line pressed again, are not a choice: the bot is shown. The app's own window is drawn with a
 * `window.api` made here: no bot, session or terminal is opened.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import App from '@r/App'

document.hasFocus = () => true
const bot = (name) => ({ name, home: '/bots/' + name, sessionId: null, openItems: 0, needsYou: 0, memory: null })
const session = (id, more = {}) => ({ id, name: id, cwd: '/w', type: 'regular', notificationStatus: 'none', createdAt: 1, ...more })
let settings = { hasCompletedOnboarding: true, showSessionTabs: true, previewSessionTabs: false, showBots: true, showAsleepBots: true, newSessionView: 'chat' }
const opening = {}
let opsSession = null
const open = (name) => new Promise((resolve) => { opening[name] = resolve })
let started = () => {}
const listeners = []
const tell = (event) => listeners.forEach((listener) => listener(event))
const shown = []
const api = {
    getSettings: async () => settings,
    saveSettings: async (next) => { settings = next; return true },
    getWorkspaces: async () => [
        { id: 'w', name: 'Work', path: '/w', createdAt: 1, sessions: [session('one'), session('two')] },
        { id: 'k', name: 'keeper', path: '/bots/keeper', createdAt: 1, sessions: [] }
    ],
    getFolders: async () => [],
    getTemplates: async () => [],
    getSessionTabs: async () => ({ ids: [], activeId: null, previewIds: [] }),
    getSessionRelations: async () => [],
    syncWorktreeWorkspaces: async () => ({ success: true }),
    createTerminal: async () => ({ existed: true, snapshot: '', attachToken: 1 }),
    listBots: async () => ({ root: '/bots', bots: [bot('keeper'), bot('scout')] }),
    botDetails: async () => ({ ok: false, message: 'Not read here.' }),
    openBot: open,
    wakeBot: async () => ({ ok: false, message: 'It is asking something.' }),
    listRemoteBots: async () => [{ hostId: 'h', hostName: 'Mini', host: 'mini', problem: null, bots: [{ ...bot('ops'), sessionId: opsSession }] }],
    wakeRemoteBot: async () => ({ ok: false, message: 'The line is not confirmed as sent — look at its session before you send it again.' }),
    remoteBotDetails: async () => ({ memory: null, details: null, crons: [], webhooks: null, problems: {}, readAt: 1 }),
    openRemoteBot: (hostId, name) => open(name),
    listRemoteBotItems: async () => ({ items: [], problem: null }),
    getBotWebhooks: async () => ({ enabled: false, port: 0, listening: false, hooks: [], bots: [] }),
    listRemoteHosts: async () => [],
    listCrons: async () => ({ success: true, data: { crons: [] } }),
    listLoops: async () => ({ success: true, data: { projects: [] } }),
    getSharedWork: async () => ({ macs: [], items: [] }),
    getChecklists: async () => [],
    getInbox: async () => [],
    getRemoteSessionStates: async () => ({}),
    getHostCatalog: async () => ({ hosts: [] }),
    addSession: () => new Promise((resolve) => { started = resolve }),
    setOnScreenSessions: (ids) => { shown.push(ids.join('+')) },
    onControlApiSession: (listener) => { listeners.push(listener); return () => listeners.splice(listeners.indexOf(listener), 1) }
}
// what the window asks for besides: a listener is never called, a question gets no answer
const rest = (own) => new Proxy(own, { get: (_, name) => own[name] ?? (/^on[A-Z]/.test(String(name)) ? () => () => {} : rest(() => new Promise(() => {}))) })
Object.assign(window, {
    api: rest(api),
    onScreen: () => shown.at(-1) ?? '',
    everShown: (id) => shown.some((ids) => ids.split('+').includes(id)),
    botIsUp: (name) => {
        opening[name]({ ok: true, sessionId: 's-' + name, status: 'opened' })
        tell({ type: 'opened', workspaceId: 'k', session: session('s-' + name, { bot: name, cwd: '/bots/' + name, cliToolName: 'claude' }) })
    },
    otherMacSaysAwake: () => { opsSession = 's-ops' },
    botIsDown: (name) => tell({ type: 'closed', workspaceId: 'k', sessionId: 's-' + name }),
    botComesUp: (name) => tell({ type: 'opened', workspaceId: 'k', session: session('s-' + name, { bot: name, cwd: '/bots/' + name, cliToolName: 'claude' }) }),
    sessionStarts: (works) => started(works ? { success: true, data: session('fresh') } : { success: false, error: 'No shell.' }),
    openedByTheApi: () => tell({ type: 'opened', workspaceId: 'w', session: session('by-api') })
})
createRoot(document.getElementById('root')).render(<App />)
`

type Shown = Window & { onScreen(): string; everShown(id: string): boolean; botIsUp(name: string): void; botIsDown(name: string): void; otherMacSaysAwake(): void; botComesUp(name: string): void; sessionStarts(works: boolean): void; openedByTheApi(): void }

const SETTLED_MS = 250
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.evaluate(() => {
        localStorage.clear()
        localStorage.setItem('sidebar-view-mode', 'folders')
    })
    await view.page.reload()
    await view.page.locator('[data-session-item="one"]').click()
    await expect.poll(onScreen).toBe('one')
})
test.afterAll(async () => view.close())

const settle = (): Promise<void> => view.page.waitForTimeout(SETTLED_MS)
const onScreen = (): Promise<string> => view.page.evaluate(() => (window as unknown as Shown).onScreen())
const everShown = (id: string): Promise<boolean> => view.page.evaluate((given) => (window as unknown as Shown).everShown(given), id)
const keyboardInBot = (id: string): Promise<boolean> => view.page.evaluate((given) => document.activeElement?.closest('[data-session-id]')?.getAttribute('data-session-id') === given, id)
const pageInFront = (): Promise<string | null> => view.page.evaluate(() => document.querySelector('[data-page-tab][data-active="true"]')?.getAttribute('data-page-tab') ?? null)
const botIsUp = async (name: string): Promise<void> => {
    await view.page.evaluate((given) => (window as unknown as Shown).botIsUp(given), name)
    await settle()
}
const sessionStarts = async (works = true): Promise<void> => {
    await view.page.evaluate((given) => (window as unknown as Shown).sessionStarts(given), works)
    await settle()
}

const openBotScreen = async (): Promise<void> => {
    await view.page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:bots', title: 'Bots' } })))
    await expect.poll(pageInFront).toBe('app:bots')
}
const talk = async (row: string): Promise<void> => {
    await openBotScreen()
    await view.page.locator(`[data-bots-page-row="${row}"]`).click()
    await view.page.locator(`[data-bot-detail="${row}"] [data-bot-talk]`).click()
    await settle()
}
const pressRow = async (row: string): Promise<void> => {
    await view.page.locator(row.includes('/') ? `[data-sidebar-remote-bot="${row}"] [data-sidebar-bot-row]` : `[data-sidebar-bot="${row}"] [data-sidebar-bot-row]`).click()
    await settle()
}
const newSessionByKeys = async (): Promise<void> => {
    await view.page.keyboard.press('Meta+t')
    await view.page.keyboard.press('0')
    await settle()
}
const newSessionInDialog = async (): Promise<void> => {
    await view.page.locator('[data-testid="all-sessions-new-session"]').click()
    await view.page.locator('[data-related-new-create]').click()
    await settle()
}
const newSessionFromPlus = async (): Promise<void> => {
    await view.page.locator('[data-workspace-item="w"] button[title="New session…"]').click()
    await view.page.locator('button[title="Basic terminal"]').click()
    await settle()
}

const PRESSES = [
    { press: 'Talk', bots: 'this Mac', start: () => talk('keeper'), name: 'keeper' },
    { press: 'Talk', bots: 'another Mac', start: () => talk('h/ops'), name: 'ops' },
    { press: 'its row', bots: 'this Mac', start: () => pressRow('keeper'), name: 'keeper' },
    { press: 'its row', bots: 'another Mac', start: () => pressRow('h/ops'), name: 'ops' }
]
for (const { press, bots, start, name } of PRESSES) {
    const bot = `s-${name}`
    test(`T1532 ${press}, a bot on ${bots}: with nothing chosen meanwhile it is shown, also when something else opened a session`, async () => {
        await start()
        await view.page.evaluate(() => (window as unknown as Shown).openedByTheApi())
        await botIsUp(name)
        expect(await onScreen()).toBe(bot)
    })

    test(`T1532 ${press}, a bot on ${bots}: a session started meanwhile keeps the screen`, async () => {
        await start()
        await newSessionByKeys()
        await sessionStarts()
        expect(await onScreen()).toBe('fresh')
        await botIsUp(name)
        expect(await onScreen()).toBe('fresh')
        expect(await keyboardInBot(bot)).toBe(false)
    })
}

for (const { how, begin } of [{ how: 'New session in the sidebar', begin: newSessionInDialog }, { how: 'the + of a folder', begin: newSessionFromPlus }]) {
    test(`T1532 a session started with ${how} keeps the screen and the keyboard`, async () => {
        await pressRow('keeper')
        await begin()
        await sessionStarts()
        expect(await onScreen()).toBe('fresh')
        await botIsUp('keeper')
        expect(await onScreen()).toBe('fresh')
        expect(await keyboardInBot('s-keeper')).toBe(false)
    })
}

const DIALOGS = [
    { list: 'the sidebar', before: async () => {}, open: '[data-testid="all-sessions-new-session"]' },
    { list: 'the Related list', before: async () => { await view.page.keyboard.press('Meta+Shift+L'); await expect.poll(pageInFront).toBe('app:map') }, open: '[data-related-new]' }
]
for (const { list, before, open } of DIALOGS) {
    test(`T1532 the New session dialog of ${list} is open: what is typed as a bot comes up stays in it`, async () => {
        await before()
        const inFront = await pageInFront()
        await pressRow('keeper')
        await view.page.locator(open).click()
        const name = view.page.locator('[data-related-new-name]')
        await name.fill('Meeting')
        await botIsUp('keeper')
        await view.page.keyboard.type('notes')
        await expect(name).toHaveValue('Meetingnotes')
        expect(await everShown('s-keeper')).toBe(false)
        expect(await pageInFront()).toBe(inFront)
    })
}

test('T1532 the New session dialog is cancelled: the screen stays, and the bot is a press away', async () => {
    await pressRow('keeper')
    await view.page.locator('[data-testid="all-sessions-new-session"]').click()
    await view.page.locator('[data-new-session-dialog]').getByText('Cancel').click()
    await botIsUp('keeper')
    expect(await onScreen()).toBe('one')
    await pressRow('keeper')
    await botIsUp('keeper')
    expect(await onScreen()).toBe('s-keeper')
})

test('T1532 a bot pressed while the New session dialog is open is shown, however often the dialog is drawn again', async () => {
    await pressRow('keeper')
    await view.page.locator('[data-testid="all-sessions-new-session"]').click()
    // the dialog covers the row: pressed as the keyboard would
    await view.page.locator('[data-sidebar-bot="scout"] [data-sidebar-bot-row]').evaluate((row) => { row.dispatchEvent(new Event('click', { bubbles: true, cancelable: true })) })
    await view.page.locator('[data-related-new-name]').fill('Meeting')
    await view.page.evaluate(() => (window as unknown as Shown).openedByTheApi())
    await settle()
    await botIsUp('keeper')
    expect(await onScreen()).toBe('one')
    await botIsUp('scout')
    expect(await onScreen()).toBe('s-scout')
})

test('T1532 the bot is up before the new session is: it is not shown in between', async () => {
    await pressRow('keeper')
    await newSessionByKeys()
    await botIsUp('keeper')
    expect(await onScreen()).toBe('one')
    await sessionStarts()
    expect(await onScreen()).toBe('fresh')
    expect(await everShown('s-keeper')).toBe(false)
})

test('T1532 a bot pressed after the new session was asked for is the last choice: it is shown', async () => {
    await newSessionByKeys()
    await pressRow('keeper')
    await sessionStarts()
    await botIsUp('keeper')
    expect(await onScreen()).toBe('s-keeper')
})

test('T1532 a new session that does not start changes nothing on screen; the bot is a press away', async () => {
    await pressRow('keeper')
    await newSessionByKeys()
    await sessionStarts(false)
    await botIsUp('keeper')
    expect(await onScreen()).toBe('one')
    await pressRow('keeper')
    await botIsUp('keeper')
    expect(await onScreen()).toBe('s-keeper')
})

for (const { first, name, then } of [{ first: 'keeper', name: 'keeper', then: 'scout' }, { first: 'keeper', name: 'keeper', then: 'h/ops' }, { first: 'h/ops', name: 'ops', then: 'keeper' }]) {
    test(`T1532 Talk to ${first}, then ${then} picked on the bot screen: ${then} stays in view`, async () => {
        await talk(first)
        await view.page.locator(`[data-bots-page-row="${then}"]`).click()
        await botIsUp(name)
        expect(await pageInFront()).toBe('app:bots')
        await expect(view.page.locator(`[data-bot-detail="${then}"]`)).toBeVisible()
        expect(await everShown(`s-${name}`)).toBe(false)
    })
}

test('T1532 Talk, then the same bot pressed in the list: it is shown', async () => {
    await talk('keeper')
    await view.page.locator('[data-bots-page-row="keeper"]').click()
    await botIsUp('keeper')
    expect(await onScreen()).toBe('s-keeper')
})

test('T2137 why a bot was not woken leaves its row after a minute, the sidebar folded for some of it, and stays in the Bots tab and in its Wake box', async () => {
    const REFUSED = 'It is asking something.'
    const why = view.page.locator('[data-sidebar-bot="keeper"] [data-sidebar-bot-message]')
    const openWake = async (bot: string): Promise<void> => {
        await view.page.locator(`[data-sidebar-bot="${bot}"] [data-sidebar-bot-row]`).click({ button: 'right' })
        await view.page.locator('[data-sidebar-bot-wake]').click()
    }
    const foldOrOpen = async (): Promise<void> => {
        await view.page.locator('button[title^="Close Sidebar"], button[title^="Open Sidebar"]').click()
        await settle()
    }
    await view.page.clock.install()
    await openWake('keeper')
    await view.page.locator('[data-sidebar-bot-wake-input]').fill('look at the queue')
    await view.page.keyboard.press('Enter')
    await openWake('scout')
    await foldOrOpen()
    await view.page.evaluate(() => (window as unknown as Shown).botComesUp('keeper'))
    await view.page.clock.fastForward(30_000)
    await foldOrOpen()
    await expect(why).toHaveText(REFUSED)
    await view.page.evaluate(() => (window as unknown as Shown).botIsDown('keeper'))
    await view.page.clock.fastForward(31_000)
    await expect(why).toHaveCount(0)

    await openBotScreen()
    await view.page.locator('[data-bots-page-row="keeper"]').click()
    await expect(view.page.locator('[data-bot-detail-message]')).toHaveText(REFUSED)
    await expect(view.page.locator('[data-bot-wake-input]')).toHaveValue('look at the queue')
    await openWake('keeper')
    await expect(view.page.locator('[data-sidebar-bot-wake-input]')).toHaveValue('look at the queue')
    await expect(why).toHaveText(REFUSED)
})

for (const listComesAfter of [12_000, 20_000]) test(`T2137 another Mac's bot, woken in the Bots tab, the line not confirmed: its list says awake ${listComesAfter / 1000} s later, and the reason and the line stay in the tab`, async () => {
    const LINE_NOT_CONFIRMED = 'The line is not confirmed as sent — look at its session before you send it again.'
    const LIST_READ_WITHIN_MS = 21_000
    const row = view.page.locator('[data-sidebar-remote-bot="h/ops"]')
    const inTab = async (): Promise<void> => {
        await expect(view.page.locator('[data-bot-detail-message]')).toHaveText(LINE_NOT_CONFIRMED)
        await expect(view.page.locator('[data-bot-wake-input]')).toHaveValue('look at the queue')
    }
    await view.page.clock.install()
    await view.page.reload()
    await openBotScreen()
    await view.page.locator('[data-bots-page-row="h/ops"]').click()
    await expect(row).toHaveAttribute('data-state', 'asleep')
    await view.page.locator('[data-bot-wake-input]').fill('look at the queue')
    await view.page.keyboard.press('Enter')
    await inTab()
    await expect(row.locator('[data-sidebar-bot-message]')).toHaveText(LINE_NOT_CONFIRMED)

    await view.page.clock.runFor(listComesAfter)
    await view.page.evaluate(() => (window as unknown as Shown).otherMacSaysAwake())
    await view.page.clock.runFor(LIST_READ_WITHIN_MS)
    await expect(row).not.toHaveAttribute('data-state', 'asleep')
    await expect(row.locator('[data-sidebar-bot-message]')).toHaveText(LINE_NOT_CONFIRMED)
    await inTab()

    await view.page.clock.runFor(60_000 - listComesAfter - LIST_READ_WITHIN_MS + 1_000)
    await expect(row.locator('[data-sidebar-bot-message]')).toHaveCount(0)
    await inTab()
})
