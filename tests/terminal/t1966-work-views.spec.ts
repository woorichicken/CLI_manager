import { test, expect } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { WorkContext } from '@r/components/Board/WorkRows'
import { WorkViews } from '@r/components/Board/WorkViews'
import { DEFAULT_BOARD_DISPLAY } from '@r/utils/board'
import { workForest } from '@r/utils/workViews'

const root = createRoot(document.getElementById('root'))
const node = (id, ...children) => ({ id, children })
const face = { name: 'Planner', hostId: null }
window.api = { getConversation: async () => null }
window.show = (view, id = 'bot', state = 'idle', hasTurn = true, fixture = {}) => {
    const { loose = false, live = false, nested = false, target = 'worker' } = fixture
    const bots = [{ key: 'planner', face, sessionId: id, toDo: 0 }]
    if (nested) bots.push({ key: 'helper', face: { name: 'Helper', hostId: null }, sessionId: 'talk', toDo: 0 })
    const trees = nested ? [node(id, node('other', node('worker'), node('talk')))] : [node(id, ...(loose ? [] : [node('worker')]), node('other'), node('talk'))]
    const forest = workForest({ trees, bots, scope: 'bots', role: k => nested ? 'lead' : k === 'talk' ? 'talk' : 'work' })
    const cards = new Map([id, 'worker', 'other', 'talk'].map(k => [k, {
        id: k, name: k, state: k === 'worker' ? state : 'idle', tags: [], line: 'words', lineKind: 'line',
        bot: k === id ? face : null, chat: true, ago: '2m', quietSince: live && k === target ? 1 : undefined
    }]))
    const turns = hasTurn ? [{ id: target, key: 'finished:' + target, kind: 'finished', at: 1 }] : []
    root.render(<WorkContext.Provider value={{ display: DEFAULT_BOARD_DISPLAY, live, peekId: null, onOpen: () => {}, onShow: () => {} }}>
        <WorkViews view={view} forest={forest} loose={loose ? ['worker'] : []} cards={cards} turns={turns} questions={[]} now={500} linkSchemes={[]} />
    </WorkContext.Provider>)
}
window.show('tree')
`

test('T1966 reply survives a new turn, bots keep their fold, Teams has no nested buttons', async () => {
    const ctx = await openComponentPage(ENTRY, { appStyles: true })
    try {
        const { page } = ctx
        const worker = page.locator('[data-board-card="worker"]')
        await expect(worker).toBeVisible()
        await expect(page.locator('[data-board-card="other"]')).toHaveCount(0)
        await page.locator('[data-work-turn-reply]').click()
        const input = page.getByTestId('inbox-reply-input')
        await input.fill('pending')
        await page.evaluate(() => (window as any).show('tree', 'bot', 'working', false))
        await expect(input).toBeFocused()
        await expect(input).toHaveValue('pending')
        await input.press('Escape')
        await page.locator('[data-work-fold="bot"]').click()
        await page.evaluate(() => (window as any).show('tree', 'replacement', 'waiting', false))
        await expect(page.locator('[data-work-fold="replacement"]')).toHaveAttribute('aria-expanded', 'false')
        await expect(page.locator('[data-board-card="talk"]')).toHaveCount(0)
        await expect(page.getByTestId('inbox-reply-kept')).toHaveText(/pending/)
        await page.evaluate(() => (window as any).show('teams', 'bot', 'done', true, { nested: true }))
        await expect(page.locator('[data-work-team="bot"]')).toBeVisible()
        for (const [id, state] of [['worker', 'done'], ['talk', 'idle']]) {
            await expect(page.locator(`[data-work-team="other"] [data-board-card="${id}"] [data-board-status-icon="${state}"]`)).toBeVisible()
        }
        await expect(page.locator('button button')).toHaveCount(0)
    } finally { await ctx.close() }
})

test('T1966 leaving Work cancels queued last words before another read can start', async () => {
    const ctx = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import { WorkContext, Words } from '@r/components/Board/WorkRows'
        import { DEFAULT_BOARD_DISPLAY } from '@r/utils/board'
        const root = createRoot(document.getElementById('root'))
        window.reads = []
        const waiting = []
        window.api = { getConversation: id => {
            window.reads.push(id)
            return new Promise(resolve => waiting.push(resolve))
        } }
        window.release = () => waiting.splice(0).forEach(resolve => resolve(null))
        window.show = live => root.render(<WorkContext.Provider value={{ live, display: DEFAULT_BOARD_DISPLAY }}>
            {Array.from({ length: 9 }, (_, i) => <Words key={i} card={{ id: String(i), state: 'idle', chat: true, quietSince: 1, lineKind: 'line' }} />)}
            <span>{live ? 'front' : 'behind'}</span>
        </WorkContext.Provider>)
        window.show(true)
    `)
    try {
        const reads = () => ctx.page.evaluate(() => (window as any).reads.length)
        await expect.poll(reads).toBe(4)
        await ctx.page.evaluate(() => (window as any).show(false))
        await expect(ctx.page.getByText('behind')).toBeAttached()
        await ctx.page.evaluate(() => (window as any).release())
        expect(await reads()).toBe(4)
        await ctx.page.evaluate(() => (window as any).show(true))
        await expect.poll(reads).toBe(8)
    } finally { await ctx.close() }
})

test('T1966 a visible row keeps keyboard focus when a reply button appears or disappears', async () => {
    const ctx = await openComponentPage(ENTRY, { appStyles: true })
    try {
        const { page } = ctx
        const worker = page.locator('[data-board-card="worker"]')
        await worker.focus()
        await page.evaluate(() => (window as any).show('tree', 'bot', 'waiting', false))
        await expect(page.locator('[data-work-turn-reply]')).toHaveCount(0)
        await expect(worker).toBeFocused()
        await page.evaluate(() => (window as any).show('tree'))
        await expect(page.locator('[data-work-turn-reply]')).toBeVisible()
        await expect(worker).toBeFocused()
    } finally { await ctx.close() }
})

test('T1966 only the newest 500 fold keys survive loading and toggling', async () => {
    const ctx = await openComponentPage(`
        localStorage.setItem('work-tree-folds', JSON.stringify(['bot:planner', ...Array.from({ length: 500 }, (_, i) => 'session:' + i)]))
        ${ENTRY}
    `)
    try {
        const fold = ctx.page.locator('[data-work-fold="bot"]')
        await expect(fold).toHaveAttribute('aria-expanded', 'true')
        const keys = () => ctx.page.evaluate(() => JSON.parse(localStorage.getItem('work-tree-folds')!))
        await expect.poll(keys).toHaveLength(500)
        await fold.click()
        await expect.poll(keys).toContain('bot:planner')
        const saved = await keys()
        expect(saved).toHaveLength(500)
        expect(saved[0]).toBe('session:1')
        expect(saved.at(-1)).toBe('bot:planner')
    } finally { await ctx.close() }
})

test('T1966 Teams waits to read the turn, then Done leaves a newer turn intact', async () => {
    const ctx = await openComponentPage(ENTRY, { appStyles: true })
    try {
        const { page } = ctx
        await page.evaluate(() => {
            const api = window as any
            api.api.getConversation = () => new Promise(resolve => { api.release = () => resolve(null) })
            api.show('teams', 'bot', 'idle', true, { live: true, target: 'talk' })
        })
        const done = page.getByRole('button', { name: 'Done', exact: true })
        await expect(done).toBeDisabled()
        await page.evaluate(() => (window as any).release())
        await expect(done).toBeEnabled()
        await page.evaluate(() => localStorage.setItem('work-your-turn', JSON.stringify({ talk: { at: 2 } })))
        await done.click()
        expect(await page.evaluate(() => JSON.parse(localStorage.getItem('work-your-turn')!))).toEqual({ talk: { at: 2 } })
        await expect(page.locator('[data-board-card="talk"]')).toBeFocused()
    } finally { await ctx.close() }
})

test('T1966 Teams gives an unlinked session inline Reply and Done', async () => {
    const ctx = await openComponentPage(ENTRY, { appStyles: true })
    try {
        await ctx.page.evaluate(() => (window as any).show('teams', 'bot', 'idle', true, { loose: true }))
        const row = ctx.page.locator('[data-work-section="loose"] [data-work-turn="worker"]')
        await expect(row.locator('[data-work-turn-done]')).toBeVisible()
        await row.locator('[data-work-turn-reply]').click()
        await row.getByTestId('inbox-reply-input').fill('draft')
        await expect(ctx.page.locator('[data-work-section="your-turn"]')).toHaveCount(0)
    } finally { await ctx.close() }
})
