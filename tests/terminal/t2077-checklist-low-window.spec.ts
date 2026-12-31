import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import { CHECKLISTS_VIEW, pickChecklist } from './fixtures/checklists-view'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2077 — in a narrow and low window the items of a checklist are still on screen. What the title, the buttons and «Add an item…» leave
 * them is what the row under the items left them before it went up to the title. The checklist's side is as wide and high as given.
 * T2077_LOW=<file> keeps the numbers, to lay beside those of another checkout (CLIMANAGER_TEST_APP_ROOT).
 */

const PAGE = `
import '@r/design/tokens.css'
import { createRoot } from 'react-dom/client'
${CHECKLISTS_VIEW}
const steps = ['Book the hall', 'Ask the neighbours for the long tables', 'Order the flowers', 'Print the programme', 'Rent the lamps', 'Call the baker about the bread', 'Choose the songs', 'Write the welcome', 'Collect the keys', 'Set out the chairs', 'Last of all']
const list = (id, title, createdAt, tags, items = steps) => ({ id, title, client: 'app', createdAt, updatedAt: 1, tags, items: items.map((text, i) => ({ id: id + i, text, createdAt: 1, ...(i < 4 ? { doneAt: 2 } : {}) })) })
const own = [list('fair', 'Winter fair', 1, ['event', 'weekend']), list('garden', 'Roof garden', 2, []), list('many', 'Paint the shed', 3, ['wood', 'spring', 'evenings', 'tools', 'colours', 'neighbours', 'ladder', 'weather'])]
const world = { reachable: true, changed: () => listeners.forEach((run) => run()) }
const listeners = new Set()
Object.assign(window, { world, api: {
    getChecklists: async () => own, onChecklists: () => () => {}, onHostCatalog: () => () => {},
    getSharedWork: async (kind) => ({ macs: [{ id: 'studio', name: 'Studio', hostIds: ['s'], direct: true, reachable: world.reachable, older: false, asOf: null }], items: kind === 'checklist'
        ? [{ owner: 'studio', item: { id: 'shop', title: 'Workshop', tags: ['wood', 'tools'], project: null, createdAt: 6, createdBy: 'app', due: null, rev: 'head' } }]
        : steps.map((text, i) => ({ owner: 'studio', item: { id: 'c' + i, text, n: i + 1, checklistId: 'shop', status: 'planned', doneAt: null, assignee: null, wait: null, ask: null, answer: null, due: null, rev: 'r' } })) }),
    onSharedWork: (run) => { listeners.add(run); return () => listeners.delete(run) },
    getOwnerChecklist: async () => ({ ok: true, value: { checklist: list('shop', 'Workshop', 6, ['wood', 'tools']), revs: { rev: 'head', headRev: 'head', itemRevs: {} } } })
} })
// the calendar would take the keys that are meant for the field
HTMLInputElement.prototype.showPicker = () => { throw new Error('no calendar') }
document.body.style.cssText = 'margin:0;background:#121216'
createRoot(document.getElementById('root')).render(<HeaderAndTab />)
`

let view: ComponentPage
const by = (id: string) => view.page.getByTestId(id)

test.describe.configure({ mode: 'default' })
test.beforeAll(async () => { view = await openComponentPage(PAGE, { appStyles: true }) })
test.afterAll(() => view?.close())
test.beforeEach(async () => {
    await view.page.reload()
    await view.page.setViewportSize({ width: 1280, height: 900 })
    await by('checklist-chip').click()
    await view.page.locator('[data-checklists-page]').evaluate((el) => Object.assign(el.parentElement!.style, { width: '100%', height: '820px' }))
})

interface Room {
    width: number
    height: number
    /** What the items get, and how many of them are whole in it. */
    items: number
    whole: number
    /** What the same side left them with a row for Hide done and Delete under «Add an item…». */
    before: number
    faults: string[]
}

const measure = (heights: number[]): Promise<Room[]> => view.page.evaluate((all) => {
    const detail = document.querySelector<HTMLElement>('[data-testid="checklist-detail"]')!
    const find = (id: string): HTMLElement | null => detail.querySelector<HTMLElement>(`[data-testid="checklist-${id}"]`)
    const list = find('items')!
    const scroller = find('scroller')
    const looks = []
    for (const height of all) {
        for (let width = 160; width <= 900; width += 0.5) {
            detail.style.cssText = `flex: none; width: ${width}px; height: ${height}px`
            const room = detail.getBoundingClientRect()
            const box = list.getBoundingClientRect()
            const add = find('add-input')?.closest('form')
            const bar = detail.querySelector('[role="toolbar"]')?.getBoundingClientRect()
            const end = Math.min(box.bottom, scroller ? scroller.getBoundingClientRect().bottom : room.bottom, bar?.top ?? room.bottom, add ? add.getBoundingClientRect().top : room.bottom)
            const whole = Array.from(list.querySelectorAll('[data-checklist-item]')).filter((row) => row.getBoundingClientRect().bottom <= end + 0.1).length
            const faults: string[] = []
            if (add) {
                const { left, right, top, bottom } = add.getBoundingClientRect()
                if (top < room.top || bottom > room.bottom || left < room.left || right > room.right || !add.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))) faults.push('«Add an item…» is not whole')
            }
            if (scroller && scroller.scrollWidth > scroller.clientWidth) faults.push('it scrolls sideways')
            if (bar && (Math.abs(bar.left - room.left - 16) > 0.1 || bar.right > room.right - 15.9)) faults.push(`the bar stands from ${bar.left - room.left} to ${bar.right - room.left}`)
            if (bar && add && bar.bottom > add.getBoundingClientRect().top) faults.push('the bar is over «Add an item…»')
            const scrolls = !!scroller && scroller.scrollHeight > scroller.clientHeight
            if (scrolls !== (list.clientHeight === 72 && scroller!.getBoundingClientRect().bottom < box.bottom - 0.1)) faults.push(scrolls ? 'it scrolls with room to spare' : 'it does not scroll')
            // a title line of 28 with 12 over it, and under the items 4, the field's 32, and 8, 28 (or 64: the two did not fit one line) and 8
            const over = find('tags')!.previousElementSibling!.getBoundingClientRect().top
            const rest = box.top - over
            const after = (add ? 36 : 0) + (bar ? bar.height + 8 : 0)
            looks.push({ width, height, items: Math.max(0, end - box.top), whole, before: Math.max(0, height - 40 - rest - after - 16 - (width - 48 < 188.26 ? 64 : 28)), faults })
        }
    }
    detail.style.cssText = ''
    return looks
}, heights)

for (const [title, off, chosen] of [
    ['Winter fair', false, 0], ['Roof garden', false, 0], ['Paint the shed', false, 0], ['Workshop', false, 0], ['Workshop', true, 0],
    ['Winter fair', false, 2], ['Workshop', false, 2], ['Workshop', true, 2]
] as const) {
    test(`T2077 narrow and low, ${title}${off ? ' on a Mac that cannot be reached' : ''}${chosen ? ', two items chosen' : ''}: the items have the room they had, and the field stays`, async () => {
        await pickChecklist(view.page, title)
        await expect(by('checklist-title')).toHaveText(title)
        if (off) {
            await view.page.evaluate('world.reachable = false; world.changed()')
            await expect(by('checklist-add-input')).toHaveCount(0)
        }
        for (let i = 0; i < chosen; i++) await by('checklist-item-text').nth(i).click({ modifiers: ['ControlOrMeta'] })
        await expect(by('checklist-detail').getByRole('toolbar')).toHaveCount(chosen ? 1 : 0)
        const looks = await measure([200, 250, 300, 350, 420, 640])
        if (process.env.T2077_LOW) fs.appendFileSync(process.env.T2077_LOW, looks.map((look) => [title, `${off} ${chosen}`, look.height, look.width, look.items.toFixed(1), look.whole, look.before.toFixed(1), look.faults.join('; ')].join('\t')).join('\n') + '\n')
        const wrong = looks.flatMap(({ width, height, items, before, faults }) => [...faults, ...(items < before - 0.6 ? [`${items} for the items, ${before} before`] : [])].map((fault) => `${width} by ${height}: ${fault}`))
        expect(wrong.length, wrong.slice(0, 12).join('\n')).toBe(0)
    })
}

test('T2077 where nothing is left for them, scrolling reaches every item, with the field in place', async () => {
    await pickChecklist(view.page, 'Winter fair')
    const detail = by('checklist-detail')
    for (const [width, height] of [[206, 190], [166, 260], [160, 180]]) {
        await detail.evaluate((el, [w, h]) => { el.style.cssText = `flex: none; width: ${w}px; height: ${h}px` }, [width, height])
        const field = await by('checklist-add-input').boundingBox()
        const list = (await by('checklist-items').boundingBox())!
        await view.page.mouse.move((await detail.boundingBox())!.x + 60, (await detail.boundingBox())!.y + 60)
        for (let i = 0; i < 12; i++) await view.page.mouse.wheel(0, 120)
        await expect.poll(async () => (await by('checklist-items').boundingBox())!.y, `${width} by ${height}`).toBeLessThan(list.y)
        const seen = await by('checklist-items').evaluate(async (el) => {
            const names = new Set<string>()
            for (el.scrollTop = 0; ; el.scrollTop += 20) {
                const { x, width: w, top, bottom } = el.getBoundingClientRect()
                for (let y = top + 2; y < bottom; y += 6) names.add(document.elementFromPoint(x + w / 2, y)?.closest<HTMLElement>('[data-checklist-item]')?.dataset.checklistItem ?? '')
                if (el.scrollTop + el.clientHeight >= el.scrollHeight - 1) break
            }
            names.delete('')
            return names.size
        })
        expect(seen, `${width} by ${height}`).toBe(11)
        expect(await by('checklist-add-input').boundingBox()).toEqual(field)
        await by('checklist-scroller').evaluate((el) => { el.scrollTop = 0 })
    }
})

test('T2077 the keyboard brings its row into view there, another checklist starts at its title, and a tag and a deadline can be given', async () => {
    await pickChecklist(view.page, 'Winter fair')
    await by('checklist-detail').evaluate((el) => { el.style.cssText = 'flex: none; width: 206px; height: 190px' })
    await view.page.locator('[data-checklist-item="fair10"]').getByRole('checkbox').focus()
    await expect(view.page.locator('[data-checklist-item="fair10"]').getByRole('checkbox')).toBeInViewport({ ratio: 1 })
    const top = (): Promise<number> => by('checklist-scroller').evaluate((el) => el.scrollTop)
    expect(await top()).toBeGreaterThan(0)
    await pickChecklist(view.page, 'Roof garden')
    await expect(by('checklist-title')).toHaveText('Roof garden')
    expect(await top()).toBe(0)
    await by('checklist-tags').getByRole('button', { name: 'Add tag' }).click()
    const field = view.page.getByRole('textbox', { name: 'Find or create a tag' })
    await expect(field).toBeFocused()
    await expect(field).toBeInViewport({ ratio: 1 })
    await by('checklist-detail').getByText('Set due').first().click()
    const day = by('checklist-detail').locator('input[type="date"]').first()
    await expect(day).toBeFocused()
    await expect(day).toBeInViewport({ ratio: 1 })
})
