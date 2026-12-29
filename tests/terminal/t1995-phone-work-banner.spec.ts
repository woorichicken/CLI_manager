import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1995 — the whole phone page with Work open: its banner is left out for a question that is there to be read, up for one that is searched or scrolled away; a list read under another access goes. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { PhoneApp } from '@r/phone/PhoneApp'
import { isOnWorkCard } from '@r/phone/PhoneWorkPanel'
import '@r/phone/phone-theme.css'
import '@r/phone/phone.css'

const asked = { kind: 'question', question: 'Ship it?', context: [], answerable: true, dialog: 'd', signature: 's', options: [{ index: 0, number: 1, label: 'Yes' }, { index: 1, number: 2, label: 'No' }] }
Object.assign(window, { me: { access: 'full', role: 'drive', via: 'device' }, asked, isOnWorkCard, list: { sessions: [], sessionFolders: [], worksHere: true, work: { turns: [], finished: [], checking: 0, otherBots: [] } } })
window.fetch = async (url) => {
    const path = String(url)
    if (path.endsWith('/answer') && window.drops) throw new TypeError('Failed to fetch')
    if (path.includes('/sessions') && window.held) return new Promise((resolve) => window.held.push((list) => resolve(new Response(JSON.stringify(list)))))
    if (path.endsWith('/answer')) return new Response(JSON.stringify({ status: 'rejected', reason: 'not_running', message: 'Not now.' }))
    const body = path.includes('/sessions') ? window.list : path.includes('/conversation') ? { agent: 'claude', turns: [], totalTurns: 0, truncated: false, working: false, queued: [], prompt: window.asked } : path.includes('/me') ? window.me : { threads: [], commands: [], triggers: [], tasks: [], moreRunning: 0 }
    return new Response(JSON.stringify(body), { status: 200 })
}
createRoot(document.getElementById('root')).render(<PhoneApp />)
`

let view: ComponentPage
let home = ''
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(8_000)
    home = await view.app.evaluate(() => process.env.COMPONENT_WINDOW_PAGE!)
    await view.page.setViewportSize({ width: 390, height: 700 })
})
test.afterAll(async () => view.close())

const at = (id: string) => view.page.getByTestId(id)
const NAMES = Array.from({ length: 30 }, (_, i) => `row-${String(i).padStart(2, '0')}`)
const show = (waiting: string[]): Promise<void> => view.page.evaluate(([names, ids]) => {
    const page = window as unknown as { list: { sessions: object[] } }
    page.list = { ...page.list, sessions: names.map((id) => ({ id, name: id, workspaceId: 'w', workspaceName: 'Shop', agent: 'claude', state: ids.includes(id) ? 'waiting' : 'idle', ...(ids.includes(id) ? { question: 'Ship it?' } : {}) })) }
}, [NAMES, waiting] as const)
const card = (id: string) => view.page.locator(`[data-testid="phone-work-question"][data-session-id="${id}"]`)

test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.goto(`file://${home}`)
    await show([])
    await at('phone-board-entry').click()
    await expect(at('phone-board-row').first()).toBeVisible()
})

test('T1995 a question that comes up on a card in sight has no banner over it', async () => {
    await show(['row-03'])
    await expect(card('row-03')).toBeVisible()
    await view.page.waitForTimeout(300)
    await expect(at('phone-droplet')).toHaveCount(0)
})

test('T1995 searched away, it has one; the search gone, the card takes its place', async () => {
    await at('phone-work-find').click()
    await at('phone-work-find-input').fill('row-1')
    await show(['row-03'])
    await expect(at('phone-droplet')).toContainText('row-03')
    await expect(card('row-03')).toHaveCount(0)
    await at('phone-work-find').click()
    await expect(card('row-03')).toBeVisible()
    await expect(at('phone-droplet')).toHaveCount(0, { timeout: 5_000 })
})

test('T1995 of two at once, the one that is not in sight is told', async () => {
    await at('phone-work-find').click()
    await at('phone-work-find-input').fill('row-03')
    await show(['row-03', 'row-20'])
    await expect(card('row-03')).toBeVisible()
    await expect(at('phone-droplet')).toContainText('row-20')
})

test('T1995 scrolled away, it has one', async () => {
    await view.page.getByTestId('phone-board-list').evaluate((list) => list.scrollTo(0, list.scrollHeight))
    await show(['row-03'])
    await expect(at('phone-droplet')).toContainText('row-03')
})

test('T1995 of an unfolded question with only its options left in sight, it has one', async () => {
    await view.page.evaluate(() => { (window as unknown as { asked: { question: string } }).asked.question = 'A long question that goes on. '.repeat(40) })
    await show(['row-03'])
    await at('phone-work-question-open').click()
    await expect(card('row-03').getByTestId('phone-row-answer')).toHaveCount(2)
    await card('row-03').getByTestId('phone-row-answer').last().evaluate((option) => {
        const list = option.closest('.phone-dock-list')!
        list.scrollTop += option.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom + 200
    })
    await expect(card('row-03').getByTestId('phone-row-answer').first()).toBeInViewport()
    const isInSight = (): Promise<boolean> => view.page.evaluate(() => (window as unknown as { isOnWorkCard: (droplet: object) => boolean }).isOnWorkCard({ sessionId: 'row-03', kind: 'waiting' }))
    expect(await isInSight()).toBe(false)
    await view.page.getByTestId('phone-board-list').evaluate((list) => list.scrollTo(0, 0))
    expect(await isInSight()).toBe(true)
})

test('T1995 a phone that may only watch from now on shows nothing it read before, nor what was still on its way', async () => {
    type Page = { list: object; me: object; held?: Array<(list: object) => void> }
    const listOf = (link: object, more: object = {}): object => ({
        sessions: [{ id: 'plan', name: 'plan', workspaceId: 'w', workspaceName: 'Shop', agent: 'claude', state: 'idle' }], sessionFolders: [], worksHere: true, ...more,
        work: { turns: [{ kind: 'request', key: 'request:r', requestId: 'r', sessionId: 'plan', at: 100, text: 'Sign in here', target: 't', ...link }], finished: [], checking: 0, otherBots: [] }
    })
    const release = (at: number, list: object): Promise<void> => view.page.evaluate(([i, l]) => (window as unknown as Page).held![i as number](l as object), [at, list] as const)
    const held = (): Promise<number> => view.page.evaluate(() => (window as unknown as Page).held!.length)
    const own = { url: 'https://example.com/login?code=1' }
    await view.page.evaluate((list) => { (window as unknown as Page).list = list }, listOf(own))
    await at('phone-work-turn-open').click()
    await expect(at('phone-work-link')).toBeVisible()

    await view.page.evaluate(() => Object.assign(window, { held: [], me: { access: 'full', role: 'watch', via: 'device', chatSettingsRev: 2 } }))
    await expect.poll(held, { timeout: 6_000 }).toBe(1)
    await view.page.waitForTimeout(550)
    await at('phone-work-done').click()
    await expect.poll(held).toBe(2)
    await release(0, listOf(own, { chatSettingsRev: 2 }))
    await expect.poll(held).toBe(3)
    await expect(at('phone-work-link')).toHaveCount(0)
    await expect(at('phone-board-panel')).not.toContainText('Sign in here')
    await release(1, listOf(own, { chatSettingsRev: 2 }))
    await view.page.waitForTimeout(300)
    await expect(at('phone-board-panel')).not.toContainText('Sign in here')
    await release(2, listOf({ linkHidden: true }, { chatSettingsRev: 2 }))
    await expect(at('phone-work-turn')).toContainText('Sign in here')
    await expect(at('phone-work-link')).toHaveCount(0)
})

test('T1995 that the Mac did not say what it did with the last answer is said until the next one goes', async () => {
    type Page = { asked: Record<string, unknown> | null; drops: boolean }
    const UNSURE = 'The Mac did not say whether it took your last answer. Look at the chat before you answer again.'
    const row = card('row-03')
    const readAgain = async (): Promise<void> => {
        await view.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
        await view.page.waitForTimeout(200)
    }
    const reads = (question: string | null): Promise<void> => view.page.evaluate((q) => {
        const page = window as unknown as Page & { first: object }
        page.first ??= page.asked!
        page.asked = q === null ? null : { ...page.first, question: q, dialog: q, signature: q }
    }, question)
    const waits = (question?: string): Promise<void> => view.page.evaluate((q) => {
        const page = window as unknown as { list: { sessions: Array<{ id: string; state: string; question?: string }> } }
        page.list = { ...page.list, sessions: page.list.sessions.map((one) => (one.id === 'row-03' ? { ...one, state: q ? 'waiting' : 'idle', question: q } : one)) }
    }, question)
    const unfold = (): Promise<void> => row.getByTestId('phone-work-question-open').click()
    const drops = (on: boolean): Promise<void> => view.page.evaluate((d) => { (window as unknown as Page).drops = d }, on)
    const pick = async (): Promise<void> => {
        await view.page.waitForTimeout(550)
        await row.getByTestId('phone-row-answer').first().click()
    }
    await show(['row-03'])
    await reads('Ship it?')
    await readAgain()
    await unfold()
    await drops(true)
    await pick()
    await expect(row).toContainText(UNSURE)

    const steps: Array<[string, () => Promise<void>]> = [
        ['the screen has no question for once', async () => { await reads(null); await readAgain(); await reads('Ship it?'); await readAgain() }],
        ['the next one, in the same words of the list', async () => { await reads('Another?'); await readAgain() }],
        ['the next one, in other words of the list', async () => { await waits('Another?'); await readAgain() }],
        ['folded', unfold],
        ['searched away and back', async () => {
            await at('phone-work-find').click()
            await at('phone-work-find-input').fill('row-07')
            await expect(row).toHaveCount(0)
            await at('phone-work-find-input').fill('')
            await expect(row).toBeVisible()
        }],
        ['gone from the list and back', async () => { await waits(); await readAgain(); await expect(row).toHaveCount(0); await waits('Ship it?'); await reads('Ship it?'); await readAgain() }],
        ['its chat opened', async () => {
            await unfold()
            await row.getByTestId('phone-work-open').click()
            await expect(at('phone-session')).toHaveAttribute('data-lens', 'chat')
            await view.page.goBack()
            await expect(row).toBeVisible()
        }]
    ]
    for (const [name, step] of steps) {
        await step()
        await expect(row, name).toContainText(UNSURE)
    }

    if (await row.getByTestId('phone-row-answer').count() === 0) await unfold()
    await drops(false)
    await pick()
    await expect(row.getByTestId('phone-row-answer').first()).toBeEnabled()
    await expect(row, 'the next answer was refused, for sure').not.toContainText(UNSURE)

})
