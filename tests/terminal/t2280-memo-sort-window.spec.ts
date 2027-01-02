import fs from 'fs'
import path from 'path'
import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2280 — Sort on the Memos page: picked with the keyboard too and kept after a restart, together with Find, Important
 * and the closed ones; no card moves under the pointer or while a memo is written. `T2280_SHOTS=<folder>` saves
 * pictures (`T2280_LABEL`, and `T2280_BEFORE=1` for pictures of an older checkout only).
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@r/design/tokens.css'
import { MemosPage } from '@r/components/Memos/MemosPage'
import { SessionMemo } from '@r/components/SessionMemo'
import { HostMemos } from '../../main/HostMemos'
import { readMemoEdit } from '../../shared/memoStars'

const WORDS = ['Check the cart on a small screen.\\nThen the card box.', 'Ask about refunds', 'Photos are 4:3\\n-> crop them\\n-> or leave room\\n\\nDecide on Monday.', 'Second colour for the sale badge?', 'Too many emails.\\nOne a day is enough.', 'The help page needs a picture.', 'Compare three delivery firms:\\n- price\\n- weekend\\n- returns', 'Old links still work?', 'Names for the spring set', 'Ship on Thursdays', 'Shorter checkout', 'Write to the printer about the blue.']
const NAMES = ['Cart', 'Refunds', 'Photos', 'Badge', 'Mail', 'Help page', 'Delivery', 'Links', 'Spring 10', 'Spring 2', 'Checkout', 'Printer']
const EDITED: Record<number, number> = { 2: 300, 5: 500, 7: 100, 9: 400 }
const workspaces = [0, 1, 2].map((w) => ({ id: 'w' + w, name: ['Shop', 'Studio', 'Office'][w], path: '/' + w, sessions: NAMES.slice(w * 4, w * 4 + 4).map((name, i) => {
    const n = w * 4 + i
    return { id: 's' + n, name, memo: WORDS[n], isAlive: true, ...(EDITED[n] ? { memoEditedAt: EDITED[n] } : {}), ...(n === 2 || n === 7 ? { memoStars: { pages: [WORDS[n]], at: [0] } } : {}) }
}) }))
const closed = [{ sessionId: 'c1', name: 'Winter', folder: 'Shop', pages: ['coats first'], closedAt: Date.now() - 2 * 86_400_000 }, { sessionId: 'c2', name: 'Autumn', folder: 'Shop', pages: ['leaves on the boxes'], closedAt: Date.now() - 5 * 86_400_000, editedAt: 7 }]
let tellSession = (_event: unknown) => {}
const memos = new HostMemos({
    workspaces: () => workspaces as never, save: () => {}, sending: () => {}, send: async () => { throw new Error('no') },
    changed: (_w, session, memoWritten) => tellSession({ type: 'updated', sessionId: session.id, memoWritten, session: structuredClone(session) })
})
const drawn = structuredClone(workspaces)
Object.assign(window, {
    hostSaysWhen: (id: string, memoEditedAt: number) => tellSession({ type: 'updated', sessionId: id, session: structuredClone({ ...workspaces.flatMap((w) => w.sessions).find((s) => s.id === id)!, memoEditedAt }) }),
    phoneWrites: (id: string, pages: string[]) => memos.write(id, pages, { tell: true }),
    api: {
        updateSessionMemo: async (_w: string, id: string, memo: string, more: string[], seen: string[], from: number[]) => memos.write(id, [memo, ...more], { seen, edit: readMemoEdit(seen, [memo, ...more], from) }),
        getRecentSessions: async () => { await new Promise((resolve) => setTimeout(resolve, Number(localStorage.getItem('recent-wait') ?? 60))); return ['gone', 's6', 's1'] },
        listChatCommands: async () => [], onMemoStarred: () => () => {}, onControlApiSession: (listener: typeof tellSession) => { tellSession = listener; return () => {} },
        onSessionScreenStatus: () => () => {}, onYourTurn: () => () => {}, getYourTurn: async () => ({}), getSessionScreenStatuses: async () => ({ enabled: false, running: true, statuses: [] }),
        getWorkspaces: async () => structuredClone(workspaces), onClosedMemosChanged: () => () => {}, listClosedMemos: async () => { await new Promise((resolve) => setTimeout(resolve, Number(localStorage.getItem('closed-wait') ?? 0))); return structuredClone(closed) }
    }
})
function Page() {
    const [active, setActive] = useState(true)
    const [pad, setPad] = useState(false)
    const [width, setWidth] = useState<number | undefined>()
    Object.assign(window, { show: setActive, pad: setPad, pageWidth: setWidth })
    return <><div style={{ position: 'absolute', inset: '60px 0 0 0', width }}>
        <MemosPage active={active} workspaces={drawn as never} folders={[]} paper={'dark' as never} onShowSession={() => {}} onBack={() => {}} />
    </div>
    {pad && <div style={{ position: 'absolute', zIndex: 100, right: 0, bottom: 0, width: 420, height: 320 }}>
        <SessionMemo sessionId="s6" workspaceId="w1" initialMemo={WORDS[6]} visible paper={'yellow' as never} />
    </div>}</>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

const SHOTS = process.env.T2280_SHOTS
const LABEL = process.env.T2280_LABEL ?? 'after'
const BEFORE = process.env.T2280_BEFORE === '1'
const SIDEBAR = 's0 s1 s2 s3 s4 s5 s6 s7 s8 s9 s10 s11'
const EDITED = 's5 s9 s2 s7 s0 s1 s3 s4 s6 s8 s10 s11'

let view: ComponentPage
const sort = () => view.page.locator('[data-memos-order]')
const live = (): Promise<string> => view.page.locator('[data-memo-live] > [data-memo-card]').evaluateAll((cards) => cards.map((card) => (card as HTMLElement).dataset.memoCard).join(' '))
const closedOnes = (): Promise<string> => view.page.locator('[data-memos-closed] [data-memo-card]').evaluateAll((cards) => cards.map((card) => (card as HTMLElement).dataset.memoCard).join(' '))
const card = (id: string) => view.page.locator(`[data-memo-card="${id}"]`)
const size = (width: number, height: number): Promise<void> => view.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
const tell = (name: string, ...args: unknown[]): Promise<void> => view.page.evaluate(([name, args]) => { (window as unknown as Record<string, (...args: unknown[]) => void>)[name as string](...(args as unknown[])) }, [name, args] as const)
const reopen = async (): Promise<void> => {
    await tell('show', false)
    await tell('show', true)
    await expect(view.page.locator('[data-memo-card]')).toHaveCount(14)
}
const scrolled = (): Promise<number> => view.page.locator('[data-memos-list]').evaluate((box) => Math.round(box.scrollTop))
const leave = (): Promise<void> => view.page.mouse.move(5, 5)

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(4_000)
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
})
test.beforeEach(async () => {
    await size(1200, 800)
    await view.page.evaluate(() => { localStorage.clear(); localStorage.setItem('memos-closed-open', 'true') })
    await view.page.reload()
    await leave()
    await expect(view.page.locator('[data-memo-card]')).toHaveCount(14)
})
test.afterAll(async () => view?.close())

test('T2280 pictures', async () => {
    test.skip(!SHOTS, 'T2280_SHOTS is not set')
    for (const [width, height] of [[1200, 800], [640, 800], [400, 800]]) {
        await size(width, height)
        if (!BEFORE) await sort().selectOption('edited')
        await view.page.waitForTimeout(200)
        await view.page.screenshot({ path: path.join(SHOTS!, `memos-${width}-${LABEL}.png`) })
    }
})

test('T2280 each order, the closed ones in the same one, and the choice kept', async () => {
    test.skip(BEFORE)
    await expect(sort()).toHaveValue('sidebar')
    expect([await live(), await closedOnes()]).toEqual([SIDEBAR, 'c1 c2'])
    await sort().selectOption('edited')
    await expect.poll(live).toBe(EDITED)
    expect(await closedOnes(), 'the undated one last').toBe('c2 c1')
    await sort().selectOption('name')
    await expect.poll(live).toBe('s3 s0 s10 s6 s5 s7 s4 s2 s11 s1 s9 s8')
    expect(await closedOnes()).toBe('c2 c1')
    await sort().selectOption('viewed')
    await expect.poll(live).toBe('s6 s1 s0 s2 s3 s4 s5 s7 s8 s9 s10 s11')
    expect(await closedOnes()).toBe('c1 c2')
    await view.page.reload()
    await expect(sort()).toHaveValue('viewed')
    await expect.poll(live).toBe('s6 s1 s0 s2 s3 s4 s5 s7 s8 s9 s10 s11')
    await view.page.evaluate(() => localStorage.setItem('memos-order', 'by mood'))
    await view.page.reload()
    await expect(sort()).toHaveValue('sidebar')
})

test('T2280 reached and picked with the keyboard, named for a screen reader', async () => {
    test.skip(BEFORE)
    await expect(view.page.getByRole('combobox', { name: 'Sort' })).toHaveCount(1)
    await view.page.locator('[data-memos-important]').focus()
    await view.page.keyboard.press('Tab')
    await expect(sort()).toBeFocused()
    await view.page.keyboard.type('Recently e')
    await expect(sort()).toHaveValue('edited')
    await expect.poll(live).toBe(EDITED)
})

test('T2280 with Find and Important: what they leave is in the order picked', async () => {
    test.skip(BEFORE)
    await sort().selectOption('edited')
    await view.page.locator('[data-memos-important]').click()
    await expect.poll(live).toBe('s2 s7')
    await view.page.locator('[data-memos-important]').click()
    await view.page.locator('[data-memos-find]').fill('the')
    await expect.poll(live).toBe('s5 s2 s0 s3 s8 s11')
    await sort().selectOption('name')
    await expect.poll(live).toBe('s3 s0 s5 s2 s11 s8')
    expect(await closedOnes()).toBe('c2')
})

test('T2280 a memo that is written stays where it is until the person left the cards', async () => {
    test.skip(BEFORE)
    await sort().selectOption('edited')
    await expect.poll(live).toBe(EDITED)
    await card('s6').hover()
    await card('s6').locator('[data-memo-edit]').click()
    const box = card('s6').locator('[data-memo-box]')
    await box.pressSequentially(' and more')
    const at = await box.boundingBox()
    await leave()
    await view.page.waitForTimeout(1_000)
    expect(await live(), 'saved, the pointer gone, still in the box').toBe(EDITED)
    expect(await box.boundingBox()).toEqual(at)
    await card('s1').hover()
    await box.press('Escape')
    await view.page.waitForTimeout(600)
    expect(await live(), 'the pointer is on a card').toBe(EDITED)
    await view.page.locator('[data-memos-find]').click()
    await expect.poll(live, 'left').toBe('s6 s5 s9 s2 s7 s0 s1 s3 s4 s8 s10 s11')
})

test('T2280 written on the phone: not from under the pointer, and at once when an order is picked', async () => {
    test.skip(BEFORE)
    await sort().selectOption('edited')
    await card('s9').hover()
    const write = (id: string) => view.page.evaluate((of) => (window as unknown as { phoneWrites: (id: string, pages: string[]) => void }).phoneWrites(of, ['from the phone']), id)
    await write('s11')
    await expect(card('s11')).toContainText('from the phone')
    await view.page.waitForTimeout(600)
    expect(await live()).toBe(EDITED)
    await leave()
    await expect.poll(live).toBe('s11 s5 s9 s2 s7 s0 s1 s3 s4 s6 s8 s10')
    await card('s9').hover()
    await write('s0')
    await sort().selectOption('sidebar')
    await expect.poll(live).toBe(SIDEBAR)
    await sort().selectOption('edited')
    await expect.poll(live).toBe('s0 s11 s5 s9 s2 s7 s1 s3 s4 s6 s8 s10')
})

test('T2280 an order picked while a memo is written: its words are saved, and the page starts at the top', async () => {
    test.skip(BEFORE)
    await size(640, 400)
    await card('s8').scrollIntoViewIfNeeded()
    await card('s8').hover()
    await card('s8').locator('[data-memo-edit]').click()
    await card('s8').locator('[data-memo-box]').pressSequentially('!')
    await sort().selectOption('edited')
    await expect(view.page.locator('[data-memo-box]')).toHaveCount(0)
    expect(await view.page.locator('[data-memos-list]').evaluate((box) => box.scrollTop)).toBe(0)
    await leave()
    await expect.poll(live).toBe('s8 s5 s9 s2 s7 s0 s1 s3 s4 s6 s10 s11')
    await view.page.evaluate(() => (window as unknown as { show: (on: boolean) => void }).show(false))
    await view.page.evaluate(() => (window as unknown as { show: (on: boolean) => void }).show(true))
    await expect.poll(live, 'the tab opened again').toBe('s8 s5 s9 s2 s7 s0 s1 s3 s4 s6 s10 s11')
})

for (const way of ['a new page with nothing on it', 'typed and taken back', 'a new page in the session\'s own memo']) {
    test(`T2280 ${way} is no edit: the card keeps its place, as after the tab is opened again`, async () => {
        test.skip(BEFORE)
        await sort().selectOption('edited')
        if (way.includes('own memo')) {
            await tell('pad', true)
            await view.page.locator('[data-session-memo-toggle]').click()
            await view.page.getByTestId('session-memo-new-page').click()
        } else {
            await card('s6').hover()
            await card('s6').locator('[data-memo-edit]').click()
            if (way.includes('page')) await card('s6').locator('[data-memo-new-page]').click()
            else {
                await card('s6').locator('[data-memo-box]').press('a')
                await card('s6').locator('[data-memo-box]').press('Backspace')
            }
        }
        await view.page.waitForTimeout(800)
        await view.page.locator('[data-memos-find]').click()
        await view.page.waitForTimeout(500)
        expect(await live()).toBe(EDITED)
        await reopen()
        await expect.poll(live).toBe(EDITED)
    })
}

test('T2280 only the time is corrected by the other Mac: the open tab takes it, also after an edit here', async () => {
    test.skip(BEFORE)
    await sort().selectOption('edited')
    await tell('hostSaysWhen', 's3', 450)
    await expect.poll(live).toBe('s5 s3 s9 s2 s7 s0 s1 s4 s6 s8 s10 s11')
    await tell('phoneWrites', 's3', ['from the phone'])
    await expect.poll(live).toBe('s3 s5 s9 s2 s7 s0 s1 s4 s6 s8 s10 s11')
    await tell('hostSaysWhen', 's3', 350)
    await expect.poll(live).toBe('s5 s9 s3 s2 s7 s0 s1 s4 s6 s8 s10 s11')
})

test('T2280 the sessions viewed are told late: no card moves under the pointer, nor while one is written', async () => {
    test.skip(BEFORE)
    const VIEWED = 's6 s1 s0 s2 s3 s4 s5 s7 s8 s9 s10 s11'
    await view.page.evaluate(() => localStorage.setItem('recent-wait', '500'))
    await sort().selectOption('edited')
    await expect.poll(live).toBe(EDITED)
    await sort().selectOption('viewed')
    await card('s9').hover()
    await view.page.waitForTimeout(900)
    expect(await live(), 'the pointer is on a card').toBe(EDITED)
    await leave()
    await expect.poll(live).toBe(VIEWED)

    await sort().selectOption('name')
    await sort().selectOption('viewed')
    const before = await live()
    await card('s9').hover()
    await card('s9').locator('[data-memo-edit]').click()
    await leave()
    await view.page.waitForTimeout(900)
    expect(await live(), 'one is written').toBe(before)
})

test('T2280 a pointer that only lies where the tab opens does not keep the cards from their order', async () => {
    test.skip(BEFORE)
    await view.page.evaluate(() => localStorage.setItem('recent-wait', '300'))
    await sort().selectOption('viewed')
    await expect.poll(live).toBe('s6 s1 s0 s2 s3 s4 s5 s7 s8 s9 s10 s11')
    await tell('show', false)
    await view.page.mouse.move(300, 200)
    await tell('show', true)
    await expect.poll(live).toBe('s6 s1 s0 s2 s3 s4 s5 s7 s8 s9 s10 s11')
})

test('T2280 picked while the place the page was left at is not back yet: it stays at the top', async () => {
    test.skip(BEFORE)
    await size(640, 400)
    await view.page.locator('[data-memos-list]').evaluate((box) => { box.scrollTop = 150 })
    await view.page.waitForTimeout(100)
    await view.page.evaluate(() => localStorage.setItem('closed-wait', '500'))
    await tell('show', false)
    await tell('show', true)
    await sort().selectOption('edited')
    await expect(view.page.locator('[data-memo-card]')).toHaveCount(14)
    await view.page.waitForTimeout(200)
    expect(await scrolled()).toBe(0)
})

test('T2280 read with the wheel alone, the pointer lying still: no card moves until it left', async () => {
    test.skip(BEFORE)
    await size(400, 500)
    await sort().selectOption('edited')
    await expect.poll(live).toBe(EDITED)
    await view.page.mouse.move(200, 300)
    await reopen()
    await expect.poll(live).toBe(EDITED)
    await view.page.mouse.wheel(0, 120)
    await expect.poll(scrolled).toBe(120)
    await tell('phoneWrites', 's11', ['from the phone'])
    await view.page.waitForTimeout(700)
    expect(await live()).toBe(EDITED)
    await leave()
    await expect.poll(live).toBe('s11 s5 s9 s2 s7 s0 s1 s3 s4 s6 s8 s10')
})

test('T2280 scrolled before the sessions viewed are told: the page does not go back to where it was left', async () => {
    test.skip(BEFORE)
    await size(400, 500)
    await sort().selectOption('viewed')
    await expect.poll(live).toMatch(/^s6 s1 /)
    await view.page.mouse.move(200, 300)
    await view.page.locator('[data-memos-list]').evaluate((box) => { box.scrollTop = 100 })
    await view.page.waitForTimeout(100)
    await view.page.evaluate(() => localStorage.setItem('recent-wait', '700'))
    await reopen()
    expect(await scrolled(), 'first back where it was left').toBe(100)
    await view.page.mouse.wheel(0, 150)
    await expect.poll(scrolled).toBe(250)
    await view.page.waitForTimeout(900)
    expect(await scrolled()).toBe(250)
    await leave()
    await expect.poll(live).toMatch(/^s6 s1 /)
    expect(await scrolled(), 'the browser may follow the card that was in view, not go back').toBeGreaterThan(200)
})

test('T2280 in and out of the cards with the keyboard, the pointer lying still: the order is caught up', async () => {
    test.skip(BEFORE)
    await sort().selectOption('edited')
    await view.page.mouse.move(300, 200)
    await reopen()
    await expect.poll(live).toBe(EDITED)
    await sort().focus()
    await view.page.keyboard.press('Tab')
    await expect(card('s5').locator(':focus')).toHaveCount(1)
    await tell('phoneWrites', 's11', ['from the phone'])
    await view.page.waitForTimeout(600)
    expect(await live(), 'the keyboard is on a card').toBe(EDITED)
    await view.page.keyboard.press('Shift+Tab')
    await expect(sort()).toBeFocused()
    await expect.poll(live).toBe('s11 s5 s9 s2 s7 s0 s1 s3 s4 s6 s8 s10')
})

test('T2280 the pointer only went over the cards while the closed memos were read: the page is back where it was left', async () => {
    test.skip(BEFORE)
    await size(400, 500)
    const end = await view.page.locator('[data-memos-list]').evaluate((box) => { box.scrollTop = 9999; return Math.round(box.scrollTop) })
    await view.page.waitForTimeout(100)
    await view.page.evaluate(() => localStorage.setItem('closed-wait', '600'))
    await tell('show', false)
    await tell('show', true)
    await expect(view.page.locator('[data-memo-card]')).toHaveCount(12)
    expect(await scrolled(), 'too short for it yet').toBeLessThan(end)
    await view.page.mouse.move(200, 300)
    await view.page.mouse.move(220, 320)
    await expect(view.page.locator('[data-memo-card]')).toHaveCount(14)
    await expect.poll(scrolled).toBe(end)
})

test('T2280 tabbed from Sort to the first card before the sessions viewed are told: the page stays with it', async () => {
    test.skip(BEFORE)
    await size(400, 500)
    await sort().selectOption('viewed')
    await expect.poll(live).toMatch(/^s6 s1 /)
    await view.page.locator('[data-memos-list]').evaluate((box) => { box.scrollTop = 200 })
    await view.page.waitForTimeout(100)
    await view.page.evaluate(() => localStorage.setItem('recent-wait', '700'))
    await reopen()
    expect(await scrolled()).toBe(200)
    await sort().focus()
    await view.page.keyboard.press('Tab')
    await expect.poll(scrolled).toBeLessThan(150)
    const at = await scrolled()
    await view.page.waitForTimeout(900)
    expect(await scrolled()).toBe(at)
})

// App's copy of a memo does not follow the pad's saves: the cards are first drawn with the old words, then grow, and the
// browser moves the list by itself meanwhile.
for (const [wait, place] of [[0, 150], [0, 300], [300, 150], [300, 300]]) {
    test(`T2280 back at ${place} though the cards above grow as the memos are read, the closed ones ${wait}ms later`, async () => {
        await size(400, 500)
        await tell('show', false)
        await view.page.evaluate(async () => {
            const { api } = window as unknown as { api: { updateSessionMemo: (...args: unknown[]) => Promise<unknown>; getWorkspaces: () => Promise<Array<{ sessions: Array<{ id: string; memo: string }> }>> } }
            const sessions = (await api.getWorkspaces()).flatMap((w) => w.sessions)
            for (const id of ['s0', 's1']) {
                const old = sessions.find((s) => s.id === id)!.memo
                await api.updateSessionMemo('w0', id, old + '\nmore\nmore\nmore\nmore', [], [old], [0])
            }
        })
        await tell('show', true)
        await expect(card('s0')).toContainText('more')
        await view.page.locator('[data-memos-list]').evaluate((box, to) => { box.scrollTop = to }, place)
        await view.page.waitForTimeout(150)
        const left = await scrolled()
        await view.page.evaluate((ms) => localStorage.setItem('closed-wait', String(ms)), wait)
        await reopen()
        await expect(card('s0')).toContainText('more')
        expect(await scrolled()).toBe(left)
    })
}

for (const place of [100, 200, 300]) {
    test(`T2280 opened again under Recently viewed at ${place}: the page does not jump as the order arrives`, async () => {
        test.skip(BEFORE)
        await size(400, 500)
        await sort().selectOption('viewed')
        await expect.poll(live).toMatch(/^s6 s1 /)
        await view.page.locator('[data-memos-list]').evaluate((box, to) => { box.scrollTop = to }, place)
        await view.page.waitForTimeout(150)
        const left = await scrolled()
        await view.page.evaluate(() => localStorage.setItem('recent-wait', '300'))
        await reopen()
        expect(await live(), 'not told yet').toBe(SIDEBAR)
        expect(await scrolled()).toBe(left)
        await expect.poll(live).toMatch(/^s6 s1 /)
        await view.page.waitForTimeout(200)
        expect(await scrolled()).toBe(left)
    })
}

test('T2280 a page 120 wide (the sidebar open in a 400 window): Sort stays on it', async () => {
    test.skip(BEFORE)
    await size(400, 800)
    await tell('pageWidth', 120)
    await expect.poll(() => view.page.locator('[data-memos-page]').evaluate((el) => el.clientWidth)).toBe(120)
    const [select, label] = await sort().evaluate((el) => [el, el.closest('label')!].map((one) => one.getBoundingClientRect().right))
    expect(Math.max(select, label)).toBeLessThanOrEqual(120)
    expect(await sort().evaluate((el) => el.clientWidth)).toBeGreaterThan(40)
    if (SHOTS) await view.page.screenshot({ path: path.join(SHOTS, `memos-page-120-${LABEL}.png`), clip: { x: 0, y: 0, width: 200, height: 500 } })
})

for (const width of [1200, 640, 520, 400]) {
    test(`T2280 the bar above the cards at ${width}`, async () => {
        test.skip(BEFORE)
        await size(width, 800)
        await expect.poll(() => view.page.evaluate(() => innerWidth)).toBe(width)
        const boxes = await view.page.evaluate(() => {
            const bar = document.querySelector('[data-memos-total]')!.parentElement!
            const of = (el: Element) => { const { left, right, top, bottom } = el.getBoundingClientRect(); return { left, right, top, bottom } }
            return { bar: of(bar), parts: Array.from(bar.children, of), cut: Array.from(bar.querySelectorAll('button, select, span')).filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline').length }
        })
        expect(boxes.cut).toBe(0)
        expect(boxes.parts).toHaveLength(4)
        for (const [i, part] of boxes.parts.entries()) {
            expect(part.left).toBeGreaterThanOrEqual(boxes.bar.left)
            expect(part.right).toBeLessThanOrEqual(boxes.bar.right)
            for (const other of boxes.parts.slice(i + 1)) expect(part.right <= other.left || part.bottom <= other.top, 'no two lie over one another').toBe(true)
        }
        if (width >= 640) expect(new Set(boxes.parts.map(({ top, bottom }) => Math.round((top + bottom) / 2))).size, 'one line').toBe(1)
    })
}
