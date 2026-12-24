import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1370 — The Memos page comes back where it was left, also among the closed ones, which are read a moment later. A memo
 * whose session is closed while it is edited is a closed one like the others: words, not a box.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemosPage } from '@r/components/Memos/MemosPage'

localStorage.setItem('memos-closed-open', 'true')
const saves: string[][] = []
const session = (n: number) => ({ id: 's' + n, name: 'Session ' + n, memo: 'memo ' + n, isAlive: true })
let sessions = [1, 2, 3, 4, 5, 6].map(session)
let closed = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20].map((n) => ({ sessionId: 's' + n, name: 'Closed ' + n, folder: 'W', pages: ['old ' + n], closedAt: n }))
let tell: (memos: unknown) => void = () => {}
const workspaces = () => [{ id: 'w1', name: 'W', path: '/w', sessions }]
Object.assign(window, { saves, api: {
    onSessionScreenStatus: () => () => {}, getSessionScreenStatuses: async () => ({ enabled: false, running: true, statuses: [] }),
    getWorkspaces: async () => workspaces(), onClosedMemosChanged: (listener: typeof tell) => { tell = listener; return () => {} },
    listClosedMemos: async () => { await new Promise((resolve) => setTimeout(resolve, 80)); return closed },
    updateSessionMemo: async (_w: string, id: string, memo: string, more: string[]) => { saves.push([id, memo, ...more]) }
} })
function Page() {
    const [active, setActive] = useState(true)
    const [, redraw] = useState(0)
    Object.assign(window, { show: setActive, end: () => {
        const [first, ...rest] = sessions
        sessions = rest
        closed = [{ sessionId: first.id, name: first.name, folder: 'W', pages: [first.memo], closedAt: 99 }, ...closed]
        redraw((n) => n + 1)
        tell(closed)
    } })
    return <MemosPage active={active} workspaces={workspaces() as never} folders={[]} paper={'yellow' as never} onShowSession={() => {}} onBack={() => {}} />
}
const style = document.createElement('style')
style.textContent = '[data-memos-list] { height: 300px; overflow-y: auto } [data-memo-card] { height: 100px; overflow: hidden }'
document.head.append(style)
createRoot(document.getElementById('root')!).render(<Page />)
`

let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.locator('[data-memo-card]')).toHaveCount(16)
})
test.afterAll(async () => view.close())

const list = () => view.page.locator('[data-memos-list]')
const at = (): Promise<number> => list().evaluate((box) => box.scrollTop)

for (const place of [100, 1000]) {
    test(`the page comes back at ${place}`, async () => {
        await list().evaluate((box, top) => { box.scrollTop = top }, place)
        await expect.poll(at).toBe(place)
        await view.page.waitForTimeout(100)
        await view.page.evaluate(() => (window as unknown as { show: (on: boolean) => void }).show(false))
        await expect(list()).toHaveCount(0)
        await view.page.evaluate(() => (window as unknown as { show: (on: boolean) => void }).show(true))
        await expect(view.page.locator('[data-memo-card]')).toHaveCount(16)
        await expect.poll(at).toBe(place)
    })
}
