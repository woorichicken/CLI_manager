import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1475 — The status bar's Kill Process says when nothing was ended, and Settings › Port Monitoring's log holds only what
 * was. The app's own window is drawn with a `window.api` made here: no program is listed, looked up or ended.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import App from '@r/App'

const port = { port: 3000, pid: 4100, command: 'node', cwd: '/work/storefront' }
let settings = { hasCompletedOnboarding: true, portFilter: { enabled: true, minPort: 3000, maxPort: 9000 }, portActionLogs: [] }
const answers = {
    ended: async () => true,
    refused: async () => false,
    failed: async () => { throw new Error('no answer') }
}
const api = {
    getSettings: async () => settings,
    saveSettings: async (next) => { settings = next; return true },
    getWorkspaces: async () => [],
    getFolders: async () => [],
    getTemplates: async () => [],
    syncWorktreeWorkspaces: async () => ({ success: true }),
    onPortUpdate: (tell) => { tell([port]); return () => {} },
    killProcess: (pid) => { window.asked.push(pid); return answers[window.answer]() }
}
// what the window asks for besides: a listener is never called, a question gets no answer
const rest = (own) => new Proxy(own, { get: (_, name) => own[name] ?? (/^on[A-Z]/.test(String(name)) ? () => () => {} : rest(() => new Promise(() => {}))) })
Object.assign(window, {
    asked: [],
    logged: () => settings.portActionLogs.map((log) => [log.action, log.port, log.details]),
    api: rest(api)
})
createRoot(document.getElementById('root')).render(<App />)
`

type Page = Window & { answer: string; asked: number[]; logged(): unknown[] }

let view: ComponentPage

test.beforeEach(async () => { view = await openComponentPage(ENTRY) })
test.afterEach(async () => { await view.close() })

async function killFromTheBar(answer: 'ended' | 'refused' | 'failed'): Promise<void> {
    await view.page.evaluate((given) => { (window as unknown as Page).answer = given }, answer)
    await view.page.locator('.cursor-context-menu').click({ button: 'right' })
    await view.page.locator('[data-testid="port-menu"] .text-red-400').click()
    await expect.poll(() => view.page.evaluate(() => (window as unknown as Page).asked.join())).toBe('4100')
}
const logged = (): Promise<string> => view.page.evaluate(() => JSON.stringify((window as unknown as Page).logged()))

for (const answer of ['refused', 'failed'] as const) {
    test(`T1475 a Kill Process that is ${answer} says so, and is not logged as ended`, async () => {
        await killFromTheBar(answer)
        await expect(view.page.locator('[data-testid="draft-handoff-notice"]')).toHaveText('Nothing was ended on port 3000. Check the list and try again.')
        expect(await logged()).toBe('[]')
    })
}

test('T1475 a Kill Process that ended the program is logged, and says nothing', async () => {
    await killFromTheBar('ended')
    await expect.poll(logged).toBe(JSON.stringify([['kill', 3000, 'Process terminated by user']]))
    await expect(view.page.locator('[data-testid="draft-handoff-notice"]')).toHaveCount(0)
})
