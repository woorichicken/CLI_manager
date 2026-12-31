import { expect as playwrightExpect, test } from '@playwright/test'
import { CHECKLISTS_VIEW, checklistRow, pickChecklist } from './fixtures/checklists-view'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { checklistForAgent } from '../../src/renderer/src/utils/checklistForAgent'
import type { Checklist } from '../../src/shared/types'

/**
 * T2073 — the done items of a checklist can be left out of the screen, and Copy for agent is beside the title.
 * In the real Checklists tab, on this Mac's lists and on Studio's «Workshop». While a checklist is open its rows only become more.
 */

const expect = playwrightExpect.configure({ timeout: 2_500 })
const LONG = 'Everything that has to be ready before the ferry leaves, from the tickets to the neighbour who waters the ferns and the shop that keeps the negatives of the photos'
const PAGE = `
import '@r/design/tokens.css'
import { createRoot } from 'react-dom/client'
${CHECKLISTS_VIEW}
const item = (id, text, more = {}) => ({ id, text, createdAt: 1, ...more })
const list = (id, title, createdAt, items, more = {}) => ({ id, title, client: 'app', createdAt, updatedAt: 1, items, ...more })
const more = Array.from({ length: 6 }, (_, i) => list('more' + i, 'Empty ' + i, 50 + i, []))
const world = { copied: {}, calls: [], writes: [], reachable: true, own: [
    list('trip', 'Trip', 1, [
        item('map', 'Buy a map', { doneAt: 5, due: '2026-12-29' }), item('pack', 'Pack the bags'), item('car', 'Rent a car', { status: 'canceled' }),
        item('ferry', 'Book the ferry', { due: '2027-01-02' }), item('visa', 'Send the visa form', { doneAt: 6 }), item('tickets', 'Collect the tickets', { due: '2026-12-31' })
    ], { tags: ['weekend', 'boat'] }),
    list('garden', 'Garden', 2, [item('dig', 'Dig the beds'), item('sow', 'Sow basil'), item('water', 'Water the ferns')], { tags: ['home', 'spring', 'balcony', 'neighbours', 'evenings', 'watering', 'compost'] }),
    list('fair', 'Winter fair', 3, [item('stall', 'Build the stall', { doneAt: 3 }), item('lights', 'Hang the lights', { status: 'canceled' })]),
    list('stall', 'Stall', 5, [item('sign', 'Paint the sign', { doneAt: 3 }), item('bell', 'Hang the bell')]),
    list('long', '${LONG}', 4, [item('one', 'First step', { doneAt: 3 }), item('two', 'Second step')]),
    ...more
], shop: [item('chairs', 'Set out the chairs'), item('notes', 'Print the notes', { doneAt: 4 }), item('tables', 'Carry the tables')] }
const mac = () => ({ id: 'studio', name: 'Studio', hostIds: ['s'], direct: true, reachable: world.reachable, older: false, asOf: null })
const rev = (one) => JSON.stringify(one)
const listeners = { own: new Set(), theirs: new Set() }
const publish = () => { listeners.own.forEach((run) => run([...world.own])); listeners.theirs.forEach((run) => run()) }
const change = (list, id, patch) => {
    const edited = (items) => items.map((one) => one.id === id ? { ...one, ...patch } : one)
    if (list === 'shop') world.shop = edited(world.shop)
    else world.own = world.own.map((one) => one.id === list ? { ...one, items: edited(one.items) } : one)
    publish()
}
// the calendar would take the keys that are meant for the field
HTMLInputElement.prototype.showPicker = () => { throw new Error('no calendar') }
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { if (world.denied) throw new Error('Denied'); world.writes.push(text) } } })
Object.assign(window, { world, item, change, publish, api: {
    getChecklists: async () => world.own,
    onChecklists: (run) => { listeners.own.add(run); return () => listeners.own.delete(run) },
    updateChecklist: async (id, patch) => { world.calls.push([id, patch]); return true },
    updateChecklistItem: async (list, id, patch) => { world.calls.push([list, id, patch]); change(list, id, { doneAt: patch.done ? 9 : undefined }); return true },
    getSharedWork: async (kind) => ({ macs: [mac()], items: kind === 'checklist'
        ? [{ owner: 'studio', item: { id: 'shop', title: 'Workshop', project: null, createdAt: 1, createdBy: 'app', due: null, rev: 'head' } }]
        : world.shop.map((one, i) => ({ owner: 'studio', item: { ...one, text: world.copied[one.id] ?? one.text, n: i + 1, checklistId: 'shop', status: one.doneAt ? 'done' : 'planned', doneAt: one.doneAt ?? null, assignee: null, wait: null, ask: null, answer: null, due: world.dues?.[one.id] ?? null, rev: rev(one) } })) }),
    onSharedWork: (run) => { listeners.theirs.add(run); return () => listeners.theirs.delete(run) },
    onHostCatalog: () => () => {},
    getOwnerChecklist: async () => (world.held && await new Promise((done) => { world.answer = done }), { ok: true, value: { checklist: list('shop', 'Workshop', 1, world.shop), revs: { rev: 'head', headRev: 'head', itemRevs: Object.fromEntries(world.shop.map((one) => [one.id, rev(one)])) } } }),
    editOwnerChecklist: async (_mac, _list, edit) => {
        change('shop', edit.itemId, { doneAt: edit.done ? 9 : undefined })
        return { ok: true, value: { itemRev: rev(world.shop.find((one) => one.id === edit.itemId)) } }
    }
} })
document.body.style.cssText = 'margin:0;background:#121216'
createRoot(document.getElementById('root')).render(<HeaderAndTab />)
`

let view: ComponentPage
const by = (id: string) => view.page.getByTestId(id)
const hide = () => by('checklist-hide-done')
const row = (id: string) => view.page.locator(`[data-checklist-item="${id}"]`)
const texts = () => by('checklist-item-text')
const shown = (): Promise<string[]> => view.page.locator('[data-checklist-item]').evaluateAll((rows) => rows.map((one) => (one as HTMLElement).dataset.checklistItem!))
const top = async (id: string): Promise<number> => (await row(id).boundingBox())!.y
const own = (id: string): Promise<Checklist> => view.page.evaluate(`world.own.find((one) => one.id === '${id}')`)
const wide = async (width: number): Promise<void> => {
    await view.page.setViewportSize({ width, height: 800 })
    // the page takes the new size a moment later: two boxes read around it are of two widths
    await expect.poll(() => view.page.evaluate('innerWidth')).toBe(width)
    await view.page.locator('[data-checklists-page]').evaluate((el) => { el.parentElement!.style.width = '100%'; el.parentElement!.style.height = '740px' })
}
const leaveAndReturn = async (): Promise<void> => {
    await by('elsewhere').click()
    await by('checklist-chip').click()
}

const TRIP = ['map', 'pack', 'car', 'ferry', 'visa', 'tickets']
const TRIP_OPEN = ['pack', 'ferry', 'tickets']

test.describe.configure({ mode: 'default' })
test.beforeAll(async () => { view = await openComponentPage(PAGE, { appStyles: true }) })
test.afterAll(() => view?.close())
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
    await by('checklist-chip').click()
    await pickChecklist(view.page, 'Trip')
    await expect(texts()).toHaveCount(TRIP.length)
})

test('T2073 the done and canceled items are left out and shown again, and every count is still of all', async () => {
    const chip = await by('checklist-chip').textContent()
    const counts = await checklistRow(view.page, 'Trip').textContent()
    await expect(hide()).toHaveText('Hide done')
    await expect(hide()).toHaveAttribute('aria-pressed', 'false')
    await hide().click()
    expect(await shown()).toEqual(TRIP_OPEN)
    await expect(hide()).toHaveText('3 hidden')
    await expect(hide()).toHaveAttribute('aria-pressed', 'true')
    await expect(view.page.getByTitle('2 of 5 checked')).toBeVisible()
    expect(await by('checklist-chip').textContent()).toBe(chip)
    expect(await checklistRow(view.page, 'Trip').textContent()).toBe(counts)
    await hide().click()
    expect(await shown()).toEqual(TRIP)
    await expect(hide()).toHaveText('Hide done')
    expect(await view.page.evaluate('world.calls')).toEqual([])
})

test('T2073 it is remembered: after the tab was behind, for another checklist and when the window opens again', async () => {
    await hide().click()
    await leaveAndReturn()
    await expect.poll(shown).toEqual(TRIP_OPEN)
    await pickChecklist(view.page, 'Ever')
    await expect.poll(shown).toEqual(['two'])
    await view.page.reload()
    await by('checklist-chip').click()
    await pickChecklist(view.page, 'Trip')
    await expect.poll(shown).toEqual(TRIP_OPEN)
    await hide().click()
    await view.page.reload()
    await by('checklist-chip').click()
    await pickChecklist(view.page, 'Trip')
    await expect.poll(shown).toEqual(TRIP)
})

test('T2073 an item that is checked while they are hidden keeps its row, until the checklist is opened again', async () => {
    await hide().click()
    const before = [await top('ferry'), await top('tickets')]
    await row('ferry').getByRole('checkbox').click()
    await expect(row('ferry')).toHaveAttribute('data-item-done', 'true')
    await expect(row('ferry').getByTestId('checklist-item-text')).toHaveCSS('text-decoration-line', 'line-through')
    expect([await top('ferry'), await top('tickets')]).toEqual(before)
    await expect(hide()).toHaveText('3 hidden')
    // unchecked and checked again it is still that row
    await row('ferry').getByRole('checkbox').click()
    await expect(row('ferry')).toHaveAttribute('data-item-done', 'false')
    await row('ferry').getByRole('checkbox').click()
    await expect(row('ferry')).toHaveAttribute('data-item-done', 'true')
    expect(await shown()).toEqual(TRIP_OPEN)

    await pickChecklist(view.page, 'Garden')
    await pickChecklist(view.page, 'Trip')
    await expect.poll(shown).toEqual(['pack', 'tickets'])
    await expect(hide()).toHaveText('4 hidden')
})

test('T2073 the button is always there: checking and unchecking move no row, at any width, and it says how many are hidden', async () => {
    await hide().click()
    await pickChecklist(view.page, 'Garden')
    await expect(texts()).toHaveCount(3)
    await expect(hide()).toHaveText('0 hidden')
    await expect(hide()).toHaveAttribute('aria-pressed', 'true')
    for (const width of [560, 640, 700, 760, 880, 1000, 1200]) {
        await wide(width)
        const before = [await top('dig'), await top('sow')]
        for (const done of ['true', 'false']) {
            await row('dig').getByRole('checkbox').click()
            await expect(row('dig')).toHaveAttribute('data-item-done', done)
            expect([await top('dig'), await top('sow')], `at ${width}`).toEqual(before)
        }
    }
    // what was checked since goes when it is turned off and on again
    await row('dig').getByRole('checkbox').click()
    await expect(row('dig')).toHaveAttribute('data-item-done', 'true')
    await hide().click()
    await expect(hide()).toHaveText('Hide done')
    await expect(hide()).toHaveAttribute('aria-pressed', 'false')
    expect(await shown()).toEqual(['dig', 'sow', 'water'])
    await hide().click()
    await expect(hide()).toHaveText('1 hidden')
    expect(await shown()).toEqual(['sow', 'water'])
})

test('T2073 a checklist with nothing left says so', async () => {
    await hide().click()
    await pickChecklist(view.page, 'Empty 0')
    await expect(by('checklist-items')).toHaveText('No items yet — add one below.')
    await by('checklist-list').getByRole('button', { name: /^Done/ }).click()
    await pickChecklist(view.page, 'Winter fair')
    await expect(by('checklist-items')).toHaveText('Everything here is hidden.')
    await expect(hide()).toHaveText('2 hidden')
    await hide().click()
    await expect(by('checklist-all-hidden')).toHaveCount(0)
    expect(await shown()).toEqual(['stall', 'lights'])
})

test('T2073 Copy for agent is beside the title and copies the hidden items too, with their numbers', async () => {
    await hide().click()
    const copy = by('checklist-copy-agent')
    const [button, title, tags] = [await copy.boundingBox(), await by('checklist-title').boundingBox(), await by('checklist-tags').boundingBox()]
    expect(button!.x).toBeGreaterThanOrEqual(title!.x + title!.width)
    expect(button!.y + button!.height).toBeLessThanOrEqual(tags!.y)
    await copy.click()
    await expect(copy).toHaveText('Copied')
    const whole = checklistForAgent(await own('trip'))
    expect(await view.page.evaluate('world.writes')).toEqual([whole])
    expect(whole).toContain('1. [x] Buy a map')
    await expect(copy).toHaveText('Copy for agent')
    await view.page.evaluate('world.denied = true')
    await copy.click()
    await expect(copy).toHaveText('Could not copy')
})

test('T2073 a range takes only what is on screen, and hiding takes a hidden item out of the selection', async () => {
    const select = (id: string, modifiers: Array<'Shift' | 'ControlOrMeta'>): Promise<void> => row(id).getByTestId('checklist-item-text').click({ modifiers })
    await select('visa', ['ControlOrMeta'])
    await select('pack', ['ControlOrMeta'])
    await expect(view.page.getByText('2 selected')).toBeVisible()
    await hide().click()
    await expect(view.page.getByText('1 selected')).toBeVisible()
    await select('tickets', ['Shift'])
    await expect(view.page.getByText('3 selected')).toBeVisible()
    await hide().click()
    const picked = await view.page.locator('[data-checklist-item]:has([aria-pressed="true"])').evaluateAll((rows) => rows.map((one) => (one as HTMLElement).dataset.checklistItem))
    expect(picked).toEqual(TRIP_OPEN)
})

test('T2073 the order by deadline and the hidden items go together', async () => {
    await by('checklist-order-due').click()
    await expect.poll(shown).toEqual(['tickets', 'ferry', 'pack', 'map', 'car', 'visa'])
    await hide().click()
    expect(await shown()).toEqual(['tickets', 'ferry', 'pack'])
    await row('tickets').getByRole('checkbox').click()
    await expect(row('tickets')).toHaveAttribute('data-item-done', 'true')
    expect(await shown()).toEqual(['tickets', 'ferry', 'pack'])
    await hide().hover()
    await expect.poll(shown).toEqual(['ferry', 'pack', 'tickets'])
    await by('checklist-order-list').click()
    await expect.poll(shown).toEqual(TRIP_OPEN)
})

for (const byDeadline of [false, true]) {
    test(`T2073 a hidden item that is opened again elsewhere waits until the pointer left the list, and comes to its place${byDeadline ? ', by deadline' : ''}`, async () => {
        if (byDeadline) await by('checklist-order-due').click()
        await hide().click()
        const [first, second, third] = byDeadline ? ['tickets', 'ferry', 'pack'] : TRIP_OPEN
        await expect.poll(shown).toEqual([first, second, third])
        const items = (change: string): Promise<unknown> => view.page.evaluate(`world.own = world.own.map((one) => one.id === 'trip' ? { ...one, items: one.items${change} } : one); publish()`)
        const box = (await row(third).getByRole('checkbox').boundingBox())!
        await view.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await view.page.evaluate("change('trip', 'map', { doneAt: undefined })")
        await items(`.filter((it) => it.id !== '${second}')`)
        await expect.poll(shown).toEqual([first, third])
        await expect(hide()).toHaveText('3 hidden')
        await view.page.mouse.down()
        await view.page.mouse.up()
        await view.page.waitForTimeout(600)
        expect(await view.page.evaluate('world.calls')).toEqual([])
        expect(await shown()).toEqual([first, third])
        // a new one comes at once
        await items(".concat({ id: 'late', text: 'Late one', createdAt: 9 })")
        await expect.poll(shown).toEqual([first, third, 'late'])
        await hide().hover()
        await expect.poll(shown).toEqual(byDeadline ? ['map', 'tickets', 'pack', 'late'] : ['map', 'pack', 'tickets', 'late'])
        await expect(hide()).toHaveText('2 hidden')
    })
}

for (const byDeadline of [false, true]) {
    test(`T2073 a waiting item does not come under the pointer when the order is changed with the keyboard, ${byDeadline ? 'from' : 'to'} the one by deadline`, async () => {
        if (byDeadline) await by('checklist-order-due').click()
        await hide().click()
        await expect(texts()).toHaveCount(3)
        const box = (await row('pack').getByRole('checkbox').boundingBox())!
        await view.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await view.page.evaluate("change('trip', 'map', { doneAt: undefined })")
        await by(byDeadline ? 'checklist-order-list' : 'checklist-order-due').focus()
        await view.page.keyboard.press('Space')
        await expect(by(byDeadline ? 'checklist-order-list' : 'checklist-order-due')).toHaveAttribute('aria-pressed', 'true')
        await view.page.waitForTimeout(600)
        expect((await shown()).sort()).toEqual([...TRIP_OPEN].sort())
        await expect(hide()).toHaveText('3 hidden')
        await hide().hover()
        await expect.poll(shown).toEqual(byDeadline ? ['map', 'pack', 'ferry', 'tickets'] : ['map', 'tickets', 'ferry', 'pack'])
    })
}

test('T2073 the order that is asked for with the keyboard comes at once, also with the pointer in the list', async () => {
    await row('pack').hover()
    await by('checklist-order-due').focus()
    await view.page.keyboard.press('Space')
    await expect.poll(shown, { timeout: 500 }).toEqual(['tickets', 'ferry', 'pack', 'map', 'car', 'visa'])
    await by('checklist-order-list').focus()
    await view.page.keyboard.press('Space')
    await expect.poll(shown, { timeout: 500 }).toEqual(TRIP)
})

for (const again of ['{ doneAt: 9 }', "{ status: 'canceled' }"]) {
    test(`T2073 an item that is opened and closed again before it was shown stays hidden: ${again}`, async () => {
        await hide().click()
        await row('pack').hover()
        await view.page.evaluate("change('trip', 'map', { doneAt: undefined })")
        await expect(view.page.getByTitle('1 of 5 checked')).toBeVisible()
        await view.page.evaluate(`change('trip', 'map', ${again})`)
        await expect(view.page.getByTitle(again.includes('doneAt') ? '2 of 5 checked' : '1 of 4 checked')).toBeVisible()
        await hide().hover()
        await view.page.waitForTimeout(600)
        expect(await shown()).toEqual(TRIP_OPEN)
        await expect(hide()).toHaveText('3 hidden')
    })
}

test('T2073 with every item hidden the words stay true while one that is open waits', async () => {
    await hide().click()
    await by('checklist-list').getByRole('button', { name: /^Done/ }).click()
    await pickChecklist(view.page, 'Winter fair')
    await by('checklist-all-hidden').hover()
    await view.page.evaluate("change('fair', 'stall', { doneAt: undefined })")
    await expect(view.page.getByTitle('0 of 1 checked')).toBeVisible()
    await expect(by('checklist-items')).toHaveText('Everything here is hidden.')
    await expect(hide()).toHaveText('2 hidden')
    await hide().hover()
    await expect.poll(shown).toEqual(['stall'])
    await expect(by('checklist-all-hidden')).toHaveCount(0)
})

test('T2073 tags that come from elsewhere take the whole row: at 560 the items stay where they were', async () => {
    await wide(560)
    const tags = view.page.getByRole('button', { name: /^Remove #/ })
    const tag = (names: string[]): Promise<unknown> => view.page.evaluate(`world.own = world.own.map((one) => one.id === 'trip' ? { ...one, tags: ${JSON.stringify(names)} } : one); publish()`)
    await tag([])
    await expect(tags).toHaveCount(0)
    const before = await top('map')
    await tag(['event', 'weekend'])
    await expect(tags).toHaveCount(2)
    expect(await top('map')).toBe(before)
})

test('T2073 Hide done and Delete can be pressed in a small tab too, in one row', async () => {
    await pickChecklist(view.page, 'Ever')
    await view.page.locator('[data-checklists-page]').evaluate((el) => { Object.assign(el.parentElement!.style, { position: 'fixed', inset: '0', width: '100%', height: '100vh' }) })
    for (const [width, height] of [[300, 400], [460, 600]]) {
        await view.page.setViewportSize({ width, height })
        await expect(by('checklist-panel')).toHaveAttribute('data-stacked', 'true')
        const [left, right] = [await hide().boundingBox(), await by('checklist-delete').boundingBox()]
        expect(left!.y, `at ${width}`).toBe(right!.y)
        for (const box of [left!, right!]) expect(box.y + box.height, `at ${width}`).toBeLessThanOrEqual(height)
        await hide().click({ timeout: 1500 })
        await expect(hide()).toHaveText('1 hidden')
        await hide().click({ timeout: 1500 })
        await by('checklist-delete').click({ timeout: 1500 })
        await expect(by('checklist-delete')).toHaveText('Click again to delete')
        await expect(by('checklist-delete')).toHaveText('Delete', { timeout: 4000 })
    }
    await view.page.setViewportSize({ width: 1200, height: 800 })
})

test('T2073 while something is searched for every item is shown, and none goes when the words are taken out', async () => {
    await hide().click()
    await by('checklist-find').fill('visa')
    await expect(checklistRow(view.page, 'Trip')).toContainText('Send the visa form')
    await expect.poll(shown).toEqual(TRIP)
    await by('checklist-find').fill('')
    await expect(checklistRow(view.page, 'Garden')).toBeVisible()
    expect(await shown()).toEqual(TRIP)
    await pickChecklist(view.page, 'Garden')
    await pickChecklist(view.page, 'Trip')
    await expect.poll(shown).toEqual(TRIP_OPEN)
})

test('T2073 a deadline that is being written in a found item stays when the search no longer names it', async () => {
    await hide().click()
    await by('checklist-find').fill('visa')
    await row('visa').hover()
    await row('visa').getByTestId('checklist-item-set-due').click()
    const day = by('checklist-item-due-input')
    await expect(day).toBeFocused()
    await view.page.keyboard.type('0105')
    await view.page.evaluate("world.own = world.own.map((one) => one.id === 'trip' ? { ...one, title: 'Trip and visa' } : one); publish()")
    await expect(by('checklist-title')).toHaveText('Trip and visa')
    await expect(day).toBeFocused()
    await view.page.keyboard.type('2027')
    await expect(day).toHaveValue('2027-01-05')
    expect(await shown()).toEqual(TRIP)
})

test('T2073 the button turns it off again also while something is searched for', async () => {
    await by('checklist-find').fill('paint')
    await pickChecklist(view.page, 'Stall')
    await expect(texts()).toHaveCount(2)
    await hide().click()
    await expect(hide()).toHaveAttribute('aria-pressed', 'true')
    await hide().click()
    await expect(hide()).toHaveAttribute('aria-pressed', 'false')
    await by('checklist-find').fill('')
    await expect(checklistRow(view.page, 'Garden')).toBeVisible()
    expect(await shown()).toEqual(['sign', 'bell'])
})

test('T2073 the keyboard stays on the button when the last done item is opened again elsewhere', async () => {
    await pickChecklist(view.page, 'Stall')
    await expect(texts()).toHaveCount(2)
    await hide().focus()
    await view.page.keyboard.press('Space')
    await expect(hide()).toHaveText('1 hidden')
    await view.page.evaluate("change('stall', 'sign', { doneAt: undefined })")
    await expect.poll(shown).toEqual(['sign', 'bell'])
    await expect(hide()).toHaveText('0 hidden')
    await expect(hide()).toBeFocused()
})

test('T2073 on another Mac: what is checked here or there keeps its row, and hiding works while it cannot be reached', async () => {
    await pickChecklist(view.page, 'Workshop')
    await expect(texts()).toHaveCount(3)
    await hide().click()
    expect(await shown()).toEqual(['chairs', 'tables'])
    await row('chairs').getByRole('checkbox').click()
    await expect(row('chairs')).toHaveAttribute('data-item-done', 'true')
    await view.page.evaluate("change('shop', 'tables', { doneAt: 7 })")
    await expect(row('tables')).toHaveAttribute('data-item-done', 'true')
    expect(await shown()).toEqual(['chairs', 'tables'])
    await expect(hide()).toHaveText('1 hidden')
    await view.page.evaluate('world.reachable = false; publish()')
    await expect(row('chairs').getByRole('checkbox')).toBeDisabled()
    await hide().click()
    expect(await shown()).toEqual(['chairs', 'notes', 'tables'])
    await hide().click()
    await expect(by('checklist-all-hidden')).toBeVisible()
})

test('T2073 on another Mac: a checked item that its copy lacks for a while is shown again when it is back', async () => {
    await view.page.evaluate('world.reachable = false; publish()')
    await pickChecklist(view.page, 'Workshop')
    await hide().click()
    await expect.poll(shown).toEqual(['chairs', 'tables'])
    await view.page.evaluate("change('shop', 'chairs', { doneAt: 7 })")
    await expect(row('chairs')).toHaveAttribute('data-item-done', 'true')
    await view.page.evaluate("world.whole = world.shop; world.shop = world.shop.filter((one) => one.id === 'tables'); publish()")
    await expect.poll(shown).toEqual(['tables'])
    await view.page.evaluate('world.shop = world.whole; publish()')
    await expect.poll(shown).toEqual(['chairs', 'tables'])
    await expect(hide()).toHaveText('1 hidden')
})

test('T2073 on another Mac: a done item that comes back to the list by deadline is behind a new open one', async () => {
    await view.page.evaluate("world.reachable = false; world.shop = [item('a', 'First', { doneAt: 3 }), item('b', 'Second')]; publish()")
    await pickChecklist(view.page, 'Workshop')
    await view.page.evaluate("world.dues = { b: '2027-01-05' }; publish()")
    await by('checklist-order-due').click()
    await expect.poll(shown).toEqual(['b', 'a'])
    await row('b').hover()
    await view.page.evaluate("world.shop = world.shop.filter((one) => one.id === 'b'); publish()")
    await expect.poll(shown).toEqual(['b'])
    await view.page.evaluate("world.shop = [item('a', 'First', { doneAt: 3 }), item('b', 'Second'), item('c', 'Third')]; publish()")
    await expect(row('c')).toBeVisible()
    expect(await shown()).toEqual(['b', 'c', 'a'])
})

test('T2073 on another Mac: an item found in the masked copy stays when the original comes', async () => {
    await hide().click()
    await view.page.evaluate("world.held = true; world.copied = { notes: 'Print the [REDACTED]' }; publish()")
    await by('checklist-find').fill('print the')
    await pickChecklist(view.page, 'Workshop')
    await expect(row('notes')).toContainText('[REDACTED]')
    await view.page.evaluate('world.held = false; world.answer()')
    await expect(row('notes')).toContainText('Print the notes')
    await expect(checklistRow(view.page, 'Workshop')).toContainText('[REDACTED]')
    expect(await shown()).toEqual(['chairs', 'notes', 'tables'])
})

test('T2073 a long title is one line beside the button, and every button can be pressed at any width', async () => {
    await pickChecklist(view.page, 'Ever')
    const title = by('checklist-title')
    await expect(title).toHaveText(LONG)
    await expect(title).toHaveAttribute('title', new RegExp(`^${LONG}`))
    for (const width of [400, 560, 700, 1200]) {
        await wide(width)
        // read at once, and again until the tab has laid itself out for the new width
        await expect.poll(() => view.page.evaluate(() => {
            const find = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
            const [name, copy] = [find('checklist-title').getBoundingClientRect(), find('checklist-copy-agent').getBoundingClientRect()]
            const pressable = ['checklist-copy-agent', 'checklist-hide-done', 'checklist-delete'].filter((id) => {
                const { left, right, top, bottom } = find(id).getBoundingClientRect()
                return find(id).scrollWidth <= find(id).clientWidth + 1 && [[left + 3, top + 3], [right - 3, bottom - 3]].every(([x, y]) => find(id).contains(document.elementFromPoint(x, y)))
            })
            return { oneLine: name.height <= 28, apart: name.right <= copy.left, pressable }
        }), `at ${width}`).toEqual({ oneLine: true, apart: true, pressable: ['checklist-copy-agent', 'checklist-hide-done', 'checklist-delete'] })
    }
})

test('T2073 a long title keeps 120 px (108 in the smallest tab): in a narrow column Copy for agent is its picture only, with its name', async () => {
    await pickChecklist(view.page, 'Ever')
    const copy = view.page.getByRole('button', { name: 'Copy for agent', exact: true })
    const forms: Array<[number, boolean]> = []
    for (const width of [300, 360, 400, 460, 541, 560, 600, 640, 700, 900]) {
        await wide(width)
        await view.page.waitForTimeout(100)
        await expect.poll(async () => (await by('checklist-title').boundingBox())!.width, `title at ${width}`).toBeGreaterThanOrEqual(width === 300 ? 107.5 : 119.5)
        forms.push([width, (await copy.boundingBox())!.width === 28])
    }
    expect(forms.filter(([, picture]) => picture).map(([width]) => width)).toEqual(expect.arrayContaining([300, 541]))
    expect(forms.filter(([, picture]) => !picture).map(([width]) => width)).toEqual(expect.arrayContaining([460, 900]))
    await wide(541)
    await copy.click()
    await expect(by('checklist-copy-agent').getByRole('status')).toHaveText('Copied')
    expect((await by('checklist-copy-agent').boundingBox())!.width).toBe(28)
})

test('T2073 renaming a long title moves nothing under it, and a box that is pressed meanwhile is checked', async () => {
    await pickChecklist(view.page, 'Ever')
    for (const width of [644, 880]) {
        await wide(width)
        const box = row('two').getByRole('checkbox')
        const before = await top('two')
        const done = await row('two').getAttribute('data-item-done')
        await by('checklist-title').dblclick()
        await expect(by('checklist-title-input')).toBeFocused()
        expect(await top('two'), `while it is renamed at ${width}`).toBe(before)
        const { x, y, width: w, height } = (await box.boundingBox())!
        await view.page.mouse.click(x + w / 2, y + height / 2)
        await expect(by('checklist-title-input')).toHaveCount(0)
        await expect(row('two')).toHaveAttribute('data-item-done', done === 'true' ? 'false' : 'true')
        expect(await top('two'), `after it at ${width}`).toBe(before)
    }
})

test('T2073 the keyboard: Space presses it, and → from it goes to the next checklist as from the button beside it', async () => {
    const next = async (): Promise<string> => {
        await view.page.keyboard.press('ArrowRight')
        await expect(by('checklist-title')).toHaveText('Garden')
        return view.page.evaluate(() => document.activeElement!.getAttribute('data-testid') ?? document.activeElement!.tagName)
    }
    // the tab looks for a place for the keyboard 50 ms after it opens
    await view.page.waitForTimeout(150)
    await view.page.getByRole('button', { name: 'Add tag' }).focus()
    const beside = await next()
    await pickChecklist(view.page, 'Trip')
    await hide().focus()
    await view.page.keyboard.press('Space')
    await expect(hide()).toHaveText('3 hidden')
    await expect(hide()).toBeFocused()
    expect(await next()).toBe(beside)
    expect(beside).toBe('checklist-items')
})
