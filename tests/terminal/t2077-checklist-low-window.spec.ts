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
const world = { reachable: true, tags: ['wood', 'tools'], title: 'Workshop', rev: 'head', refusal: 'It was changed on Studio meanwhile. What it says now is shown — look, then try again.', changed: () => listeners.forEach((run) => run()) }
const listeners = new Set()
Object.assign(window, { world, api: {
    getChecklists: async () => own, onChecklists: () => () => {}, onHostCatalog: () => () => {},
    getSharedWork: async (kind) => ({ macs: [{ id: 'studio', name: 'Studio', hostIds: ['s'], direct: true, reachable: world.reachable, older: false, asOf: null }], items: kind === 'checklist'
        ? [{ owner: 'studio', item: { id: 'shop', title: world.title, tags: world.tags, project: null, createdAt: 6, createdBy: 'app', due: null, rev: world.rev } }]
        : steps.map((text, i) => ({ owner: 'studio', item: { id: 'c' + i, text, n: i + 1, checklistId: 'shop', status: 'planned', doneAt: null, assignee: null, wait: null, ask: null, answer: null, due: null, rev: 'r' } })) }),
    onSharedWork: (run) => { listeners.add(run); return () => listeners.delete(run) },
    getOwnerChecklist: async () => {
        const whole = list('shop', world.title, 6, world.tags)
        return { ok: true, value: { checklist: { ...whole, items: whole.items.map((item, i) => ({ ...item, id: 'c' + i })) }, revs: { rev: world.rev, headRev: world.rev, itemRevs: Object.fromEntries(steps.map((_, i) => ['c' + i, 'r'])) } } }
    },
    addChecklistItem: async () => false,
    editOwnerChecklist: async () => ({ ok: false, changed: true, message: world.refusal })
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

/** How much of the notice is on screen, line for line, with what holds it scrolled to its start, half way and to its end. */
const noticeSeen = (heights: number[]): Promise<{ width: number; height: number; all: number; seen: number[]; field: boolean; items: number }[]> => view.page.evaluate((heightsGiven) => {
    const detail = document.querySelector<HTMLElement>('[data-testid="checklist-detail"]')!
    const find = (id: string): HTMLElement | null => detail.querySelector<HTMLElement>(`[data-testid="checklist-${id}"]`)
    const notice = find('owner-problem')!
    const scroller = find('scroller')
    const looks = []
    for (const height of heightsGiven) {
        for (let width = 160; width <= 900; width += width < 400 ? 2 : 20) {
            detail.style.cssText = `flex: none; width: ${width}px; height: ${height}px`
            const room = detail.getBoundingClientRect()
            const all = notice.offsetHeight - parseFloat(getComputedStyle(notice).paddingBottom)
            const seen = [0, 0.5, 1].map((part) => {
                if (scroller) scroller.scrollTop = part * scroller.scrollHeight
                const { left, top } = notice.getBoundingClientRect()
                let lines = 0
                for (let y = top + 0.5; y < top + all; y++) if (y > room.top && y < room.bottom && notice.contains(document.elementFromPoint(left + 20, y))) lines++
                return lines
            })
            const list = find('items')!.getBoundingClientRect()
            const add = find('add-input')?.closest('form')
            const at = add?.getBoundingClientRect()
            const bar = detail.querySelector('[role="toolbar"]')?.parentElement!.getBoundingClientRect()
            const end = Math.min(list.bottom, bar?.top ?? room.bottom, at?.top ?? room.bottom, room.bottom)
            looks.push({ width, height, all, seen, field: !at || (at.bottom <= room.bottom && add!.contains(document.elementFromPoint(at.left + 20, at.bottom - 2))), items: Math.max(0, end - Math.max(list.top, scroller ? notice.getBoundingClientRect().bottom : list.top)) })
            if (scroller) scroller.scrollTop = 0
        }
    }
    detail.style.cssText = ''
    return looks
}, heights)

const REFUSED = {
    'an item that did not go in': async () => {
        await pickChecklist(view.page, 'Winter fair')
        await by('checklist-add-input').fill('Bring the ropes')
        await by('checklist-add-input').press('Enter')
    },
    'an item another Mac refused': async () => {
        await pickChecklist(view.page, 'Workshop')
        await by('checklist-add-input').fill('Bring the ropes')
        await by('checklist-add-input').press('Enter')
    },
    'a Mac that cannot be reached': async () => {
        await pickChecklist(view.page, 'Workshop')
        await expect(by('checklist-title')).toHaveText('Workshop')
        await view.page.evaluate('world.reachable = false; world.changed()')
    },
    'a refused deadline': async () => {
        await pickChecklist(view.page, 'Workshop')
        await by('checklist-detail').getByText('Set due').first().click()
        await by('checklist-detail').locator('input[type="date"]').first().fill('2027-03-04')
        await view.page.keyboard.press('Enter')
    },
    'a refused deadline of an item': async () => {
        await pickChecklist(view.page, 'Workshop')
        const row = view.page.locator('[data-checklist-item="c2"]')
        await row.hover()
        await row.getByRole('button', { name: /due|deadline/i }).first().click()
        await row.locator('input[type="date"]').fill('2027-03-04')
        await view.page.keyboard.press('Enter')
    }
}
for (const [what, refuse] of Object.entries(REFUSED)) {
    for (const chosen of [0, 2]) test(`T2077 narrow and low, the notice is on screen wherever it is scrolled to: ${what}${chosen ? ', two items chosen' : ''}`, async () => {
        await refuse()
        for (let i = 0; i < chosen; i++) await by('checklist-item-text').nth(i).click({ modifiers: ['ControlOrMeta'] })
        await expect(by('checklist-detail').getByRole('toolbar')).toHaveCount(chosen ? 1 : 0)
        await expect(by('checklist-owner-problem')).toBeVisible()
        const looks = await noticeSeen([200, 215, 250, 300, 350, 420, 640])
        if (process.env.T2077_LOW) fs.appendFileSync(process.env.T2077_LOW, looks.map((look) => ['notice', `${what} ${chosen}`, look.height, look.width, look.all, look.seen.join(','), look.field, look.items.toFixed(0)].join('\t')).join('\n') + '\n')
        const wrong = looks.flatMap(({ width, height, all, seen, field, items }) => [
            ...(seen.some((lines) => lines < all) ? [`${seen} of ${all} px seen`] : []), ...(field ? [] : ['«Add an item…» is not whole']), ...(items < 20 ? [`${items} px left for the items at the end`] : [])
        ].map((fault) => `${width} by ${height}: ${fault}`))
        expect(wrong.length, wrong.slice(0, 12).join('\n')).toBe(0)
        if (what.startsWith('an item')) await expect(by('checklist-add-input')).toHaveValue('Bring the ropes')
    })
}

/** The rows that can be read, and where the first of them stands. */
const rowsSeen = (): Promise<{ rows: string[]; top: number }> => view.page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-checklist-item]')).filter((row) => {
        const { left, width, top } = row.getBoundingClientRect()
        return row.contains(document.elementFromPoint(left + width / 2, top + 10))
    })
    return { rows: rows.map((row) => row.dataset.checklistItem!), top: rows[0]?.getBoundingClientRect().top ?? NaN }
})
const sized = (width: number, height: number): Promise<void> => by('checklist-detail').evaluate((el, [w, h]) => { el.style.cssText = `flex: none; width: ${w}px; height: ${h}px` }, [width, height])
const toTheEnd = (): Promise<void> => view.page.evaluate(() => {
    for (const id of ['scroller', 'items']) document.querySelector(`[data-testid="checklist-${id}"]`)?.scrollTo(0, 9999)
})

test('T2077 scrolled to the end, Delete in the menu of its row brings «Click again» into view, a notice there or not', async () => {
    await pickChecklist(view.page, 'Winter fair')
    for (const refused of [false, true]) {
        if (refused) await REFUSED['an item that did not go in']()
        for (const [width, height] of [[166, 212], [206, 212], [446, 200]]) {
            await expect(by('checklist-owner-problem')).toHaveCount(refused ? 1 : 0)
            await sized(width, height)
            await toTheEnd()
            await view.page.getByTestId('checklist-row').filter({ hasText: 'Winter fair' }).click({ button: 'right' })
            await view.page.getByRole('menuitem', { name: 'Delete' }).click()
            await expect(by('checklist-delete')).toHaveAttribute('data-state', 'confirm')
            expect(await by('checklist-delete').evaluate((el) => {
                const { left, top, bottom } = el.getBoundingClientRect()
                return [top + 2, bottom - 2].every((y) => el.contains(document.elementFromPoint(left + 10, y)))
            }), `${width} by ${height}, ${refused ? 'with' : 'without'} a notice`).toBe(true)
            await view.page.keyboard.press('Tab')
        }
    }
})

test('T2077 scrolled to the end, the item that is read stays on screen when the other Mac changes the title or the tags, and when the window grows', async () => {
    for (const [width, height] of [[206, 212], [286, 215], [446, 250]]) {
        await pickChecklist(view.page, 'Roof garden')
        await pickChecklist(view.page, 'Workshop')
        await expect(by('checklist-title')).toHaveText(/Workshop/)
        await sized(width, height)
        await toTheEnd()
        const before = await rowsSeen()
        const last = before.rows.at(-1)!
        for (const [what, change] of [
            ['the title', "world.title = 'Workshop of the winter fair and of the garden'; world.rev = 'title'; world.changed()"],
            ['the tags', "world.tags = ['wood', 'tools', 'evenings', 'neighbours']; world.rev = 'tags'; world.changed()"]
        ]) {
            await view.page.evaluate(change)
            await expect(what === 'the title' ? by('checklist-title') : by('checklist-tags')).toContainText(what === 'the title' ? 'garden' : 'evenings')
            await expect.poll(async () => (await rowsSeen()).rows.length, `${what} at ${width} by ${height}`).toBeGreaterThan(0)
            const now = await rowsSeen()
            expect(before.rows, `${what} at ${width} by ${height}`).toContain(now.rows[0])
        }
        await sized(width, height + 60)
        expect((await rowsSeen()).rows, `higher, ${width} by ${height}`).toContain(last)
        await view.page.evaluate("world.title = 'Workshop'; world.tags = ['wood', 'tools']; world.rev = 'head'; world.changed()")
    }
})
