import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1366 — The same for a memo open on its card in the Memos page: with a new, empty page there, what the phone writes on
 * that page, also a second time, stays and is on the card. The empty page is saved once something is typed in it, and is
 * gone when the card is left with nothing typed.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { MemosPage } from '@r/components/Memos/MemosPage'

const saves: string[][] = []
let tell: (event: unknown) => void = () => {}
const workspaces = [{ id: 'w1', name: 'W', path: '/w', sessions: [{ id: 's1', name: 'One', memo: 'A' }, { id: 's2', name: 'Two', memo: 'Z' }] }]
Object.assign(window, {
    saves, phoneWrites: (pages: string[]) => tell({ type: 'updated', sessionId: 's1', memoWritten: true, session: { id: 's1', memo: pages[0], memoPages: pages.slice(1) } }),
    api: {
        updateSessionMemo: async (_workspace: string, _session: string, memo: string, more: string[]) => { saves.push([memo, ...more]) }, onControlApiSession: (listener: typeof tell) => { tell = listener; return () => {} },
        onSessionScreenStatus: () => () => {}, onYourTurn: () => () => {}, getYourTurn: async () => ({}), getSessionScreenStatuses: async () => ({ enabled: false, running: true, statuses: [] }),
        getWorkspaces: async () => workspaces, onClosedMemosChanged: () => () => {}, listClosedMemos: async () => []
    }
})
createRoot(document.getElementById('root')!).render(<MemosPage active workspaces={workspaces as never} folders={[]} paper={'yellow' as never} onShowSession={() => {}} onBack={() => {}} />)
`

type Probe = { saves: string[][]; phoneWrites: (pages: string[]) => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(card()).toHaveCount(1)
    await card().hover()
    await card().locator('[data-memo-edit]').click({ force: true })
    await card().locator('[data-memo-new-page]').click({ force: true })
    await expect.poll(saves).toEqual([['A', '']])
})
test.afterAll(async () => view.close())

const card = () => view.page.locator('[data-memo-card="s1"]')
const box = () => card().locator('[data-memo-box]')
const page = () => card().locator('[data-memo-page]')
const saves = (): Promise<string[][]> => view.page.evaluate(() => (window as unknown as Probe).saves)
const phoneWrites = (pages: string[]): Promise<void> => view.page.evaluate((given) => (window as unknown as Probe).phoneWrites(given), pages)

test('the phone writes that page twice: the card saves nothing, and both are on it', async () => {
    await phoneWrites(['A', 'hi'])
    await expect(page()).toHaveText('3 / 3')
    await expect(box()).toHaveValue('')
    await expect(box()).toBeFocused()
    await view.page.waitForTimeout(900)
    await phoneWrites(['A', 'hi there'])
    await expect(page()).toHaveText('3 / 3')
    await view.page.waitForTimeout(900)
    expect(await saves()).toEqual([['A', '']])
    await card().locator('[aria-label="Previous page"]').click({ force: true })
    await expect(box()).toHaveValue('hi there')
})

test('what is typed then goes after the words the phone wrote', async () => {
    await phoneWrites(['A', 'hi'])
    await phoneWrites(['A', 'hi there'])
    await expect(page()).toHaveText('3 / 3')
    await box().fill('mine')
    await expect.poll(async () => (await saves()).slice(1)).toEqual([['A', 'hi there', 'mine']])
    await expect(box()).toHaveValue('mine')
    await expect(page()).toHaveText('3 / 3')
})

test('left with nothing typed, the empty page is gone', async () => {
    await phoneWrites(['A', 'hi'])
    await expect(page()).toHaveText('3 / 3')
    await box().press('Escape')
    await expect(page()).toHaveText('2 / 2')
    await expect(card().locator('[data-memo-text]')).toHaveText('hi')
    await view.page.waitForTimeout(900)
    expect(await saves()).toEqual([['A', '']])
})
