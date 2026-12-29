import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1370 — The Memos page comes back where it was left, also among the closed ones, which are read a moment later. A memo
 * whose session is closed while it is edited stays under the person's hands until they leave it, and what they type goes
 * into it; left, it is a closed one like the others: words, not a box.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemosPage } from '@r/components/Memos/MemosPage'

localStorage.setItem('memos-closed-open', 'true')
const saves: string[][] = []
const session = (n: number) => ({ id: 's' + n, name: 'Session ' + n, memo: 'memo ' + n, isAlive: true, ...(n === 2 ? { memoPages: ['page two'] } : {}) })
let sessions = [1, 2, 3, 4, 5, 6].map(session)
let closed = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20].map((n) => ({ sessionId: 's' + n, name: 'Closed ' + n, folder: 'W', pages: ['old ' + n], closedAt: n }))
let tell: (memos: unknown) => void = () => {}
const workspaces = () => [{ id: 'w1', name: 'W', path: '/w', sessions }]
// what main has: App's sessions do not follow the memo's saves, here as in the app
const memos: Record<string, string[]> = Object.fromEntries(sessions.map((s) => [s.id, [s.memo, ...((s as { memoPages?: string[] }).memoPages ?? [])]]))
const closedOnce: Record<string, { sessionId: string; name: string; folder: string; closedAt: number }> = {}
const keepClosed = (id: string) => {
    const pages = memos[id]!.filter((page) => page.trim())
    closed = [...(pages.length ? [{ ...closedOnce[id]!, pages }] : []), ...closed.filter((memo) => memo.sessionId !== id)]
    tell(closed)
}
Object.assign(window, { saves, api: {
    onSessionScreenStatus: () => () => {}, onYourTurn: () => () => {}, getYourTurn: async () => ({}), getSessionScreenStatuses: async () => ({ enabled: false, running: true, statuses: [] }),
    getWorkspaces: async () => workspaces(), onClosedMemosChanged: (listener: typeof tell) => { tell = listener; return () => {} },
    listClosedMemos: async () => { await new Promise((resolve) => setTimeout(resolve, 80)); return closed },
    updateSessionMemo: async (_w: string, id: string, memo: string, more: string[]) => { 
        saves.push([id, memo, ...more])
        memos[id] = [memo, ...more]
        if (!sessions.some((s) => s.id === id)) keepClosed(id)
    }, removeClosedMemo: async (id: string) => { closed = closed.filter((memo) => memo.sessionId !== id); tell(closed) }
} })
function Page() {
    const [active, setActive] = useState(true)
    const [, redraw] = useState(0)
    Object.assign(window, { show: setActive, closedMemos: () => closed, end: (id = 's1') => new Promise<void>((done) => {
        // the closed memos first, then the session leaves App's list
        closedOnce[id] = { sessionId: id, name: sessions.find((s) => s.id === id)!.name, folder: 'W', closedAt: 99 }
        keepClosed(id)
        setTimeout(() => {
            sessions = sessions.filter((s) => s.id !== id)
            redraw((n) => n + 1)
            done()
        }, 20)
    }), back: (memo?: string, id = 's1') => {
        const [first, ...more] = memo === undefined ? closed.find((one) => one.sessionId === id)!.pages : [memo]
        closed = closed.filter((one) => one.sessionId !== id)
        tell(closed)
        sessions = [{ ...session(Number(id.slice(1))), memo: first, memoPages: more }, ...sessions]
        redraw((n) => n + 1)
    }, order: (ids: string[]) => {
        sessions = ids.map((id) => sessions.find((s) => s.id === id)!)
        redraw((n) => n + 1)
    }, alone: (id: string) => {
        sessions = sessions.filter((s) => s.id === id)
        closed = []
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

test('a memo whose session is closed while it is edited is a closed one once it is left, with what was typed saved', async () => {
    await view.page.locator('[data-memo-card="s1"]').hover()
    await view.page.locator('[data-memo-card="s1"] [data-memo-edit]').click({ force: true })
    const box = view.page.locator('[data-memo-card="s1"] [data-memo-box]')
    await box.fill('memo 1 and more')
    await view.page.evaluate(() => (window as unknown as { end: () => void }).end())
    await expect(view.page.locator('[data-memo-card="s1"][data-closed]')).toHaveCount(1)
    await box.press('Escape')
    await expect(view.page.locator('[data-memos-closed] [data-memo-card="s1"]')).toHaveCount(1)
    await expect(view.page.locator('[data-memo-box]')).toHaveCount(0)
    expect(await view.page.evaluate(() => (window as unknown as { saves: string[][] }).saves)).toEqual([['s1', 'memo 1 and more']])
})

for (const list of ['open', 'folded']) {
    test(`that session seen again does not open its memo under the person's hands (closed ones ${list})`, async () => {
        if (list === 'folded') await view.page.locator('[data-memos-closed-toggle]').click()
        await view.page.locator('[data-memo-card="s1"]').hover()
        await view.page.locator('[data-memo-card="s1"] [data-memo-edit]').click({ force: true })
        await expect(view.page.locator('[data-memo-box]')).toHaveCount(1)
        await view.page.evaluate(() => (window as unknown as { end: () => void }).end())
        await expect(view.page.locator('[data-memo-card="s1"][data-closed]')).toHaveCount(1)
        await view.page.locator('[data-memo-box]').press('Escape')
        await expect(view.page.locator('[data-memo-live] [data-memo-card="s1"]')).toHaveCount(0)
        const find = view.page.locator('[data-memos-find]')
        await find.focus()
        await view.page.evaluate(() => (window as unknown as { back: () => void }).back())
        await expect(view.page.locator('[data-memo-live] [data-memo-card="s1"]')).toHaveCount(1)
        await view.page.waitForTimeout(100)
        await expect(view.page.locator('[data-memo-box]')).toHaveCount(0)
        await expect(find).toBeFocused()
    })
}

test('a memo removed after its session closed a second time does not come back with the session', async () => {
    const cards = view.page.locator('[data-memo-card="s1"]')
    const act = (what: 'end' | 'back', memo?: string): Promise<void> => view.page.evaluate(([name, given]) => (window as unknown as Record<string, (memo?: string) => void>)[name!](given), [what, memo] as const)
    await act('end')
    await expect(view.page.locator('[data-memos-closed] [data-memo-card="s1"]')).toHaveCount(1)
    await act('back')
    await cards.hover()
    await cards.locator('[data-memo-edit]').click({ force: true })
    await cards.locator('[data-memo-box]').fill('written in between')
    await cards.locator('[data-memo-box]').press('Escape')
    await expect.poll(() => view.page.evaluate(() => (window as unknown as { saves: string[][] }).saves.length)).toBe(1)
    await act('end')
    await expect(view.page.locator('[data-memos-closed] [data-memo-card="s1"]')).toHaveCount(1)
    await act('back', '')
    await expect(view.page.locator('[data-memo-card]')).toHaveCount(15)
    await expect(cards).toHaveCount(0)
})

interface Page {
    show(on: boolean): void
    end(id?: string): Promise<void>
    back(memo?: string, id?: string): void
    order(ids: string[]): void
    alone(id: string): void
    closedMemos(): { sessionId: string; pages: string[] }[]
    saves: string[][]
    kept?: Element | null
}
const card = (id: string) => view.page.locator(`[data-memo-card="${id}"]`)
const box = () => view.page.locator('[data-memo-box]')
const edit = async (id: string): Promise<void> => {
    await card(id).hover()
    await card(id).locator('[data-memo-edit]').click({ force: true })
    await expect(box()).toHaveCount(1)
}
/** Its session closed by something else, and the page has heard both that and the closed memo. */
const closeElsewhere = async (id: string): Promise<void> => {
    await view.page.evaluate((given) => (window as unknown as Page).end(given), id)
    await expect(view.page.locator(`[data-memo-card="${id}"][data-closed]`)).toHaveCount(1)
}
const closedPages = (id: string): Promise<string[] | undefined> => view.page.evaluate((given) => (window as unknown as Page).closedMemos().find((memo) => memo.sessionId === given)?.pages, id)
const savedFor = (): Promise<string[]> => view.page.evaluate(() => [...new Set((window as unknown as Page).saves.map(([id]) => id!))])

for (const shown of ['open', 'folded', 'found', 'the only memo'] as const) {
    test(`what is typed after its session closed goes into the closed memo, from the same box (closed ones: ${shown})`, async () => {
        if (shown === 'folded') await view.page.locator('[data-memos-closed-toggle]').click()
        if (shown === 'found') await view.page.locator('[data-memos-find]').fill('memo 1')
        if (shown === 'the only memo') await view.page.evaluate(() => (window as unknown as Page).alone('s1'))
        await edit('s1')
        await box().fill('memo 1 before')
        await view.page.evaluate(() => {
            const area = document.querySelector<HTMLTextAreaElement>('[data-memo-box]')!
            area.setSelectionRange(3, 3)
            ;(window as unknown as Page).kept = area
        })
        await closeElsewhere('s1')
        expect(await view.page.evaluate(() => {
            const area = document.querySelector<HTMLTextAreaElement>('[data-memo-box]')
            return [area === (window as unknown as Page).kept, document.activeElement === area, area?.value, area?.selectionStart]
        })).toEqual([true, true, 'memo 1 before', 3])
        await box().fill('memo 1 before and after')
        await expect.poll(async () => JSON.stringify(await closedPages('s1'))).toBe('["memo 1 before and after"]')
        await expect(box()).toHaveValue('memo 1 before and after')
        await box().fill('memo 1 before and after, and last')
        await box().press('Escape')
        await expect(box()).toHaveCount(0)
        await expect(view.page.locator('[data-memos-page]')).toBeFocused()
        await expect.poll(async () => JSON.stringify(await closedPages('s1'))).toBe('["memo 1 before and after, and last"]')
        if (shown !== 'folded') await expect(view.page.locator('[data-memos-closed] [data-memo-card="s1"] [data-memo-text]')).toHaveText('memo 1 before and after, and last')
        expect(await savedFor()).toEqual(['s1'])
    })
}

test('words saved just before the close are the ones on the card right after it', async () => {
    await edit('s1')
    await box().fill('memo 1 saved')
    await expect.poll(async () => (await savedFor()).length).toBe(1)
    await view.page.evaluate(() => {
        const seen: string[] = []
        const look = (): void => {
            seen.push(document.querySelector<HTMLTextAreaElement>('[data-memo-box]')?.value ?? 'no box')
            if (seen.length < 12) setTimeout(look, 5)
            else document.title = JSON.stringify([...new Set(seen)])
        }
        look()
        void (window as unknown as Page).end()
    })
    await expect.poll(() => view.page.title()).toBe('["memo 1 saved"]')
})

test('the page being edited stays the one, whatever moves around it', async () => {
    await edit('s2')
    await card('s2').locator('[data-memo-tools] [aria-label="Next page"]').click({ force: true })
    await expect(box()).toHaveValue('page two')
    await closeElsewhere('s2')
    await box().fill('page two goes on')
    await view.page.evaluate(() => (window as unknown as Page).order(['s5', 's4', 's1', 's3', 's6']))
    await expect(box()).toHaveValue('page two goes on')
    await closeElsewhere('s4')
    await box().fill('page two goes on and on')
    await expect.poll(async () => JSON.stringify(await closedPages('s2'))).toBe('["memo 2","page two goes on and on"]')
    await expect(box()).toHaveValue('page two goes on and on')
    expect(await savedFor()).toEqual(['s2'])
    expect(await closedPages('s4')).toEqual(['memo 4'])
})

test('its session is back while the person still types: the same box, and the words go to the session', async () => {
    await edit('s1')
    await closeElsewhere('s1')
    await box().fill('typed while closed')
    await expect.poll(async () => JSON.stringify(await closedPages('s1'))).toBe('["typed while closed"]')
    await view.page.evaluate(() => (window as unknown as Page).back())
    await expect(view.page.locator('[data-memo-card="s1"][data-closed]')).toHaveCount(0)
    await expect(box()).toHaveValue('typed while closed')
    await box().fill('typed while closed, and after')
    await box().press('Escape')
    await expect(card('s1').locator('[data-memo-text]')).toHaveText('typed while closed, and after')
    expect(await closedPages('s1')).toBeUndefined()
})

test('a closed memo that was typed on can be removed, and stays removed', async () => {
    await edit('s1')
    await closeElsewhere('s1')
    await box().fill('typed while closed')
    await box().press('Escape')
    await card('s1').hover()
    await card('s1').locator('[data-memo-delete]').click({ force: true })
    await card('s1').locator('[data-memo-delete]').click({ force: true })
    await expect(card('s1')).toHaveCount(0)
    await view.page.waitForTimeout(700)
    await expect(card('s1')).toHaveCount(0)
})

test('nor does it come back with its session, seen again without a memo', async () => {
    await edit('s1')
    await closeElsewhere('s1')
    await box().fill('typed while closed')
    await box().press('Escape')
    await card('s1').hover()
    await card('s1').locator('[data-memo-delete]').click({ force: true })
    await card('s1').locator('[data-memo-delete]').click({ force: true })
    await expect(view.page.locator('[data-memo-card]')).toHaveCount(15)
    await view.page.evaluate(() => (window as unknown as Page).back(''))
    await view.page.waitForTimeout(100)
    await expect(card('s1')).toHaveCount(0)
})

test('one press elsewhere does what it is for, and leaves the words in their own memo', async () => {
    await edit('s1')
    await closeElsewhere('s1')
    await box().fill('left by a press')
    await card('s3').hover()
    await card('s3').locator('[data-memo-edit]').click({ force: true })
    await expect(card('s3').locator('[data-memo-box]')).toBeFocused()
    await expect(box()).toHaveCount(1)
    await expect.poll(async () => JSON.stringify(await closedPages('s1'))).toBe('["left by a press"]')
    await closeElsewhere('s3')
    await box().fill('left for another tab')
    await view.page.evaluate(() => (window as unknown as Page).show(false))
    await expect(list()).toHaveCount(0)
    await expect.poll(async () => JSON.stringify(await closedPages('s3'))).toBe('["left for another tab"]')
    expect(await savedFor()).toEqual(['s1', 's3'])
})
