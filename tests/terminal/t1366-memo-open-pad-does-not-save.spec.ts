import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1366 — A memo pad open on a new, empty page saves nothing by itself when the phone writes that page: an empty page is
 * kept on screen, not put into the memo, or the phone's next save is refused as «Changed on the Mac». What is then typed
 * goes after the phone's words.
 */

const ENTRY = `
import { createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { SessionMemo } from '@r/components/SessionMemo'

const saves: string[][] = []
let tell: (event: unknown) => void = () => {}
Object.assign(window, {
    saves, phoneWrites: (pages: string[]) => tell({ type: 'updated', sessionId: 's1', memoWritten: true, session: { id: 's1', memo: pages[0], memoPages: pages.slice(1) } }),
    api: { updateSessionMemo: async (_workspace: string, _session: string, memo: string, more: string[]) => { saves.push([memo, ...more]) }, getChatCommands: async () => [], onControlApiSession: (listener: typeof tell) => { tell = listener; return () => {} } }
})
const memo = createRef<{ toggle: () => void }>()
Object.assign(window, { memo: () => memo.current!.toggle() })
createRoot(document.getElementById('root')!).render(
    <div data-session-id="s1" style={{ position: 'relative', height: 600 }}><SessionMemo ref={memo as never} sessionId="s1" workspaceId="w1" initialMemo="A" visible paper={'yellow' as never} /></div>
)
`

type Probe = { saves: string[][]; phoneWrites: (pages: string[]) => void; memo: () => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.locator('[data-session-id]')).toHaveCount(1)
    await view.page.evaluate(() => (window as unknown as Probe).memo())
    await view.page.getByTestId('session-memo-new-page').click()
    await expect.poll(saves).toEqual([['A', '']])
})
test.afterAll(async () => view.close())

const saves = (): Promise<string[][]> => view.page.evaluate(() => (window as unknown as Probe).saves)
const phoneWrites = (pages: string[]): Promise<void> => view.page.evaluate((given) => (window as unknown as Probe).phoneWrites(given), pages)

test('the phone writes the page the pad is open on, and the pad saves nothing', async () => {
    await phoneWrites(['A', 'hi'])
    await expect(view.page.getByTestId('session-memo-page')).toHaveText('3 / 3')
    await view.page.waitForTimeout(900)
    await phoneWrites(['A', 'hi there'])
    await view.page.waitForTimeout(900)
    expect(await saves()).toEqual([['A', '']])
})

test('what is typed then goes after the words the phone wrote', async () => {
    await phoneWrites(['A', 'hi'])
    await expect(view.page.getByTestId('session-memo-page')).toHaveText('3 / 3')
    await view.page.locator('textarea').fill('mine')
    await expect.poll(async () => (await saves()).at(-1)).toEqual(['A', 'hi', 'mine'])
})
