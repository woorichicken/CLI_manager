import { expect, test, type Locator } from '@playwright/test'
import { CHECKLISTS_VIEW, checklistRow } from './fixtures/checklists-view'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2248 — «Mark as read» on a question of a bot: the yellow count is for what nobody looked at, and with all of them
 * read it stays in grey. The press moves nothing, takes neither the keyboard nor the words being written, and counts
 * once. On another Mac it is that Mac that says so; no button where its app does not know of it. The header's dot and the
 * Checklists tab count alike, over this Mac's checklists and the copies of another one's.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@r/design/tokens.css'
import { SidebarBots } from '@r/components/Sidebar/SidebarBots'
${CHECKLISTS_VIEW}
localStorage.clear()
const BOT = { kind: 'bot', name: 'scout' }
const ask = (id: string, text: string, at: number, more = {}) => ({ id, text, replies: ['Harbour', 'Market'], at, ...more })
const asks = (n: number, text: string) => ({ id: 'i' + n, text: 'Photo ' + n, createdAt: 1, assignee: BOT, status: 'needs_you', ask: ask('q' + n, text, n) })
let lists: any[] = [{ id: 'c1', title: 'Poster', client: 'app', createdAt: 1, updatedAt: 1, items: [asks(1, 'Which photo goes first?'), asks(2, 'And which one last?'), { id: 'i3', text: 'Print', createdAt: 1, assignee: BOT }] }]
const own = new Set<(all: any[]) => void>()
const theirs = new Set<() => void>()
const save = (next: any[]) => { lists = next; own.forEach((tell) => tell(next)) }
const calls: any[] = []
const attic = { knows: true, refuses: null as string | null, slow: null as null | (() => void), reverts: false, holds: false, fails: false, held: [] as (() => void)[], asks: [{ id: 'r1', readAt: null as number | null }] }
const atticItem = ({ id, readAt }: any, i: number) => ({ checklistId: 'far', checklistTitle: 'Harvest', itemId: 'f' + (Number(id.slice(1)) - 1), n: i + 1, text: 'Crates', state: 'needs_you', wait: null, answer: null, closedAt: null, ask: { ...ask(id, 'How many crates?', 1), ...(attic.knows ? { readAt } : {}) } })
const mac = { id: 'attic', name: 'Attic', hostIds: ['h'], direct: true, reachable: true, older: false, asOf: null }
let copyRead = false
// reverts: another screen takes the mark back before this one reads again
const markThere = (read: boolean) => { attic.asks = attic.asks.map((one) => ({ ...one, readAt: read && !attic.reverts ? 50 : null })) }
Object.assign(window, {
    calls, attic,
    askAgain: (text: string) => save(lists.map((list) => ({ ...list, items: list.items.map((item: any) => (item.id === 'i1' ? { ...item, ask: ask('q1b', text, 9) } : item)) }))),
    readCopy: (read: boolean) => { copyRead = read; markThere(read); theirs.forEach((tell) => tell()) },
    api: new Proxy({
        getChecklists: async () => lists,
        onChecklists: (tell: any) => { own.add(tell); return () => own.delete(tell) },
        onSharedWork: (tell: any) => { theirs.add(tell); return () => theirs.delete(tell) },
        answerChecklistItem: async (...args: any[]) => { calls.push(['answer', ...args]); return { ok: true } },
        markChecklistQuestionRead: async (list: string, itemId: string, read: boolean, askId: string) => {
            calls.push(['read', list, itemId, read, askId])
            save(lists.map((entry) => ({ ...entry, items: entry.items.map((item: any) => (item.id === itemId ? { ...item, ask: { ...item.ask, readAt: read ? 50 : undefined } } : item)) })))
            return { ok: true }
        },
        listRemoteBotItems: async () => {
            if (attic.fails) throw new Error('no list')
            const answer = { items: attic.asks.map(atticItem), problem: null, readAt: 1 }
            if (attic.holds) await new Promise<void>((resolve) => attic.held.push(resolve))
            return answer
        },
        answerRemoteBotItem: async (...args: any[]) => {
            attic.asks = attic.asks.filter((one) => one.id !== args[5])
            return { ok: true }
        },
        markRemoteBotQuestionRead: async (...args: any[]) => {
            calls.push(['there', ...args])
            if (attic.slow) await new Promise<void>((resolve) => { attic.slow = resolve })
            if (attic.refuses) return { ok: false, message: attic.refuses }
            markThere(args[3])
            return { ok: true }
        },
        getOwnerChecklist: async () => {
            const { itemId, text, state, ask } = atticItem(attic.asks[0], 0)
            return { ok: true, value: { checklist: { id: 'far', title: 'Harvest', tags: [], client: 'app', createdAt: 1, updatedAt: 1, items: [{ id: itemId, text, createdAt: 0, status: state, ask }] }, revs: { rev: 'r1', headRev: 'r1', itemRevs: { f0: 'i1' } } } }
        },
        editOwnerChecklist: async (_mac: string, list: string, edit: any) => {
            calls.push(['edit', list, edit.kind, edit.itemId, edit.read, edit.askId])
            markThere(edit.read)
            return { ok: true, value: null }
        },
        getSharedWork: async (kind: string) => ({ macs: [mac], items: kind === 'checklist'
            ? [{ owner: 'attic', item: { kind, id: 'far', title: 'Harvest', project: null, createdAt: 1, createdBy: 'app', due: null, rev: 'r1', starred: false, tags: [] } }]
            : [{ owner: 'attic', item: { kind, checklistId: 'far', id: 'f0', n: 1, text: 'Crates', doneAt: null, status: 'needs_you', rev: 'i1', wait: null, assignee: null, answer: null, ask: ask('r1', 'How many crates?', 1), ...(copyRead ? { askRead: true } : {}) } }] })
    } as any, { get: (api, name) => api[name] ?? (String(name).startsWith('on') ? () => () => {} : async () => []) })
})
const none = () => {}
function Page() {
    const [bots, setBots] = useState([{ name: 'picker', sessionId: null, needsYou: 1, openItems: 1 }])
    Object.assign(window, { bots: setBots })
    return <div className="text-gray-200">
        <div className="glass-panel flex flex-col relative" data-testid="sidebar" style={{ width: 256, height: 240, position: 'absolute', left: 900, top: 0 }}>
            <SidebarBots leads={[]} onSessionContextMenu={none} bots={[{ name: 'scout', home: '/bots/scout', sessionId: null, openItems: 0, needsYou: 0, memory: null }] as any} root="/bots"
                remoteHosts={[{ hostId: 'h', hostName: 'Attic', host: 'attic', bots, problem: null }] as any} workspaces={[]} allWorkspaces={[]} hiddenBots={[]} showAsleepBots onHideBots={async () => null}
                openRequest={null} onOpenRequestDone={none} showWorktrees={false} onReload={none} onSelect={none} onRemoveSession={none} onScreenSessionIds={[]} fontSize={13} />
        </div>
        <HeaderAndTab />
    </div>
}
document.body.style.cssText = 'margin:0;background:#121216'
createRoot(document.getElementById('root')!).render(<Page />)
`

interface Probe {
    calls: unknown[][]
    attic: { knows: boolean; refuses: string | null; slow: (() => void) | null; reverts: boolean; holds: boolean; fails: boolean; held: (() => void)[]; asks: { id: string; readAt: number | null }[] }
    api: { markChecklistQuestionRead: (list: string, item: string, read: boolean, ask: string) => unknown }
    askAgain: (text: string) => void
    readCopy: (read: boolean) => void
    bots: (bots: object[]) => void
}
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
    await view.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 700))
})
test.beforeEach(async () => { await view.page.reload() })
test.afterAll(async () => view?.close())

const probe = <T, A>(act: (page: Probe, arg: A) => T, arg?: A): Promise<T> => view.page.evaluate(([source, value]) => new Function('page', 'arg', `return (${source})(page, arg)`)(window, value), [act.toString(), arg] as const) as Promise<T>
const calls = (): Promise<unknown[][]> => probe((page) => page.calls)
const row = (key: string): Locator => view.page.locator(`[data-sidebar-bot="${key}"], [data-sidebar-remote-bot="${key}"]`)
const needs = (key: string): Locator => row(key).locator('[data-sidebar-bot-needs]')
const list = (): Locator => view.page.locator('[data-bot-items]')
const card = (n = 0): Locator => list().getByTestId('checklist-item-ask').nth(n)
const mark = (n = 0): Locator => card(n).getByTestId('checklist-item-ask-read')
const box = (n = 0): Locator => card(n).getByTestId('checklist-item-answer-input')
const isYellow = (at: Locator): Promise<boolean> => at.evaluate((el) => { const [r, , b] = getComputedStyle(el).color.match(/\d+/g)!.map(Number); return r - b > 60 })
const places = (): Promise<unknown> => list().evaluate((el) => [el, ...Array.from(el.querySelectorAll('button, textarea, p, section'))].map((part) => { const { x, y, width, height } = part.getBoundingClientRect(); return [x, y, width, height] }))

test('T2248 read one and the other: the count goes down, then stays in grey; the questions stay and unread brings it back', async () => {
    await expect(needs('scout')).toHaveText('2')
    expect(await isYellow(needs('scout'))).toBe(true)
    await needs('scout').click()
    await expect(mark()).toHaveAccessibleName('Mark as read')
    await mark().click()
    await expect(needs('scout')).toHaveText('1')
    await expect(mark()).toHaveAccessibleName('Mark as unread')
    await mark(1).click()
    await expect(needs('scout')).toHaveText('2')
    await expect(needs('scout')).toHaveAttribute('title', '2 read, not answered — show items')
    expect(await isYellow(needs('scout'))).toBe(false)
    await expect(view.page.locator('[data-bots-view="bots"]')).toContainText('1')
    await expect(row('scout').locator('[data-sidebar-bot-todo]')).toHaveText('1')
    await expect(list().getByTestId('checklist-item-reply')).toHaveCount(4)
    await expect(list().locator('[data-bot-items-heading="needs-you"]')).toHaveText('Needs you (2)')

    await mark().click()
    await expect(needs('scout')).toHaveText('1')
    expect(await isYellow(needs('scout'))).toBe(true)
    expect(await calls()).toEqual([['read', 'c1', 'i1', true, 'q1'], ['read', 'c1', 'i2', true, 'q2'], ['read', 'c1', 'i1', false, 'q1']])

    await mark().click()
    await card().getByTestId('checklist-item-reply').first().click()
    await expect.poll(async () => (await calls()).at(-1)).toEqual(['answer', 'c1', 'i1', 'Harbour', 'q1'])
})

test('T2248 asked again, a question that was read waits for a look again', async () => {
    await needs('scout').click()
    await mark().click()
    await expect(needs('scout')).toHaveText('1')
    await probe((page) => page.askAgain('Harbour or market first?'))
    await expect(needs('scout')).toHaveText('2')
    await expect(list().getByText('Harbour or market first?')).toBeVisible()
    await expect(list().getByRole('button', { name: 'Mark as read' })).toHaveCount(2)
})

test('T2248 the press leaves everything where it is, the keyboard in the box and the words in it', async () => {
    await needs('scout').click()
    await box().fill('the harbour one, I think')
    const before = await places()
    for (const name of ['Mark as unread', 'Mark as read']) {
        await mark().click()
        await expect(mark()).toHaveAccessibleName(name)
        expect(await places(), name).toEqual(before)
        await expect(box()).toBeFocused()
        await expect(box()).toHaveValue('the harbour one, I think')
    }
    // from the keyboard the button keeps it, and a key held down counts once
    await mark().focus()
    await view.page.keyboard.down('Enter')
    await view.page.keyboard.down('Enter')
    await view.page.keyboard.down('Enter')
    await view.page.keyboard.up('Enter')
    await expect(mark()).toHaveAccessibleName('Mark as unread')
    await expect(mark()).toBeFocused()
    await mark(1).dblclick()
    await expect(mark(1)).toHaveAccessibleName('Mark as unread')
    expect((await calls()).map((call) => call.slice(0, 4))).toEqual([['read', 'c1', 'i1', true], ['read', 'c1', 'i1', false], ['read', 'c1', 'i1', true], ['read', 'c1', 'i2', true]])
})

test('T2248 it is away from the quick replies', async () => {
    await needs('scout').click()
    const at = (await mark().boundingBox())!
    for (const reply of await card().getByTestId('checklist-item-reply').all()) {
        const { y } = (await reply.boundingBox())!
        expect(y - (at.y + at.height)).toBeGreaterThanOrEqual(8)
    }
    expect([at.width, at.height]).toEqual([28, 28])
})

test('T2248 a bot on another Mac: that Mac is asked once, the card says so when it did', async () => {
    await expect(needs('h/picker')).toHaveText('1')
    await needs('h/picker').click()
    await probe((page) => { page.attic.slow = () => undefined })
    await mark().click()
    await mark().click()
    await expect(mark()).toHaveAttribute('aria-busy', 'true')
    await expect(mark(), 'not before it is so').toHaveAccessibleName('Mark as read')
    await probe((page) => page.attic.slow!())
    await expect(mark()).toHaveAccessibleName('Mark as unread')
    expect(await calls()).toEqual([['there', 'h', 'far', 'f0', true, 'r1']])
    await probe((page) => page.bots([{ name: 'picker', sessionId: null, needsYou: 1, needsYouRead: 1, openItems: 1 }]))
    await expect(needs('h/picker')).toHaveText('1')
    expect(await isYellow(needs('h/picker'))).toBe(false)
})

test('T2248 taken back on another screen before the answer came: it is unread here too, and the next press marks it', async () => {
    await needs('h/picker').click()
    await probe((page) => { page.attic.slow = () => undefined })
    await mark().click()
    await probe((page) => { page.attic.reverts = true; page.attic.slow!() })
    await expect(mark()).not.toHaveAttribute('aria-busy')
    await expect(mark()).toHaveAccessibleName('Mark as read')
    await probe((page) => { page.attic.reverts = false; page.attic.slow = null })
    await mark().click()
    await expect(mark()).toHaveAccessibleName('Mark as unread')
    expect((await calls()).map((call) => call[4])).toEqual([true, true])
})

test('T2248 taken on another Mac it shows at once and can be taken back, while its list is not read again yet', async () => {
    await needs('h/picker').click()
    await expect(mark()).toBeVisible()
    await probe((page) => { page.attic.holds = true })
    for (const name of ['Mark as unread', 'Mark as read', 'Mark as unread']) {
        await mark().click()
        await expect(mark()).toHaveAccessibleName(name)
    }
    expect((await calls()).map((call) => call[4])).toEqual([true, false, true])
})

test('T2248 one answered on another Mac goes when its list comes, also with another marked read meanwhile, which stays read', async () => {
    await probe((page) => { page.attic.asks = [{ id: 'r1', readAt: null }, { id: 'r2', readAt: null }] })
    await needs('h/picker').click()
    await expect(mark(1)).toBeVisible()
    await probe((page) => { page.attic.holds = true })
    await card().getByTestId('checklist-item-reply').first().click()
    await expect.poll(() => probe((page) => page.attic.held.length)).toBe(1)
    await probe((page) => { page.attic.holds = false; page.attic.fails = true })
    await mark(1).click()
    await expect(mark(1)).toHaveAccessibleName('Mark as unread')
    await probe((page) => page.attic.held[0]())
    await expect(list().getByTestId('checklist-item-ask')).toHaveCount(1)
    await expect(mark()).toHaveAccessibleName('Mark as unread')
})

test('T2248 the keyboard on a bot\'s count stays there when the last question is read elsewhere', async () => {
    await needs('scout').focus()
    await probe((page) => { page.api.markChecklistQuestionRead('c1', 'i1', true, 'q1'); page.api.markChecklistQuestionRead('c1', 'i2', true, 'q2') })
    await expect(needs('scout')).toHaveAttribute('title', '2 read, not answered — show items')
    await expect(needs('scout')).toBeFocused()
    await needs('h/picker').focus()
    await probe((page) => page.bots([{ name: 'picker', sessionId: null, needsYou: 1, needsYouRead: 1, openItems: 1 }]))
    await expect(needs('h/picker')).toHaveAttribute('title', /^1 read, not answered/)
    await expect(needs('h/picker')).toBeFocused()
})

test('T2248 another Mac\'s card in the Checklists tab: read elsewhere it follows, and a press here shows at once', async () => {
    await view.page.getByTestId('checklist-chip').click()
    await checklistRow(view.page, 'Harvest').click()
    const there = view.page.locator('[data-checklists-page]').getByTestId('checklist-item-ask-read')
    await expect(there).toHaveAccessibleName('Mark as read')
    await probe((page) => page.readCopy(true))
    await expect(there).toHaveAccessibleName('Mark as unread')
    await there.click()
    await expect(there).toHaveAccessibleName('Mark as read')
    expect(await calls()).toEqual([['edit', 'far', 'read', 'f0', false, 'r1']])
    await probe((page) => { page.attic.reverts = true })
    await there.click()
    await expect.poll(async () => (await calls()).length).toBe(2)
    await expect(there, 'taken back meanwhile').toHaveAccessibleName('Mark as read')
})

test('T2248 refused there, it is not marked and says why; an older app there gets no button', async () => {
    await needs('h/picker').click()
    await probe((page) => { page.attic.refuses = 'Attic: The question changed.' })
    await mark().click()
    await expect(card().getByRole('alert')).toHaveText('Attic: The question changed.')
    await expect(mark()).toHaveAccessibleName('Mark as read')
    await view.page.keyboard.press('Escape')
    await expect(list()).toHaveCount(0)
    await probe((page) => { page.attic.knows = false })
    // TOGGLE_GUARD_MS (100 ms): sooner than a hand can, the press is taken for the one that closed the list
    await view.page.waitForTimeout(200)
    await needs('h/picker').click()
    await expect(card().getByTestId('checklist-item-reply').first()).toBeVisible()
    await expect(mark()).toHaveCount(0)
})

test('T2248 the header\'s dot and the Checklists tab count what was not read, the copies of another Mac too', async () => {
    const dot = view.page.getByTestId('checklist-chip-needs-you')
    await expect(dot).toHaveAttribute('data-count', '3')
    await view.page.getByTestId('checklist-chip').click()
    const count = (title: string): Locator => checklistRow(view.page, title).getByTestId('checklist-row-needs-you')
    await checklistRow(view.page, 'Poster').click()
    const marks = view.page.locator('[data-checklists-page]').getByTestId('checklist-item-ask-read')
    for (const i of [0, 1]) await marks.nth(i).click()
    await expect(dot).toHaveAttribute('data-count', '1')
    await expect(count('Poster')).toHaveText('2')
    await expect(count('Poster')).toHaveAttribute('title', '2 read, not answered')
    expect(await isYellow(count('Poster'))).toBe(false)
    expect(await isYellow(count('Harvest'))).toBe(true)
    await probe((page) => page.readCopy(true))
    await expect(dot).toHaveCount(0)
    await expect(view.page.getByTestId('checklist-chip')).toHaveAttribute('title', /3 need you/)
    expect(await isYellow(count('Harvest'))).toBe(false)
    await probe((page) => page.readCopy(false))
    await expect(dot).toHaveAttribute('data-count', '1')
})
