import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1540 — ⌘W on a session that has hidden sessions under it: they keep running, also after «End All», and the question
 * about the others says so. With only hidden ones under it nothing is asked, as before. The app's own window is drawn with a
 * `window.api` made here; the keyboard does it all.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import App from '@r/App'

document.hasFocus = () => true
const session = (id, more = {}) => ({ id, name: id, cwd: '/w', type: 'regular', notificationStatus: 'none', createdAt: 1, ...more })
const settings = { hasCompletedOnboarding: true, showSessionTabs: true, previewSessionTabs: false }
const query = new URLSearchParams(location.search)
const active = query.get('on') ?? 'other'
const world = { shown: null, asked: [], ended: [], answer: Number(query.get('answer')) }
const api = {
    getSettings: async () => settings,
    getWorkspaces: async () => [{ id: 'w', name: 'Work', path: '/w', createdAt: 1, sessions: [
        session('other'), session('lead'), session('hidden-one', { putAway: 'hidden-one' }), session('hidden-two', { putAway: 'hidden-one' }),
        session('chief'), session('worker'), session('hidden-three', { putAway: 'hidden-three' }), session('alone')
    ] }],
    getFolders: async () => [],
    getTemplates: async () => [],
    // the tab comes back once the relations are in
    getSessionTabs: async () => { await window.api.getSessionRelations(); return { ids: [active], activeId: active, previewIds: [] } },
    pushRecentSession: async (id) => { world.shown = id },
    getSessionRelations: async () => [['lead', 'hidden-one'], ['hidden-one', 'hidden-two'], ['chief', 'worker'], ['worker', 'hidden-three']].map(([from, to]) => ({ from, to, kind: 'opened', at: 1 })),
    getRecentSessions: async () => [],
    syncWorktreeWorkspaces: async () => ({ success: true }),
    createTerminal: async () => ({ existed: true, snapshot: '', attachToken: 1 }),
    listRemoteBots: async () => [],
    listRemoteHosts: async () => [],
    getSharedWork: async () => ({ macs: [], items: [] }),
    getChecklists: async () => [],
    getInbox: async () => [],
    getRemoteSessionStates: async () => ({}),
    getHostCatalog: async () => ({ hosts: [] }),
    showMessageBox: async (box) => { world.asked.push(box); return { response: world.answer } },
    endSessionWithUndo: async () => false,
    killTerminal: async (id) => { world.ended.push(id) },
    removeSession: async () => true
}
// what the window asks for besides: a listener is never called, a question gets no answer
const rest = (own) => new Proxy(own, { get: (_, name) => own[name] ?? (/^on[A-Z]/.test(String(name)) ? () => () => {} : rest(() => new Promise(() => {}))) })
Object.assign(window, { api: rest(api), world })
createRoot(document.getElementById('root')).render(<App />)
`

interface World { shown: string | null; asked: Array<{ message: string; detail?: string; buttons: string[] }>; ended: string[] }
const [CANCEL, THIS, ALL] = [0, 1, 2]
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const world = (): Promise<World> => view.page.evaluate(() => (window as unknown as { world: World }).world)
const endWithKeys = async (on: string, answer: number): Promise<void> => {
    const url = new URL(view.page.url())
    url.search = `?on=${on}&answer=${answer}`
    await view.page.goto(url.href)
    await expect(view.page.locator(`[data-session-tab="${on}"][data-active="true"]`)).toBeVisible()
    // the tab is drawn a moment before ⌘W is about it: App tells main which session is shown in the same pass that puts its keys on
    await expect.poll(async () => (await world()).shown).toBe(on)
    await view.page.keyboard.press(`${MOD}+w`)
}

test('T1540 only hidden sessions under it: no question, and only the session itself ends', async () => {
    await endWithKeys('lead', CANCEL)
    await expect.poll(async () => (await world()).ended).toEqual(['lead'])
    expect((await world()).asked).toEqual([])
})

test('T1540 Cancel ends nothing', async () => {
    await endWithKeys('chief', CANCEL)
    await expect.poll(async () => (await world()).asked.length).toBe(1)
    await view.page.waitForTimeout(200)
    expect((await world()).ended).toEqual([])
})

test('T1540 «End This Only» leaves the others, the hidden one too', async () => {
    await endWithKeys('chief', THIS)
    await expect.poll(async () => (await world()).ended).toEqual(['chief'])
    expect((await world()).asked[0].detail).toContain('1 hidden session under it keeps running.')
})

test('T1540 «End All» ends what it counts, and the hidden one goes on', async () => {
    await endWithKeys('chief', ALL)
    await expect.poll(async () => (await world()).ended).toEqual(['chief', 'worker'])
    const [asked] = (await world()).asked
    expect(asked.buttons).toEqual(['Cancel', 'End This Only', 'End All 2'])
    expect(asked.detail).toContain('1 hidden session under it keeps running.')
})

test('T1540 nothing under it: no question, as before', async () => {
    await endWithKeys('alone', CANCEL)
    await expect.poll(async () => (await world()).ended).toEqual(['alone'])
    expect((await world()).asked).toEqual([])
})
