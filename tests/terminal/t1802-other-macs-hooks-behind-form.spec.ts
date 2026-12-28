import { test, expect } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

/** T1802 — the bot screen under its job form: that Mac's hooks are not asked for until the form is closed. */
const ENTRY = `
import { createRoot } from 'react-dom/client'
import { BotsPage } from '@r/components/Bots/BotsPage'

document.hasFocus = () => true
const mini = { id: 'mini', name: 'Mini', hostIds: ['h'], direct: true, reachable: true, older: false, asOf: null }
window.asked = 0
const api = {
    listBots: async () => ({ root: '', bots: [] }),
    listRemoteBots: async () => [{ hostId: 'h', hostName: 'Mini', host: 'mini', problem: null, bots: [{ name: 'ops', sessionId: null, openItems: 0, needsYou: 0, memory: null }] }],
    listCrons: async () => ({ success: true, data: { crons: [] } }), getSharedWork: async () => ({ macs: [mini], items: [] }),
    remoteBotDetails: async () => ({ memory: null, details: null, crons: [], webhooks: null, problems: {}, readAt: 1 }),
    getOwnerCronChoices: async () => ({ ok: true, value: { folders: [], bots: ['ops'], loops: [] } }),
    getChecklists: async () => [], getRemoteSessionStates: async () => ({}), getHostCatalog: async () => ({ hosts: [] }), listRemoteBotItems: async () => ({ items: [], problem: null }),
    getBotWebhooks: async () => ({ enabled: false, port: 0, running: false, hooks: [] }),
    getTextHooks: async () => ({ hooks: [] }),
    getResourceMacs: async () => ({ here: 'MacBook', others: [mini] }),
    getOtherMacTextHooks: async () => { window.asked++; return { ok: true, hooks: [], unread: 0 } }
}
window.api = new Proxy(api, { get: (all, name) => all[name] ?? (name.startsWith('on') ? () => () => {} : async () => null) })
createRoot(document.getElementById('root')).render(<BotsPage active workspaces={[]} onShowSession={() => {}} onBack={() => {}} />)
`

test('T1802 a job form over the bot screen: no Mac is asked for hooks until it is closed', async () => {
    const { page, close } = await openComponentPage(ENTRY)
    try {
        const asked = (): Promise<number> => page.evaluate(() => (window as unknown as { asked: number }).asked)
        await expect(page.locator('[data-bot-section="hooks"]')).toContainText('No hook on Mini names ops')
        await page.locator('[data-bot-cron-new="prompt"]').click()
        await expect(page.getByTestId('autocron-form')).toBeVisible()
        const before = await asked()
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await page.waitForTimeout(200)
        expect(await asked()).toBe(before)
        await page.getByTestId('autocron-form').getByRole('button', { name: 'Cancel' }).click()
        await expect.poll(asked).toBe(before + 1)
    } finally {
        await close()
    }
})
