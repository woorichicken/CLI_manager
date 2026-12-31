import { expect, test } from '@playwright/test'
import { CHECKLISTS_VIEW, pickChecklist } from './fixtures/checklists-view'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2077 — Hide done and Delete are in the checklist's title row, after Copy for agent, and «Add an item…» is the last thing.
 * Delete is never beside Copy for agent, and asking moves nothing. In the real Checklists tab, on this Mac's lists and on Studio's «Workshop».
 */

const LONG = 'Everything that has to be ready before the ferry leaves, from the tickets to the neighbour who waters the ferns'
const PAGE = `
import '@r/design/tokens.css'
import { createRoot } from 'react-dom/client'
${CHECKLISTS_VIEW}
const item = (id, text, more = {}) => ({ id, text, createdAt: 1, ...more })
const list = (id, title, createdAt, items) => ({ id, title, client: 'app', createdAt, updatedAt: 1, items })
const own = [
    list('trip', 'Trip', 1, Array.from({ length: 40 }, (_, i) => item('t' + i, 'Step ' + i, i % 3 ? {} : { doneAt: 5 }))),
    list('ever', ${JSON.stringify(LONG)}, 2, [item('one', 'Book the ferry', { doneAt: 5 }), item('two', 'Pack')]),
    list('empty', 'Nothing yet', 3, []),
    list('open', 'Garden', 4, [item('dig', 'Dig the beds'), item('sow', 'Sow basil')])
]
const shop = [item('chairs', 'Set out the chairs'), item('notes', 'Print the notes', { doneAt: 4 })]
const listeners = new Set()
const world = { removed: [], reachable: true, changed: () => listeners.forEach((run) => run()) }
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } })
Object.assign(window, { world, api: {
    getChecklists: async () => own, onChecklists: () => () => {}, onHostCatalog: () => () => {},
    removeChecklist: async (id) => { world.removed.push(id); return true },
    getSharedWork: async (kind) => ({ macs: [{ id: 'studio', name: 'Studio', hostIds: ['s'], direct: true, reachable: world.reachable, older: false, asOf: null }], items: kind === 'checklist'
        ? [{ owner: 'studio', item: { id: 'shop', title: 'Workshop', project: null, createdAt: 5, createdBy: 'app', due: null, rev: 'head' } }]
        : shop.map((one, i) => ({ owner: 'studio', item: { ...one, n: i + 1, checklistId: 'shop', status: one.doneAt ? 'done' : 'planned', doneAt: one.doneAt ?? null, assignee: null, wait: null, ask: null, answer: null, due: null, rev: one.id } })) }),
    onSharedWork: (run) => { listeners.add(run); return () => listeners.delete(run) },
    getOwnerChecklist: async () => ({ ok: true, value: { checklist: list('shop', 'Workshop', 5, shop), revs: { rev: 'head', headRev: 'head', itemRevs: { chairs: 'chairs', notes: 'notes' } } } })
} })
document.body.style.cssText = 'margin:0;background:#121216'
createRoot(document.getElementById('root')).render(<HeaderAndTab />)
`

let view: ComponentPage
const by = (id: string) => view.page.getByTestId(id)
const TOOLS = ['checklist-copy-agent', 'checklist-hide-done', 'checklist-delete']
const wide = async (width: number): Promise<void> => {
    await view.page.setViewportSize({ width, height: 800 })
    await expect.poll(() => view.page.evaluate('innerWidth')).toBe(width)
    await view.page.locator('[data-checklists-page]').evaluate((el) => { el.parentElement!.style.width = '100%'; el.parentElement!.style.height = '740px' })
}
const places = (ids = ['checklist-title', ...TOOLS]): Promise<number[][]> => view.page.evaluate((all) => all.map((id) => {
    const { x, y, width, height } = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
    return [x, y, width, height]
}), ids)

test.describe.configure({ mode: 'default' })
test.beforeAll(async () => { view = await openComponentPage(PAGE, { appStyles: true }) })
test.afterAll(() => view?.close())
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
    await by('checklist-chip').click()
})

test('T2077 «Add an item…» is the last thing, and the title row holds the three buttons whole, in one line, Delete away from Copy', async () => {
    for (const title of ['Trip', 'Everything', 'Nothing yet', 'Garden', 'Workshop']) {
        await pickChecklist(view.page, title)
        await expect(by('checklist-title')).toHaveText(new RegExp(`^${title}`))
        for (const width of [300, 400, 541, 600, 700, 760, 820, 880, 900, 1000, 1280]) {
            await wide(width)
            await expect.poll(() => view.page.evaluate((ids) => {
                const find = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
                const box = (id: string): DOMRect => find(id).getBoundingClientRect()
                const [name, copy, hide, remove, detail, add] = ['checklist-title', ...ids, 'checklist-detail', 'checklist-add-input'].map(box)
                const middle = (r: DOMRect): number => Math.round(r.y + r.height / 2)
                const last = Math.max(...Array.from(find('checklist-detail').querySelectorAll('button, input, select')).filter((el) => !el.closest('ul')).map((el) => el.getBoundingClientRect().bottom))
                return {
                    inOneLine: [copy, hide, remove].every((r) => Math.abs(middle(r) - middle(name)) <= 1 && r.height === 28) && name.height <= 28,
                    inOrder: name.right <= copy.left && copy.right + 8 <= hide.left && hide.right + 8 <= remove.left && remove.right <= detail.right,
                    away: remove.left - copy.right >= 44,
                    cut: ids.filter((id) => find(id).scrollWidth > find(id).clientWidth + 1),
                    addIsLast: add.bottom >= last - 1 && detail.bottom - add.bottom <= 24,
                    title: name.width >= 100
                }
            }, TOOLS), `${title} at ${width}`).toEqual({ inOneLine: true, inOrder: true, away: true, cut: [], addIsLast: true, title: true })
        }
    }
})

test('T2077 asking to delete and hiding move no button, at any width, and the question goes after a while', async () => {
    await pickChecklist(view.page, 'Everything')
    for (const width of [541, 700, 900, 1280]) {
        await wide(width)
        const before = await places()
        await by('checklist-delete').click()
        await expect(by('checklist-delete')).toHaveAttribute('data-state', 'confirm')
        await expect(view.page.getByRole('button', { name: 'Click again to delete', exact: true })).toBeFocused()
        await expect(by('checklist-delete')).toHaveAttribute('title', 'Click again to delete')
        expect(await places(), `asked at ${width}`).toEqual(before)
        await by('checklist-hide-done').click()
        await expect(by('checklist-delete')).toHaveAttribute('data-state', 'idle')
        await expect(by('checklist-hide-done')).toHaveText('1 hidden')
        expect(await places(), `hidden at ${width}`).toEqual(before)
        await by('checklist-hide-done').click()
    }
    await by('checklist-delete').click()
    await expect(by('checklist-delete')).toHaveText('Click again to delete')
    await expect(by('checklist-delete')).toHaveText('Delete', { timeout: 4_000 })
    expect(await view.page.evaluate('world.removed')).toEqual([])
    await by('checklist-delete').click()
    await by('checklist-delete').click()
    await expect.poll(() => view.page.evaluate('world.removed')).toEqual(['ever'])
})

test('T2077 Tab goes the way they stand, and each keeps its name where only its picture is drawn', async () => {
    await pickChecklist(view.page, 'Trip')
    for (const [width, pictures] of [[600, 3], [800, 2], [1280, 0]]) {
        await wide(width)
        await expect.poll(async () => (await places(TOOLS)).filter((box) => box[2] === 28).length, `pictures at ${width}`).toBe(pictures)
        await by('checklist-star').last().focus()
        for (const name of ['Copy for agent', 'Hide done', 'Delete']) {
            await view.page.keyboard.press('Tab')
            await expect(by('checklist-detail').getByRole('button', { name, exact: true })).toBeFocused()
        }
        await view.page.keyboard.press('Enter')
        await expect(by('checklist-delete')).toHaveAttribute('data-state', 'confirm')
        await view.page.keyboard.press('Tab')
        await expect(by('checklist-delete')).toHaveAttribute('data-state', 'idle')
    }
})

test('T2077 the place in the list and the words for a new item stay when Delete asks', async () => {
    await pickChecklist(view.page, 'Trip')
    await by('checklist-add-input').fill('Water the ferns')
    await by('checklist-items').evaluate((el) => { el.scrollTop = 300 })
    await by('checklist-delete').click()
    await expect(by('checklist-delete')).toHaveAttribute('data-state', 'confirm')
    await by('checklist-copy-agent').click()
    await expect(by('checklist-delete')).toHaveAttribute('data-state', 'idle')
    expect(await by('checklist-items').evaluate((el) => el.scrollTop)).toBe(300)
    await expect(by('checklist-add-input')).toHaveValue('Water the ferns')
})

test('T2077 on a Mac that cannot be reached the row stays: Delete is off, the other two are not', async () => {
    await pickChecklist(view.page, 'Workshop')
    const before = await places()
    await view.page.evaluate('world.reachable = false; world.changed()')
    await expect(by('checklist-delete')).toBeDisabled()
    await expect(by('checklist-add-input')).toHaveCount(0)
    await expect(by('checklist-hide-done')).toBeEnabled()
    await expect(by('checklist-copy-agent')).toBeEnabled()
    expect(await places()).toEqual(before)
})
