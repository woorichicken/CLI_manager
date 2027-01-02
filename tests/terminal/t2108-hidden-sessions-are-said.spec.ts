import { test, expect, type Locator } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { withHostAway } from '../../src/renderer/src/hooks/useRemoteSessionStates'
import { terminateAllPrompt, withClosedHereHint } from '../../src/renderer/src/utils/endSessionPrompt'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2108 — a hidden session keeps running, so the words that are about running sessions count it: the closed sidebar's
 * rail, the «Hidden (N)» line when a hidden turn ended on an error, and the question before «Terminate All». The app's
 * own window is drawn with a `window.api` made here. `T2108_SHOTS=<dir>` leaves the screens.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import App from '@r/App'

document.hasFocus = () => true
const query = new URLSearchParams(location.search)
const session = (id, more = {}) => ({ id, name: id, cwd: '/w', type: 'regular', notificationStatus: 'none', createdAt: 1, ...more })
const hidden = (id) => session(id, { putAway: id })
const workspace = (id, name, sessions, more = {}) => ({ id, name, path: '/' + id, createdAt: 1, sessions, ...more })
const world = { asked: [], ended: [], answer: Number(query.get('answer') ?? 0), running: (query.get('running') ?? '').split(',').filter(Boolean) }
const workspaces = [
    workspace('mixed', 'Mixed', [session('shown-asks'), session('shown-quiet'), hidden('hidden-asks'), hidden('hidden-failed'), hidden('hidden-quiet')]),
    workspace('one', 'One hidden', [session('beside'), { ...hidden('lone'), hidden: query.has('unlisted') }]),
    workspace('plain', 'Plain', [session('plain-a'), session('plain-b')]),
    workspace('play', 'Playground', [hidden('hidden-in-playground')], { isPlayground: true })
]
const states = Object.fromEntries((query.get('states') ?? '').split(',').filter(Boolean).map((pair) => pair.split(':')))
const api = {
    getSettings: async () => ({ hasCompletedOnboarding: true, showSessionStatus: true, showHomeWorkspace: false, showBots: false }),
    getWorkspaces: async () => workspaces,
    getFolders: async () => [],
    getTemplates: async () => [],
    getSessionTabs: async () => ({ ids: [], activeId: null, previewIds: [] }),
    getSessionScreenStatuses: async () => ({ enabled: true, reset: true, changes: Object.entries(states).map(([sessionId, state]) => ({ sessionId, state })) }),
    getSessionRelations: async () => query.has('unlisted') ? [{ from: 'shown-asks', to: 'hidden-asks', kind: 'opened', at: 1, anchor: { turnTs: '2026-12-29T00:00:00Z' } }] : [],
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
    hasRunningProcess: async (id) => world.running.includes(id),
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

interface World { asked: Array<{ title: string; message: string }>; ended: string[] }
const [CANCEL, OK] = [0, 1]
const ASK = 'Are you sure you want to terminate all?'
const RUNNING_ASK = 'Some terminals have running processes. Are you sure you want to terminate all?'
const SHOTS = process.env.T2108_SHOTS
let view: ComponentPage

test.afterAll(async () => view?.close())

const world = (): Promise<World> => view.page.evaluate(() => (window as unknown as { world: World }).world)
const open = async (query: Record<string, string>): Promise<void> => {
    view ??= await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
    const url = new URL(view.page.url())
    url.search = new URLSearchParams(query).toString()
    await view.page.goto(url.href)
    await expect(view.page.locator('[data-workspace-item="mixed"]')).toBeVisible()
}
const shot = async (name: string): Promise<void> => {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await view.page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}
/** Every part of the line lies inside its button, none cut short. */
const allShown = (line: Locator): Promise<boolean> => line.evaluate((button) => {
    const box = button.getBoundingClientRect()
    return Array.from(button.querySelectorAll('span')).every((part) => part.scrollWidth <= part.clientWidth + 1 && part.getBoundingClientRect().right <= box.right + 0.5)
})

test('T2108 the closed sidebar counts the hidden sessions that wait, as «Hidden» does', async () => {
    await open({ states: 'shown-asks:waiting,hidden-asks:waiting,hidden-in-playground:waiting' })
    await expect(view.page.getByTestId('sidebar-hidden-waiting')).toHaveText('· 2 waiting')
    await view.page.locator('button[title^="Close Sidebar"]').click()
    await expect(view.page.getByTestId('rail-open').locator('[data-rail-waiting]')).toHaveText('3')
    await expect(view.page.getByTestId('rail-open')).toHaveAttribute('title', /— 3 waiting for you$/)
    await shot('rail')
})

test('T2108 only hidden sessions wait: the rail still says so', async () => {
    await open({ states: 'hidden-asks:waiting' })
    await view.page.locator('button[title^="Close Sidebar"]').click()
    await expect(view.page.getByTestId('rail-open').locator('[data-rail-waiting]')).toHaveText('1')
})

test('T2108 a reply thread or an Autocron background session, hidden or not, stays out of the rail', async () => {
    await open({ unlisted: '1', states: 'shown-asks:waiting,hidden-asks:waiting,lone:waiting' })
    await view.page.locator('button[title^="Close Sidebar"]').click()
    await expect(view.page.getByTestId('rail-open').locator('[data-rail-waiting]')).toHaveText('1')
})

test('T2108 «Hidden» says a hidden session ended on an error, next to the ones waiting', async () => {
    await open({ states: 'hidden-asks:waiting,hidden-failed:error' })
    const line = view.page.getByTestId('sidebar-hidden-toggle')
    await expect(line).toHaveText('Hidden (5)· 1 waiting· 1 error')
    await expect(view.page.getByTestId('sidebar-hidden-error')).toHaveClass(/text-red-300/)
    await line.click()
    await expect(view.page.getByTestId('sidebar-hidden-show-all')).toBeVisible()
    await shot('hidden-line')
    expect(await allShown(line)).toBe(true)
})

test('T2108 no hidden session failed: no error in the line', async () => {
    await open({ states: 'shown-quiet:error,hidden-asks:waiting' })
    await expect(view.page.getByTestId('sidebar-hidden-waiting')).toHaveText('· 1 waiting')
    await expect(view.page.getByTestId('sidebar-hidden-error')).toHaveCount(0)
})

const terminateAll = async (workspaceId: string, answer: number, running = ''): Promise<void> => {
    await open({ answer: String(answer), running })
    await view.page.locator(`[data-workspace-item="${workspaceId}"]`).click({ button: 'right', position: { x: 20, y: 10 } })
    await view.page.getByRole('button', { name: /^Terminate All/ }).click()
}

test('T2108 Terminate All excludes hidden sessions that only detach from this window', async () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/renderer/src/components/Sidebar/index.tsx'), 'utf8')
    const start = source.indexOf('onTerminateAll={async () => {')
    const callback = source.slice(start + 'onTerminateAll={'.length, source.lastIndexOf('}', source.indexOf('onOpenSettings=', start)))
    const peer = { id: 'peer', putAway: 'peer', remote: { host: 'studio', hostOwned: true } }
    const sessions: { id: string; putAway?: string; fromOtherMac?: { from: string }; remote?: object }[] = [peer]
    const removed: string[] = []
    const questions: string[] = []
    const given = {
        terminateAllPrompt,
        withClosedHereHint,
        withHostAway,
        workspace: { sessions },
        window: { api: { hasRunningProcess: async () => false } },
        showConfirm: async (_title: string, message: string) => { questions.push(message); return false },
        menuOpen: { workspaceId: 'w' },
        onRemoveSession: async (_workspaceId: string, id: string) => removed.push(id)
    }
    const terminate = new Function(...Object.keys(given), 'return ' + callback)(...Object.values(given))
    await terminate()
    expect(questions).toEqual([])
    expect(removed).toEqual([peer.id])
    sessions.push({ id: 'foreign', putAway: 'foreign', fromOtherMac: { from: 'peer' } }, { id: 'local', putAway: 'local' })
    await terminate()
    expect(questions).toEqual([`${ASK} 1 of them is hidden. 2 of them leave the list and are not stopped. Sessions from other Macs keep running. To bring them back, choose Show next to “removed here” in the sidebar.`])
    sessions.splice(0, sessions.length, { id: 'tmux', putAway: 'tmux', remote: { host: 'studio', tmux: { socket: 'default', name: 'main' } } }, { id: 'shell' })
    await terminate()
    expect(questions.at(-1)).toBe(`${ASK} 1 of them is hidden. 1 of them leaves the list and is not stopped.`)
    expect(removed).toEqual([peer.id])
})

test('T2108 Terminate All with hidden terminals and nothing running asks, and says how many are hidden', async () => {
    await terminateAll('mixed', CANCEL)
    await expect.poll(async () => (await world()).asked.map((box) => box.message)).toEqual([`${ASK} 3 of them are hidden.`])
    await view.page.waitForTimeout(200)
    expect((await world()).ended).toEqual([])
})

test('T2108 one hidden terminal, something running: the sentence in the singular, and OK ends them all as before', async () => {
    await terminateAll('one', OK, 'beside')
    await expect.poll(async () => (await world()).ended).toEqual(['beside', 'lone'])
    expect((await world()).asked.map((box) => box.message)).toEqual([`${RUNNING_ASK} 1 of them is hidden.`])
})

test('T2108 nothing hidden: the words and the asking are as before', async () => {
    await terminateAll('plain', CANCEL, 'plain-a')
    await expect.poll(async () => (await world()).asked.map((box) => box.message)).toEqual([RUNNING_ASK])
    await terminateAll('plain', CANCEL)
    await expect.poll(async () => (await world()).ended).toEqual(['plain-a', 'plain-b'])
    expect((await world()).asked).toEqual([])
})
