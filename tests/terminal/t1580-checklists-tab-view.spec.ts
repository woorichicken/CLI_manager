import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { CHECKLISTS_VIEW, checklistRow, pickChecklist } from './fixtures/checklists-view'

/**
 * T1580 — the Checklists tab, drawn with the header's chip over a made-up store: this Mac's lists and Mini's in one list,
 * the nearest deadline first and the finished ones last, with how many questions wait in each. Behind it asks Mini for
 * nothing, and what was half written anywhere in it is there again.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
${CHECKLISTS_VIEW}
localStorage.clear()
localStorage.setItem('checklists-done-open', 'true')
const day = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-') }
const ask = (id: string) => ({ id, text: 'Which one?', replies: ['A', 'B'], at: 1 })
const base = { client: 'app', createdAt: 1, updatedAt: 1 }
let own: any[] = [
    { ...base, id: 'shop', title: 'Shop 1.4', due: day(1), workspaceId: 'w', items: [{ id: 's1', text: 'Notes', createdAt: 1, doneAt: 2 }, { id: 's2', text: 'Refund text', createdAt: 1, status: 'needs_you', ask: ask('q1') }, { id: 's3', text: 'Banner', createdAt: 1, status: 'needs_you', ask: ask('q2') }] },
    { ...base, id: 'lecture', title: 'Lecture', items: [{ id: 'l1', text: 'Slides', createdAt: 1 }] },
    { ...base, id: 'old', title: 'Shop 1.3', due: day(-9), items: [{ id: 'o1', text: 'Ship', createdAt: 1, doneAt: 2 }] }
]
const mac = { id: 'mini', name: 'Mini', hostIds: ['mini'], direct: true, reachable: true, older: false, asOf: null }
const listeners = { own: new Set<(all: any[]) => void>(), theirs: new Set<() => void>() }
let rev = 1
const tellOwn = () => listeners.own.forEach((run) => run(own))
const calls: any[] = []
Object.assign(window, {
    calls,
    miniChanged: () => { rev += 1; listeners.theirs.forEach((run) => run()) },
    api: {
        getChecklists: async () => own,
        onChecklists: (run: any) => { listeners.own.add(run); return () => listeners.own.delete(run) },
        createChecklist: async (title: string, workspaceId: string) => { calls.push(['create', title, workspaceId]); own = [{ ...base, id: 'new' + own.length, title, workspaceId, items: [] }, ...own]; tellOwn(); return 'new' + (own.length - 1) },
        removeChecklist: async (id: string) => { calls.push(['remove', id]); own = own.filter((list) => list.id !== id); tellOwn(); return true },
        updateChecklistItem: async (id: string, itemId: string, patch: any) => { own = own.map((list) => list.id !== id ? list : { ...list, items: list.items.map((item: any) => item.id !== itemId ? item : { ...item, doneAt: patch.done ? 3 : undefined }) }); tellOwn(); return true },
        getSharedWork: async (kind: string) => ({ macs: [mac], items: kind === 'checklist'
            ? [{ owner: 'mini', item: { id: 'move', title: 'Office move', project: 'Office', createdAt: 1, createdBy: 'app', due: day(-1), rev: 'r' + rev } }]
            : [{ owner: 'mini', item: { checklistId: 'move', id: 'm1', n: 1, text: 'Boxes', doneAt: null, status: 'planned', rev: 'i' + rev } }] }),
        onSharedWork: (run: any) => { listeners.theirs.add(run); return () => listeners.theirs.delete(run) },
        onHostCatalog: () => () => {},
        getOwnerChecklist: async (_mac: string, id: string) => { calls.push(['read', id]); return { ok: true, value: { checklist: { ...base, id, title: 'Office move', due: day(-1), items: [{ id: 'm1', text: 'Boxes', createdAt: 1 }] }, revs: { rev: 'r' + rev, headRev: 'h' + rev, itemRevs: { m1: 'i' + rev } } } } }
    }
})
const workspaces = [{ id: 'w', name: 'Online shop', path: '/w', sessions: [{ id: 'lead', name: 'Shop lead' }] }]
createRoot(document.getElementById('root')!).render(<HeaderAndTab workspaces={workspaces} activeWorkspaceId="w" />)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await by('checklist-chip').click()
    await expect(by('checklist-row')).toHaveCount(4)
    await expect(by('checklist-add-input')).toBeFocused()
})
test.afterAll(async () => view.close())

const by = (id: string) => view.page.getByTestId(id)
const calls = (): Promise<unknown[][]> => view.page.evaluate(() => (window as unknown as { calls: unknown[][] }).calls)
const miniChanged = (): Promise<void> => view.page.evaluate(() => (window as unknown as { miniChanged: () => void }).miniChanged())
const goBehind = async (): Promise<void> => {
    await by('elsewhere').click()
    await expect(by('checklist-panel')).toHaveCount(0)
}
const comeBack = async (): Promise<void> => {
    await by('checklist-chip').click()
    await expect(by('checklist-panel')).toBeVisible()
}

test('T1580 every checklist at once: the nearest deadline first whichever Mac it is on, the finished ones last', async () => {
    await expect(view.page.locator('[data-checklist-section="open"]').getByTestId('checklist-row')).toContainText(['Office move', 'Shop 1.4', 'Lecture'])
    await expect(view.page.locator('[data-checklist-section="done"]').getByTestId('checklist-row')).toContainText(['Shop 1.3'])
    await expect(by('checklist-open-count')).toHaveText('3 open')
    const shop = checklistRow(view.page, 'Shop 1.4')
    await expect(shop.getByTestId('checklist-row-needs-you')).toHaveText('2')
    await expect(shop.getByTestId('checklist-row-progress')).toHaveText('1/3')
    await expect(shop.getByTestId('checklist-row-due')).toHaveText('tomorrow')
    await expect(shop).toContainText('Online shop')
    await expect(checklistRow(view.page, 'Office move').getByTestId('checklist-row-due')).toHaveText('1d overdue')
    await expect(checklistRow(view.page, 'Office move')).toContainText('Mini')
    await expect(checklistRow(view.page, 'Lecture').getByTestId('checklist-row-needs-you')).toHaveCount(0)
    await expect(checklistRow(view.page, 'Lecture')).toContainText('No project')
    await expect(checklistRow(view.page, 'Shop 1.3').getByTestId('checklist-row-due')).toHaveCount(0)
})

test('T1580 behind the sessions it asks Mini for nothing, in front it reads the one picked', async () => {
    await pickChecklist(view.page, 'Office move')
    await expect(by('checklist-title')).toHaveText('Office move')
    await expect.poll(calls).toEqual([['read', 'move']])
    await goBehind()
    await miniChanged()
    await view.page.waitForTimeout(300)
    expect(await calls()).toEqual([['read', 'move']])
    await comeBack()
    await expect.poll(calls).toEqual([['read', 'move'], ['read', 'move']])
})

test('T1580 half written, it is there again after a session was looked at or another checklist picked', async () => {
    await pickChecklist(view.page, 'Shop 1.4')
    const answer = view.page.locator('[data-checklist-item="s2"]').getByTestId('checklist-item-answer-input')
    await answer.fill('the first')
    await by('checklist-add-input').fill('Check the first order')
    await view.page.locator('[data-checklist-item="s1"]').click({ button: 'right' })
    await by('checklist-item-assign-bot').fill('release-b')
    await by('checklist-new').click()
    await by('checklist-new-input').fill('Year-end')

    for (const leave of [async () => { await goBehind(); await comeBack() }, async () => { await pickChecklist(view.page, 'Lecture'); await expect(by('checklist-add-input')).toHaveValue(''); await pickChecklist(view.page, 'Shop 1.4') }]) {
        await leave()
        await expect(by('checklist-title')).toHaveText('Shop 1.4')
        await expect(answer).toHaveValue('the first')
        await expect(by('checklist-add-input')).toHaveValue('Check the first order')
        await expect(by('checklist-item-assign-bot')).toHaveValue('release-b')
        await expect(by('checklist-new-input')).toHaveValue('Year-end')
    }
    await view.page.getByRole('button', { name: 'Cancel' }).click()
    await goBehind()
    await comeBack()
    await expect(by('checklist-item-assign')).toHaveCount(0)
})

test('T1580 a new one starts in the project in view and is shown; deleting takes two presses on the same one', async () => {
    await by('checklist-mac-filter').selectOption({ label: 'Mini' })
    await expect(by('checklist-row')).toHaveCount(1)
    await by('checklist-new').click()
    await by('checklist-new-input').fill('Year-end')
    await by('checklist-new-input').press('Enter')
    await expect(by('checklist-title')).toHaveText('Year-end')
    await expect(by('checklist-row')).toHaveCount(5)
    await expect(by('checklist-add-input')).toBeFocused()
    expect((await calls()).filter(([kind]) => kind === 'create')).toEqual([['create', 'Year-end', 'w']])

    await by('checklist-delete').click()
    await expect(by('checklist-delete')).toHaveAttribute('data-state', 'confirm')
    await pickChecklist(view.page, 'Lecture')
    await expect(by('checklist-delete')).toHaveAttribute('data-state', 'idle')
    await pickChecklist(view.page, 'Year-end')
    await by('checklist-delete').click()
    await by('checklist-delete').click()
    await expect(by('checklist-row')).toHaveCount(4)
    expect((await calls()).filter(([kind]) => kind === 'remove')).toEqual([['remove', 'new3']])
})

test('T1580 Esc takes back what is typed first, then leaves; from a checked box it leaves', async () => {
    await by('checklist-add-input').fill('words')
    await view.page.keyboard.press('Escape')
    await expect(by('checklist-add-input')).toHaveValue('')
    await expect(by('checklist-panel')).toBeVisible()
    await view.page.keyboard.press('Escape')
    await expect(by('checklist-panel')).toHaveCount(0)

    await comeBack()
    await pickChecklist(view.page, 'Lecture')
    await by('checklist-item-check').click()
    await expect(view.page.locator('[data-checklist-section="done"]').getByTestId('checklist-row')).toContainText(['Lecture', 'Shop 1.3'])
    await expect(by('checklist-title')).toHaveText('Lecture')
    await view.page.keyboard.press('Escape')
    await expect(by('checklist-panel')).toHaveCount(0)
})

test('T1580 the filter on a Mac ends when the tab goes behind: the chip speaks for every Mac', async () => {
    await by('checklist-mac-filter').selectOption({ label: 'Mini' })
    await expect(by('checklist-row')).toHaveCount(1)
    await expect(by('checklist-title')).toHaveText('Office move')
    await goBehind()
    await comeBack()
    await expect(by('checklist-mac-filter')).toHaveValue('')
    await expect(by('checklist-row')).toHaveCount(4)
})
