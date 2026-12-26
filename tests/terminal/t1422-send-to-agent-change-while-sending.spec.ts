import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1422 — «Send to agent»: how a send to one session went is never shown as how it went for another picked meanwhile. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { SendToAgentHost, requestSendToAgent } from '@r/components/SendToAgentDialog'

const session = (id: string, name: string) => ({ id, name, cwd: '/w', cliToolName: 'claude' })
const workspaces = [{ id: 'w', name: 'Work', path: '/w', createdAt: 1, sessions: [session('about', 'About'), session('a', 'Alpha'), session('b', 'Bravo')] }]
const sends: Array<{ to: string; answer: (result: unknown) => void }> = []
Object.assign(window, {
    sent: () => sends.map((send) => send.to), answer: (at: number, result: unknown) => sends[at].answer(result),
    api: {
        getRecentSessions: async () => [], peekSessions: async () => [], listChatCommands: async () => [],
        sendChatMessage: (to: string) => new Promise((answer) => sends.push({ to, answer }))
    }
})
createRoot(document.getElementById('root')!).render(<div><SendToAgentHost workspaces={workspaces as never} relations={[]} chat={undefined} onOpenSession={() => {}} /><i /></div>)
setTimeout(() => requestSendToAgent('about'), 50)
`

type Probe = { sent: () => string[]; answer: (at: number, result: unknown) => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.locator('[data-send-to-agent="about"]')).toBeVisible()
})
test.afterAll(async () => view.close())

const sent = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Probe).sent())
const answer = (at: number, result: unknown): Promise<void> => view.page.evaluate(([n, value]) => (window as unknown as Probe).answer(n as number, value), [at, result] as const)

async function sendToAlpha(): Promise<void> {
    await view.page.locator('[data-send-row="a"]').click()
    await view.page.locator('[data-send-words]').fill('look at this')
    await view.page.locator('[data-send-words]').press('Enter')
    await expect.poll(sent).toEqual(['a'])
}

test('T1422 a send to Alpha that ends after Bravo was picked does not close the window for Bravo', async () => {
    await sendToAlpha()
    const change = view.page.locator('[data-send-change]')
    // either it cannot be changed while the send is on its way, or the answer stays Alpha's
    if (await change.isVisible() && await change.isEnabled()) {
        await change.click()
        await view.page.locator('[data-send-row="b"]').click()
        await answer(0, { status: 'sent' })
        await view.page.waitForTimeout(200)
        await expect(view.page.locator('[data-send-target="b"]')).toBeVisible()
        await expect(view.page.locator('[data-send-status]')).not.toHaveAttribute('data-send-status', 'sent')
        await expect(view.page.locator('[data-send-words]')).toBeEnabled()
    } else {
        await answer(0, { status: 'sent' })
        await expect(view.page.locator('[data-send-status="sent"]')).toBeVisible()
        await expect(view.page.locator('[data-send-target="a"]')).toBeVisible()
    }
})

test('T1422 a late refusal from Alpha does not offer to send to Bravo again', async () => {
    await sendToAlpha()
    const change = view.page.locator('[data-send-change]')
    if (!(await change.isVisible()) || !(await change.isEnabled())) {
        // it waits for Alpha's answer: nothing can go to Bravo meanwhile
        await expect(view.page.locator('[data-send-target="a"]')).toBeVisible()
        expect(await sent()).toEqual(['a'])
        return
    }
    await change.click()
    await view.page.locator('[data-send-row="b"]').click()
    await view.page.locator('[data-send-words]').press('Enter')
    await expect.poll(sent).toEqual(['a', 'b'])
    await answer(1, { status: 'sent' })
    await expect(view.page.locator('[data-send-status="sent"]')).toBeVisible()
    await answer(0, { status: 'rejected', reason: 'awaiting_input', message: 'It is asking something' })
    await view.page.waitForTimeout(200)
    await expect(view.page.locator('[data-send-status]')).toHaveAttribute('data-send-status', 'sent')
})

test('T1422 a refusal is said and the words stay, as before', async () => {
    await sendToAlpha()
    await answer(0, { status: 'rejected', reason: 'awaiting_input', message: 'It is asking something' })
    await expect(view.page.locator('[data-send-status="rejected"]')).toHaveText('It is asking something')
    await expect(view.page.locator('[data-send-words]')).toHaveValue('look at this')
    // and another one can be picked now
    await view.page.locator('[data-send-change]').click()
    await view.page.locator('[data-send-row="b"]').click()
    await expect(view.page.locator('[data-send-target="b"]')).toBeVisible()
})
