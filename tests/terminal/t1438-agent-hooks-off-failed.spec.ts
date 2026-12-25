import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1438 — Turning the agent hooks off, or one of the connections, when a config file could not be changed says so: the switch
 * alone read as «taken out» while the file still held them.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AgentIntegrationSettings } from '@r/components/AgentIntegrationSettings'

const on = { enabled: true, claudeHooks: true, claudeStatusLine: true, codexNotify: true }
const installed = { claudeHooks: { installed: true }, claudeStatusLine: { installed: true }, codexNotify: { installed: true } }
const failed = { installed: false, error: 'settings.json is not valid JSON' }
const query = new URLSearchParams(location.search)
const broken = !query.has('fine')
const after = broken ? { ...installed, claudeHooks: failed, claudeStatusLine: failed, codexNotify: { installed: false } }
    : { claudeHooks: { installed: false }, claudeStatusLine: { installed: false }, codexNotify: { installed: false } }
const afterOne = { ...installed, claudeHooks: failed, codexNotify: broken ? { installed: false, error: 'notify spans multiple lines' } : { installed: false } }
Object.assign(window, { api: { getHookState: async () => installed, setHookIntegration: async (next: typeof on) => ({ success: true, data: next.enabled ? afterOne : after }), setUsageAlerts: async () => true } })
function Page() {
    const [hooks, setHooks] = useState(on)
    return <AgentIntegrationSettings hooks={hooks as never} onChange={(next) => setHooks(next.agentHooks as never)} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const open = async (query: string): Promise<void> => {
    const url = new URL(view.page.url())
    url.search = query
    await view.page.goto(url.href)
    await expect(view.page.getByText('Connected').first()).toBeVisible()
}
/** The first switch of the panel: Enable Official Integration. */
const turnOff = () => view.page.locator('button.rounded-full').first().click()

test('a file that could not be changed is named after the switch goes off', async () => {
    await open('')
    await turnOff()
    await expect(view.page.getByText('settings.json is not valid JSON').first()).toBeVisible()
})

/** Codex — turn completion, the last of the connections. */
const turnOffCodex = () => view.page.locator('button.rounded-full').nth(3).click()

test('one connection that could not be taken out is named, and only that one', async () => {
    await open('')
    await turnOffCodex()
    await expect(view.page.getByTestId('agent-hooks-left')).toHaveText('Codex — turn completion — not taken outnotify spans multiple lines')
    // the one that is on says what is wrong with it in its own place
    await expect(view.page.getByText('settings.json is not valid JSON')).toHaveCount(1)
    await turnOffCodex()
    await expect(view.page.getByTestId('agent-hooks-left')).toHaveCount(0)
})

test('one connection that was taken out says nothing', async () => {
    await open('?fine')
    await turnOffCodex()
    await expect(view.page.getByText('settings.json is not valid JSON')).toHaveCount(1)
    await expect(view.page.getByTestId('agent-hooks-left')).toHaveCount(0)
})

test('a switch that worked says nothing', async () => {
    await open('?fine')
    await turnOff()
    await expect(view.page.getByText('Connections')).toHaveCount(0)
    await expect(view.page.getByText(/not valid/)).toHaveCount(0)
})

test('what could not be taken out stays named when another connection is turned off and on', async () => {
    await open('')
    await turnOffCodex()
    const left = view.page.getByTestId('agent-hooks-left')
    await expect(left).toContainText('Codex')
    const claudeHooks = view.page.locator('button.rounded-full').nth(1)
    await claudeHooks.click()
    await expect(left).toContainText('Codex')
    await claudeHooks.click()
    await expect(left).toHaveText('Codex — turn completion — not taken outnotify spans multiple lines')
})
