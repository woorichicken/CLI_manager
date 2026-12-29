import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1584 — the star on the memo pad and on the Memos page's cards, over the main process's own memo code: it marks the
 * page shown, goes with it through typing, new and deleted pages, and «Important» leaves only the marked pages.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { MemosPage } from '@r/components/Memos/MemosPage'
import { SessionMemo } from '@r/components/SessionMemo'
import { HostMemos } from '../../main/HostMemos'
import { ClosedMemos } from '../../main/ClosedMemos'
import { readMemoEdit } from '../../shared/memoStars'
import { starredPagesIn } from '../../shared/hostMemo'

const workspaces = [{ id: 'w1', name: 'Shop', path: '/w', sessions: [
    { id: 's1', name: 'Lead', memo: 'cart first', memoPages: ['check before release', 'ask about refunds'] },
    { id: 's2', name: 'Pay', memo: 'card box too narrow' },
    { id: 's3', name: 'List', memo: 'photos 4:3' }] }]
const drawn = structuredClone(workspaces)
const data: Record<string, unknown> = { closedMemos: [{ sessionId: 'old', name: 'Old', folder: 'Shop', pages: ['kept words', 'more words'], closedAt: 1 }] }
let tellClosed = (_memos: unknown) => {}, tellStars = (_starred: unknown) => {}, tellSession = (_event: unknown) => {}
const closed = new ClosedMemos({ store: { get: (key) => data[key], set: (key, value) => { data[key] = value } }, changed: (memos) => tellClosed(memos) })
const memos = new HostMemos({
    workspaces: () => workspaces as never, save: () => {}, sending: () => {}, send: async () => { throw new Error('no') },
    changed: (_w, session, memoWritten) => tellSession({ type: 'updated', sessionId: session.id, memoWritten, session: structuredClone(session) }),
    starred: (sessionId, stars) => tellStars({ sessionId, stars })
})
const stored = (id: string) => workspaces[0].sessions.find((s) => s.id === id) as never as { memo: string; memoPages?: string[] }
Object.assign(window, {
    phoneWrites: (id: string, pages: string[]) => memos.write(id, pages, { tell: true }),
    has: (id: string) => ({ pages: [stored(id).memo, ...(stored(id).memoPages ?? [])], at: starredPagesIn(stored(id)) }),
    api: {
        updateSessionMemo: async (_w: string, id: string, memo: string, more: string[], seen: string[], from: number[]) => memos.write(id, [memo, ...more], { seen, edit: readMemoEdit(seen, [memo, ...more], from) }),
        starMemoPage: async (id: string, pages: string[], index: number, on: boolean) => memos.star(id, pages, index, on) ?? closed.star(id, pages, index, on),
        onMemoStarred: (listener: typeof tellStars) => { tellStars = listener; return () => {} },
        onControlApiSession: (listener: typeof tellSession) => { tellSession = listener; return () => {} },
        onSessionScreenStatus: () => () => {}, onYourTurn: () => () => {}, getYourTurn: async () => ({}), getSessionScreenStatuses: async () => ({ enabled: false, running: true, statuses: [] }),
        listChatCommands: async () => [],
        getWorkspaces: async () => structuredClone(workspaces), onClosedMemosChanged: (listener: typeof tellClosed) => { tellClosed = listener; return () => {} }, listClosedMemos: async () => closed.list()
    }
})
createRoot(document.getElementById('root')!).render(<>
    <div style={{ position: 'relative', height: 300, width: 500 }}>
        <SessionMemo sessionId="s1" workspaceId="w1" initialMemo={drawn[0].sessions[0].memo} initialMemoPages={(drawn[0].sessions[0] as { memoPages: string[] }).memoPages} visible paper={'yellow' as never} />
    </div>
    <div style={{ position: 'relative', height: 500, width: 1000 }}>
        <MemosPage active workspaces={drawn as never} folders={[]} paper={'yellow' as never} onShowSession={() => {}} onBack={() => {}} />
    </div>
</>)
`

type Kept = { pages: string[]; at: number[] }
type Probe = { has: (id: string) => Kept; phoneWrites: (id: string, pages: string[]) => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(4_000)
})
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
    await expect(card('s1')).toBeVisible()
})
test.afterAll(async () => view?.close())

const card = (id: string) => view.page.locator(`[data-memo-card="${id}"]`)
const cards = () => view.page.locator('[data-memo-card]')
const star = (id: string) => card(id).locator('[data-memo-star]')
const only = () => view.page.locator('[data-memos-important]')
const padStar = () => view.page.getByTestId('session-memo-star')
const padBox = () => view.page.locator('[data-session-memo-panel] textarea')
const has = (id: string): Promise<Kept> => view.page.evaluate((of) => (window as unknown as Probe).has(of), id)
const openPad = async (): Promise<void> => {
    await view.page.locator('[data-session-memo-toggle]').click()
    await expect(padBox()).toBeFocused()
}
const press = async (id: string): Promise<void> => {
    await card(id).hover()
    await star(id).click()
}

test('the pad marks the page shown, and the star goes with it', async () => {
    await openPad()
    await view.page.getByTestId('session-memo-next').click()
    await expect(padStar()).toHaveAttribute('aria-pressed', 'false')
    await padStar().click()
    await expect(padStar()).toHaveAttribute('aria-pressed', 'true')
    await expect(padBox(), 'the caret stays in the memo').toBeFocused()
    expect((await has('s1')).at).toEqual([1])
    await expect(only()).toContainText('1')

    await padBox().fill('quite other words')
    await expect(padStar()).toHaveAttribute('aria-pressed', 'true')
    await view.page.getByTestId('session-memo-prev').click()
    await expect(padStar(), 'the page before it has none').toHaveAttribute('aria-pressed', 'false')
    await view.page.getByTestId('session-memo-delete-page').click()
    await view.page.getByTestId('session-memo-delete-page').click()
    await expect(padStar(), 'now page 1').toHaveAttribute('aria-pressed', 'true')
    await view.page.getByTestId('session-memo-new-page').click()
    await expect(padStar(), 'nothing on a new page to mark').toBeDisabled()
    await view.page.keyboard.type('new')
    await expect(padStar()).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => has('s1')).toEqual({ pages: ['quite other words', 'ask about refunds', 'new'], at: [0] })
})

test('marked right after typing: the words are saved first', async () => {
    await openPad()
    await padBox().fill('typed and marked at once')
    await padStar().click()
    await expect.poll(() => has('s1')).toEqual({ pages: ['typed and marked at once', 'check before release', 'ask about refunds'], at: [0] })
    await view.page.waitForTimeout(700)
    expect((await has('s1')).at).toEqual([0])
    await expect(padStar()).toHaveAttribute('aria-pressed', 'true')
})

test('deleted with its page, and not on the one that takes its place', async () => {
    await openPad()
    await padStar().click()
    await expect(padStar()).toHaveAttribute('aria-pressed', 'true')
    for (let i = 0; i < 2; i++) await view.page.getByTestId('session-memo-delete-page').click()
    await expect(padStar()).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => has('s1')).toEqual({ pages: ['check before release', 'ask about refunds'], at: [] })
    await expect(only()).toContainText('0')
})

test('the phone writes while the pad is open: the star stays on its page', async () => {
    await openPad()
    await view.page.getByTestId('session-memo-next').click()
    await padStar().click()
    await expect(padStar()).toHaveAttribute('aria-pressed', 'true')
    await view.page.evaluate(() => (window as unknown as Probe).phoneWrites('s1', ['from the phone', 'cart first', 'check before release, twice']))
    await expect(view.page.getByTestId('session-memo-page')).toHaveText('2 / 3')
    await expect(padStar()).toHaveAttribute('aria-pressed', 'false')
    await view.page.getByTestId('session-memo-next').click()
    await expect(padStar()).toHaveAttribute('aria-pressed', 'true')
})

test('«Important» leaves the marked pages; cards turn among them; it goes with finding', async () => {
    await only().click()
    await expect(view.page.locator('[data-memos-no-important]')).toContainText('No page is marked important yet')
    await expect(cards()).toHaveCount(0)
    await only().click()
    await press('s2')
    for (const turns of [1, 1]) {
        for (let i = 0; i < turns; i++) await card('s1').locator('[aria-label="Next page"]').click()
        await press('s1')
    }
    await expect(only()).toContainText('3')
    await card('s1').locator('[aria-label="Next page"]').click()
    await expect(card('s1').locator('[data-memo-page]')).toHaveText('1 / 3')

    await only().click()
    await expect(only()).toHaveAttribute('aria-pressed', 'true')
    await expect(cards()).toHaveCount(2)
    await expect(card('s1').locator('[data-memo-page]'), 'a marked page is the one shown').toHaveText('2 / 3')
    await card('s1').locator('[aria-label="Next page"]').click()
    await expect(card('s1').locator('[data-memo-page]')).toHaveText('3 / 3')
    await card('s1').locator('[aria-label="Next page"]').click()
    await expect(card('s1').locator('[data-memo-page]')).toHaveText('2 / 3')

    const find = view.page.locator('[data-memos-find]')
    await find.fill('refunds')
    await expect(cards()).toHaveCount(1)
    await expect(card('s1').locator('[data-memo-page]')).toHaveText('3 / 3')
    await find.fill('cart')
    await expect(view.page.locator('[data-memos-no-match]'), 'those words are on a page without a star').toContainText('No important page has “cart”')
    await find.fill('')
    await press('s2')
    await expect(card('s2'), 'unmarked: not among them any more').toHaveCount(0)
    await only().click()
    await expect(card('s2')).toHaveCount(1)
})

test('while a card is edited every page is there, and typing keeps its star', async () => {
    await press('s2')
    await only().click()
    await card('s2').hover()
    await card('s2').locator('[data-memo-edit]').click()
    await card('s2').locator('[data-memo-box]').fill('all rewritten')
    await card('s2').locator('[data-memo-new-page]').click()
    await expect(card('s2').locator('[data-memo-page]')).toHaveText('2 / 2')
    await card('s2').locator('[data-memo-box]').fill('second')
    await card('s2').locator('[data-memo-box]').press('Escape')
    await expect.poll(() => has('s2')).toEqual({ pages: ['all rewritten', 'second'], at: [0] })
    await expect(card('s2').locator('[data-memo-text]')).toHaveText('all rewritten')
    await expect(star('s2')).toHaveAttribute('aria-pressed', 'true')
})

test('a closed session’s memo is marked the same, and counted', async () => {
    await view.page.locator('[data-memos-closed-toggle]').click()
    await card('old').locator('[aria-label="Next page"]').click()
    await press('old')
    await expect(star('old')).toHaveAttribute('aria-pressed', 'true')
    await card('old').locator('[aria-label="Next page"]').click()
    await expect(star('old')).toHaveAttribute('aria-pressed', 'false')
    await expect(only()).toContainText('1')
    await view.page.locator('[data-memos-closed-toggle]').click()
    await only().click()
    await expect(card('old').locator('[data-memo-page]'), 'shown though the closed ones are folded').toHaveText('2 / 2')
})

test('by keyboard: the focus stays on the star it pressed', async () => {
    await star('s2').focus()
    await view.page.keyboard.press('Enter')
    await expect(star('s2')).toHaveAttribute('aria-pressed', 'true')
    await expect(star('s2')).toBeFocused()
    await view.page.keyboard.press('Enter')
    await expect(star('s2')).toHaveAttribute('aria-pressed', 'false')
    await expect(star('s2')).toBeFocused()
})
