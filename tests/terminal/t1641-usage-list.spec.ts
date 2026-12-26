import { expect, test, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { openComponentPage } from './fixtures/component-page'

const DATA = `
const iso = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString()
const limit = (label, usedPercent, hours) => ({ label, usedPercent, resetsAt: iso(hours * 60) })
const services = [
    { name: 'Claude Code', agent: 'claude', rows: [
        { label: 'team', active: true, windows: [limit('7d', 62, 50)], runsOutAt: iso(31 * 60) },
        { label: 'home', windows: [limit('7d', 24, 74)] },
        { label: 'spare', windows: [limit('7d', 5, 120)] }
    ] },
    { name: 'Codex', agent: 'codex', rows: [{ windows: [limit('7d', 18, 91)] }] },
    { name: 'Devin', rows: [{ windows: [limit('1d', 12, 9), limit('7d', 33, 66)] }] },
    { name: 'Antigravity', rows: [{ windows: [limit('5h', 8, 3), limit('7d', 21, 80)] }] }
]
const list = { services, readAt: iso(-1) }
const locked = { label: 'work', active: true, status: 'token_expired', windows: [] }
const needsLogin = { ...list, services: [{ ...services[0], rows: [locked, ...services[0].rows.slice(1)] }, ...services.slice(1)] }
const stale = { readAt: iso(-80), unavailable: 'agent-swap', lastGood: true, services: [
    { ...services[0], rows: [{ ...services[0].rows[0], windows: [limit('5h', 97, -1), limit('7d', 51, 1)] }] }
] }
`

const phonePage = (answers: string) => DATA + `
import { createRoot } from 'react-dom/client'
import '@r/assets/index.css'
import '@r/phone/phone-theme.css'
import '@r/phone/phone.css'
import { PhoneUsagePanel } from '@r/phone/PhoneUsagePanel'
const answers = ${answers}
window.fetch = async () => Response.json(answers.shift())
createRoot(document.getElementById('root')).render(<PhoneUsagePanel onClose={() => {}} />)
`

const PHONE = phonePage(`[
    list,
    { services, readAt: iso(-40), unavailable: 'agent-swap', lastGood: true },
    { services: [], readAt: null },
    { services: [services[1]], readAt: iso(-2), unavailable: 'agent-swap' }
]`)

const macPage = (reading = 'list') => DATA + `
import { createRoot } from 'react-dom/client'
import App from '@r/App'
document.documentElement.classList.add('dark')
document.hasFocus = () => true
const session = (id: string) => ({ id, name: id, cwd: '/w', type: 'regular', notificationStatus: 'none', createdAt: 1 })
const settings = { hasCompletedOnboarding: true, showSessionTabs: true, showBots: false, newSessionView: 'terminal' }
const api: Record<string, unknown> = {
    getSettings: async () => settings, saveSettings: async () => true,
    getWorkspaces: async () => [{ id: 'w', name: 'Work', path: '/w', createdAt: 1, isExpanded: true, sessions: [session('Login page'), session('Release notes')] }],
    getFolders: async () => [], getTemplates: async () => [],
    getSessionTabs: async () => ({ ids: ['Login page'], activeId: 'Login page', previewIds: [] }), getSessionRelations: async () => [],
    syncWorktreeWorkspaces: async () => ({ success: true }),
    createTerminal: async () => ({ existed: true, snapshot: '~/work % ', snapshotSize: { cols: 100, rows: 30 }, attachToken: 1 }),
    listRemoteBots: async () => [], listRemoteHosts: async () => [], getChecklists: async () => [], getInbox: async () => [],
    listCrons: async () => ({ success: true, data: { crons: [] } }), listLoops: async () => ({ success: true, data: { projects: [] } }),
    getSharedWork: async () => ({ macs: [], items: [] }), getRemoteSessionStates: async () => ({}), getHostCatalog: async () => ({ hosts: [] }),
    setOnScreenSessions: () => {},
    getUsageSnapshot: async () => ({}),
    getUsageBar: async () => ${reading},
    getUsageList: async () => { await window.toMain('list'); return ${reading} },
    onUsageBarUpdate: (tell) => {
        window.highUsage = () => tell({ ...list, services: [
            { ...services[0], rows: [{ active: true, label: 'alpha'.repeat(10), windows: [limit('5h', 82, 4), limit('7d', 96, 27)] }] },
            services[1]
        ] })
        return () => {}
    }
}
const rest = (own) => new Proxy(own, { get: (_, name) => own[name] ?? (/^on[A-Z]/.test(String(name)) ? () => () => {} : rest(() => new Promise(() => {}))) })
window.api = rest(api)
createRoot(document.getElementById('root')).render(<App />)
`

async function resize(page: Page, width: number, height: number, folder = process.env.T1641_SHOTS) {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false })
    return async (name: string) => {
        if (folder) {
            fs.mkdirSync(folder, { recursive: true })
            const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
            fs.writeFileSync(path.join(folder, name + '.png'), Buffer.from(data, 'base64'))
        }
    }
}

test('T1641 phone shows a single list, a stale answer, an empty reading and a fallback', async () => {
    const view = await openComponentPage(PHONE, { appStyles: true })
    const { page } = view
    try {
        const shot = await resize(page, 390, 844)
        const panel = page.getByTestId('phone-usage-panel')
        const refresh = page.getByRole('button', { name: 'Read again' })
        const themes = async (name: string) => {
            for (const theme of ['light', 'dark']) {
                await page.evaluate((value) => {
                    document.documentElement.dataset.phoneTheme = value
                    document.documentElement.classList.toggle('dark', value === 'dark')
                }, theme)
                expect(await panel.evaluate((el) => el.scrollWidth)).toBe(390)
                await shot('phone-390-' + name + '-' + theme)
            }
        }
        await expect(panel).toContainText('read 1m ago')
        await expect(panel.locator('.phone-dock-section-title')).toHaveText(['Claude Code', 'Codex', 'Devin', 'Antigravity'])
        await expect(panel.locator('.phone-usage-bar')).toHaveCount(8)
        await expect(panel.getByText('active')).toHaveCount(1)
        await expect(panel).toContainText('Runs out in 1d 7h at this pace')
        await themes('list')
        await refresh.click()
        await expect(panel).toContainText("agent-swap didn't answer. These are its last numbers.")
        await expect(panel).toContainText('as of 40m ago')
        await expect(panel.locator('.phone-usage-bar')).toHaveCount(8)
        await themes('silent')
        await refresh.click()
        await expect(panel).toContainText('No usage yet — it shows after Claude Code or Codex runs on the Mac.')
        await expect(panel.locator('.phone-usage-bar')).toHaveCount(0)
        await themes('empty')
        await refresh.click()
        await expect(panel).toContainText("agent-swap didn't answer.")
        await expect(panel).not.toContainText('its last numbers')
        await expect(panel).toContainText('Codex')
        await themes('fallback')
    } finally {
        await view.close()
    }
})

test('T1641 Mac shows active usage and opens the list and alert settings', async () => {
    const view = await openComponentPage(macPage(), { appStyles: true })
    const { page } = view
    try {
        const bar = page.getByRole('button', { name: 'Usage', exact: true })
        const list = page.getByRole('dialog', { name: 'Usage' })
        await expect(bar).toContainText('CC team')
        await expect(bar).toContainText('7d 62%')
        await expect(bar).toContainText('Codex')
        await expect(bar).not.toContainText('home')
        expect(await view.received()).toEqual([])
        for (const width of [1280, 900]) {
            const shot = await resize(page, width, 800)
            await bar.click()
            await expect(list).toContainText('read 1m ago')
            await expect(list.getByText('Codex', { exact: true })).toHaveCount(1)
            await expect(list).toContainText('Antigravity')
            for (const element of [bar, list]) await expect(element).toBeInViewport({ ratio: 1 })
            await shot('mac-' + width)
            if (width === 1280) await page.keyboard.press('Escape')
            else await page.mouse.click(400, 400)
            await expect(list).toBeHidden()
        }
        expect(await view.received()).toEqual([['list'], ['list']])
        await page.evaluate(() => (window as unknown as { highUsage(): void }).highUsage())
        await expect(bar.getByText('5h 82%')).toHaveClass(/text-amber-400/)
        await expect(bar.getByText('7d 96%')).toHaveClass(/text-red-400/)
        await expect(bar).toBeInViewport({ ratio: 1 })
        await bar.click()
        await list.getByRole('button', { name: 'Usage alert settings' }).click()
        await expect(list).toBeHidden()
        await expect(page.getByText('Enable usage alerts', { exact: true })).toBeVisible()
    } finally {
        await view.close()
    }
})

test('T1641 M1 phone keeps accounts with a status but no numbers, even alone', async () => {
    const view = await openComponentPage(phonePage('[needsLogin, { ...list, services: [{ ...services[0], rows: [locked] }] }]'), { appStyles: true })
    const { page } = view
    try {
        const shot = await resize(page, 390, 844, process.env.T1641_FIX_SHOTS)
        const panel = page.getByTestId('phone-usage-panel')
        const account = panel.getByTestId('phone-usage-account').first()
        await expect(account).toContainText('work')
        await expect(account).toContainText('active')
        await expect(account).toContainText('token expired')
        await expect(account.locator('.phone-usage-bar')).toHaveCount(0)
        await expect(panel).toContainText('home')
        for (const theme of ['light', 'dark']) {
            await page.evaluate((value) => {
                document.documentElement.dataset.phoneTheme = value
                document.documentElement.classList.toggle('dark', value === 'dark')
            }, theme)
            await shot('phone-390-status-' + theme)
        }
        await page.getByRole('button', { name: 'Read again' }).click()
        await expect(panel).not.toContainText('home')
        await expect(panel).toContainText('token expired')
        await expect(panel).not.toContainText('No usage yet')
    } finally {
        await view.close()
    }
})

test('T1641 M1 Mac shows the active account and its status in both places', async () => {
    const view = await openComponentPage(macPage('needsLogin'), { appStyles: true })
    const { page } = view
    try {
        const shot = await resize(page, 900, 800, process.env.T1641_FIX_SHOTS)
        const bar = page.getByRole('button', { name: 'Usage', exact: true })
        const list = page.getByRole('dialog', { name: 'Usage' })
        await bar.click()
        for (const element of [bar, list]) {
            await expect(element).toContainText('work')
            await expect(element).toContainText('token expired')
            await expect(element).toContainText('Codex')
            await expect(element).toBeInViewport({ ratio: 1 })
        }
        await expect(list).toContainText('home')
        await shot('mac-900-status')
    } finally {
        await view.close()
    }
})

const INPUTS = DATA + `
import { createRoot } from 'react-dom/client'
import { UsageIndicator } from '@r/components/UsageIndicator'
import { trackSessionInputFocus } from '@r/utils/sessionInputFocus'
trackSessionInputFocus()
window.api = { getUsageBar: async () => stale, onUsageBarUpdate: () => () => {}, getUsageList: async () => stale }
createRoot(document.getElementById('root')).render(<main>
    <div data-session-id="a"><textarea className="xterm-helper-textarea" /></div>
    <div data-session-id="b" className="chat-view"><textarea data-app-shortcuts="true" /></div>
    <iframe srcDoc="<button>Inside</button>" />
    <UsageIndicator claudeThreshold={80} codexThreshold={80} onOpenSettings={() => {}} />
</main>)
`

test.describe('T1641 keyboard and stale readings', () => {
    let view: Awaited<ReturnType<typeof openComponentPage>>
    test.beforeAll(async () => { view = await openComponentPage(INPUTS) })
    test.afterAll(async () => { await view.close() })
    const bar = () => view.page.getByRole('button', { name: 'Usage', exact: true })
    const list = () => view.page.getByRole('dialog', { name: 'Usage' })

    test('S1 expired readings stay in the last answer but leave the bar', async () => {
        await expect(bar()).toContainText('7d 51%')
        await expect(bar()).not.toContainText('97%')
        await bar().click()
        await expect(list()).toContainText('as of 1h ago')
        await expect(list()).toContainText('97%')
        await view.page.keyboard.press('Escape')
    })

    test('S2 Escape returns to the terminal or Chat, or the keyboard trigger', async () => {
        const { page } = view
        for (const input of [page.locator('.xterm-helper-textarea'), page.locator('.chat-view textarea')]) {
            await input.focus()
            await bar().click()
            await expect(list()).toBeVisible()
            await page.keyboard.press('Escape')
            await expect(input).toBeFocused()
            await page.keyboard.type('abc')
            await expect(input).toHaveValue('abc')
        }
        await bar().focus()
        await page.keyboard.press('Enter')
        await expect(list()).toBeVisible()
        await page.keyboard.press('Tab')
        await expect(list().getByRole('button')).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(bar()).toBeFocused()
    })

    test('S2 moving focus to another session closes without taking its Escape', async () => {
        const { page } = view
        await bar().click()
        await expect(list()).toBeVisible()
        const other = page.locator('.chat-view textarea')
        await other.focus()
        await expect(list()).toBeHidden()
        await page.keyboard.press('Escape')
        await expect(other).toBeFocused()
    })

    test('S2 clicking inside a frame closes the list', async () => {
        const { page } = view
        await bar().click()
        await expect(list()).toBeVisible()
        await page.frameLocator('iframe').getByText('Inside').click()
        await expect(list()).toBeHidden()
    })
})
