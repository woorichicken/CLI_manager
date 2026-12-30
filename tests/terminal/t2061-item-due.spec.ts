import { expect as playwrightExpect, test } from '@playwright/test'
import { join } from 'node:path'
import { CHECKLISTS_VIEW, pickChecklist } from './fixtures/checklists-view'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2061 — deadlines on the items of a checklist, in the real Checklists tab: set, changed and cleared from the row with the
 * mouse and the keyboard, on this Mac's «Trip» and on Studio's «Workshop»; and the list by deadline, which moves a row only
 * after the person left the list. `world.sent` is what the tab asked for. T2061_SHOTS=<dir> (+ T2061_LABEL) keeps pictures.
 */

const expect = playwrightExpect.configure({ timeout: 2_500 })
const NOON = '2026-12-30T12:00:20'
const PAGE = `
import '@r/design/tokens.css'
import { createRoot } from 'react-dom/client'
${CHECKLISTS_VIEW}
const RealDate = Date
const from = RealDate.parse(localStorage.getItem('test-clock') ?? '${NOON}') - RealDate.now()
window.Date = class extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(RealDate.now() + from) }
    static now() { return RealDate.now() + from }
} as DateConstructor
// the calendar would take the keys that are meant for the field
HTMLInputElement.prototype.showPicker = () => { throw new Error('no calendar') }
const item = (id, text, due, more = {}) => ({ id, text, createdAt: 1, ...(due ? { due } : {}), ...more })
const world = { sent: [], copied: {}, removed: [], delay: 0, supported: true, lists: {
    trip: [
        item('pack', 'Pack the bags'),
        item('ferry', 'Book the ferry', '2027-01-02 02:00'),
        item('photos', 'Print the photos for the album, the large ones on matte paper and the small ones for the two frames in the hall, and leave the negatives with the shop on the corner', '2026-12-30 18:00'),
        item('tickets', 'Collect the tickets', '2026-12-30 09:00'),
        item('visa', 'Send the visa form', '2026-12-28'),
        item('garden', 'Ask the neighbour to water the garden', '2027-02-11'),
        item('map', 'Buy a map', '2026-12-29', { doneAt: 5 }),
        item('museum', 'Museum opening hours', '2026-12-31', { status: 'waiting', wait: 'their answer' })
    ],
    shop: [item('chairs', 'Set out the chairs'), item('notes', 'Print the notes', '2027-01-05')]
} }
const mac = { id: 'studio', name: 'Studio', hostIds: [], direct: true, reachable: true, older: false, asOf: null }
const own = () => [{ id: 'trip', title: 'Trip', client: 'app', createdAt: 2, updatedAt: 1, items: world.lists.trip }, { id: 'garden-list', title: 'Garden', client: 'app', createdAt: 1, updatedAt: 1, items: [item('dig', 'Dig the beds')] }]
const rev = (one) => 'rev ' + JSON.stringify(one)
const revs = () => Object.fromEntries(world.lists.shop.map((one) => [one.id, rev(one)]))
const listeners = { own: new Set(), theirs: new Set() }
const publish = () => { listeners.own.forEach((run) => run(own())); listeners.theirs.forEach((run) => run()) }
const change = (list, id, patch) => {
    world.lists[list] = world.lists[list].map((one) => { if (one.id !== id) return one; const next = { ...one, ...patch }; if (!next.due) delete next.due; return next })
    publish()
}
const wait = () => new Promise((done) => setTimeout(done, world.delay))
Object.assign(window, { world, change, api: {
    getChecklists: async () => own(),
    onChecklists: (run) => { listeners.own.add(run); return () => listeners.own.delete(run) },
    updateChecklistItem: async (_list, id, patch) => { change('trip', id, { doneAt: patch.done ? 9 : undefined }); return true },
    removeChecklistItem: async (_list, id) => { world.removed.push(id); world.lists.trip = world.lists.trip.filter((one) => one.id !== id); publish(); return true },
    setChecklistItemWork: async (_list, id, { due, dueSeen }) => {
        const now = world.lists.trip.find((one) => one.id === id).due ?? null
        if (dueSeen === undefined) throw new Error('sent without the deadline it was made from')
        if (now !== dueSeen && now !== due) return { ok: false, changed: true, message: 'Its deadline was changed meanwhile.' }
        world.sent.push([id, due])
        change('trip', id, { due })
        return { ok: true }
    },
    getSharedWork: async (kind) => ({ macs: [{ ...mac, name: world.macName ?? mac.name }], items: kind === 'checklist'
        ? [{ owner: 'studio', item: { id: 'shop', title: 'Workshop', project: null, createdAt: 1, createdBy: 'app', due: null, rev: 'head' } }]
        : world.lists.shop.map((one, i) => ({ owner: 'studio', item: { ...one, n: i + 1, checklistId: 'shop', status: 'planned', doneAt: null, assignee: null, wait: null, ask: null, answer: null, due: world.copied[one.id] ?? one.due ?? null, rev: rev(one) } })) }),
    onSharedWork: (run) => { listeners.theirs.add(run); return () => listeners.theirs.delete(run) },
    onHostCatalog: () => () => {},
    getOwnerChecklist: async () => ({ ok: true, value: { ...(world.supported ? {} : { duesUnknown: true }), checklist: { id: 'shop', title: 'Workshop', client: 'app', createdAt: 1, updatedAt: 1, items: world.lists.shop.map((one) => world.supported && !world.cleared ? one : { ...one, due: undefined }) }, revs: { rev: 'head', headRev: 'head', itemRevs: revs() } } }),
    editOwnerChecklist: async (_mac, _list, edit, seen) => {
        if (edit.due === undefined) {
            if (seen !== revs()[edit.itemId]) return { ok: false, changed: true, message: 'It was changed on Studio meanwhile.' }
            change('shop', edit.itemId, { text: edit.text ?? world.lists.shop.find((one) => one.id === edit.itemId).text })
            return { ok: true, value: { itemRev: revs()[edit.itemId] } }
        }
        world.sent.push([edit.itemId, edit.due])
        await wait()
        if (!world.supported) return { ok: false, message: 'Update CLI Manager on the other Mac to give checklist items a deadline. Nothing was changed.' }
        if (seen !== revs()[edit.itemId]) return { ok: false, changed: true, message: 'It was changed on Studio meanwhile.' }
        change('shop', edit.itemId, { due: edit.due })
        return { ok: true, value: { itemRev: revs()[edit.itemId] } }
    }
} })
document.body.style.cssText = 'margin:0;background:#121216'
createRoot(document.getElementById('root')).render(<HeaderAndTab />)
`

type World = { sent: Array<[string, string | null]>; removed: string[]; lists: Record<string, Array<{ id: string; due?: string }>> }
/** Longer than the field waits before it saves. */
const SAVED_MS = 800
/** Long enough to look at the list and press again. */
const LOOKED_MS = 2_000

let view: ComponentPage
const by = (id: string) => view.page.getByTestId(id)
const row = (id: string) => view.page.locator(`[data-checklist-item="${id}"]`)
const chip = (id: string) => row(id).getByTestId('checklist-item-due')
const day = () => by('checklist-item-due-input')
const time = () => by('checklist-item-due-time')
const keys = async (...pressed: string[]): Promise<void> => { for (const key of pressed) await view.page.keyboard.press(key) }
const world = (): Promise<World> => view.page.evaluate(() => (window as unknown as { world: World }).world)
const sent = async (): Promise<World['sent']> => (await world()).sent
const set = (patch: object): Promise<unknown> => view.page.evaluate((more) => Object.assign((window as unknown as { world: World }).world, more), patch)
const someoneSets = (list: string, id: string, patch: object): Promise<void> => view.page.evaluate(([l, i, p]) => (window as unknown as { change: (l: string, i: string, p: object) => void }).change(l as string, i as string, p as object), [list, id, patch])
const away = (): Promise<void> => view.page.mouse.move(1, 1)
const pointAt = async (id: string, part: string): Promise<{ x: number; y: number }> => {
    await row(id).hover()
    const box = (await row(id).getByTestId(part).boundingBox())!
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await view.page.mouse.move(at.x, at.y)
    return at
}
const order = (): Promise<string[]> => view.page.locator('[data-checklist-item]').evaluateAll((rows) => rows.map((one) => (one as HTMLElement).dataset.checklistItem!))

const STORED = ['pack', 'ferry', 'photos', 'tickets', 'visa', 'garden', 'map', 'museum']
const BY_DUE = ['visa', 'tickets', 'photos', 'museum', 'ferry', 'garden', 'pack', 'map']

async function open(clock?: string): Promise<void> {
    await away()
    await view.page.evaluate((at) => { localStorage.clear(); if (at) localStorage.setItem('test-clock', at) }, clock)
    await view.page.reload()
    await show()
}
async function show(): Promise<void> {
    await by('checklist-chip').click()
    // the tab puts the keyboard there a moment after it opens, which would close a field opened before that
    await expect(by('checklist-add-input')).toBeFocused()
    await pickChecklist(view.page, 'Trip')
    await expect(by('checklist-title')).toHaveText('Trip')
}

test.beforeAll(async () => {
    view = await openComponentPage(PAGE, { appStyles: true })
    view.page.setDefaultTimeout(2_500)
    await view.page.setViewportSize({ width: 1200, height: 800 })
})
test.beforeEach(() => open())
test.afterAll(() => view.close())

test('T2061 each deadline says how near it is; a finished item\'s is grey', async () => {
    const tones = { ferry: ['Sat 02:00', 'soon'], photos: ['Today 18:00', 'today'], tickets: ['Overdue 09:00', 'overdue'], visa: ['2d overdue', 'overdue'], garden: ['Feb 11, 2027', 'later'], museum: ['Tomorrow', 'soon'] }
    for (const [id, [label, tone]] of Object.entries(tones)) {
        await expect(chip(id)).toHaveText(label)
        await expect(chip(id)).toHaveAttribute('data-due-tone', tone)
    }
    await expect(chip('map')).toHaveClass(/text-gray-500/)
    await expect(chip('pack')).toHaveCount(0)
})

test('T2061 keyboard only: a day and a time are set, changed and taken off again, and the keyboard stays on the row', async () => {
    const button = row('pack').getByTestId('checklist-item-set-due')
    await button.focus()
    await expect(button).toHaveCSS('opacity', '1')
    await keys('Enter')
    await expect(day()).toBeFocused()
    await view.page.keyboard.type('01052027')
    await time().focus()
    await view.page.keyboard.type('0930AM')
    await keys('Enter')
    await expect(chip('pack')).toBeFocused()
    await expect(chip('pack')).toHaveText('Tue 09:30')
    expect((await sent()).at(-1)).toEqual(['pack', '2027-01-05 09:30'])

    await keys('Enter')
    await expect(day()).toHaveValue('2027-01-05')
    await expect(time()).toHaveValue('09:30')
    await time().fill('')
    await keys('Enter')
    await expect(chip('pack')).toHaveText('Tue')
    await keys('Enter')
    await expect(day()).toBeFocused()
    await by('checklist-item-due-clear').focus()
    await keys('Enter')
    await expect(button).toBeFocused()
    expect((await sent()).at(-1)).toEqual(['pack', null])
    expect((await world()).lists.trip.map((one) => one.id)).toEqual(STORED)
})

test('T2061 Tab goes from the day to the time to the clear button without ending the edit', async () => {
    await chip('ferry').click()
    await expect(day()).toBeFocused()
    for (let i = 0; i < 8 && !(await time().evaluate((el) => el === document.activeElement)); i++) await keys('Tab')
    await expect(time()).toBeFocused()
    for (let i = 0; i < 8 && !(await by('checklist-item-due-clear').evaluate((el) => el === document.activeElement)); i++) await keys('Tab')
    await expect(by('checklist-item-due-clear')).toBeFocused()
    await keys('Escape')
    await expect(chip('ferry')).toBeFocused()
    expect(await sent()).toEqual([])
})

test('T2061 a year typed slowly is saved once it is whole; a day half taken out is not a deadline taken off', async () => {
    await row('pack').hover()
    await row('pack').getByTestId('checklist-item-set-due').click()
    await view.page.keyboard.type('0105', { delay: 20 })
    for (const digit of '2027') {
        await view.page.waitForTimeout(700)
        await view.page.keyboard.type(digit)
    }
    await view.page.waitForTimeout(SAVED_MS)
    expect(await sent()).toEqual([['pack', '2027-01-05']])
    await keys('Escape')
    await chip('pack').click()
    await keys('Backspace', 'Enter')
    await expect(chip('pack')).toHaveText('Tue')
    expect(await sent()).toHaveLength(1)
})

test('T2061 Esc drops a day just picked and leaves the tab open; the tab going behind keeps it', async () => {
    await chip('visa').click()
    await day().fill('2027-01-09')
    await keys('Escape')
    await expect(chip('visa')).toHaveText('2d overdue')
    await view.page.waitForTimeout(SAVED_MS)
    expect(await sent()).toEqual([])
    await expect(by('checklist-title')).toBeVisible()
    await chip('visa').click()
    await day().fill('2027-01-09')
    await time().fill('10:15')
    await by('elsewhere').evaluate((button: HTMLElement) => button.click())
    await expect(by('checklist-title')).toHaveCount(0)
    await expect.poll(sent).toEqual([['visa', '2027-01-09 10:15']])
})

test('T2061 another Mac: a day, then a time, while its answers are slow; what someone else set is not written over', async () => {
    await pickChecklist(view.page, 'Workshop')
    await expect(chip('notes')).toHaveText('Tue')
    await set({ delay: 900 })
    await row('chairs').hover()
    await row('chairs').getByTestId('checklist-item-set-due').click()
    await day().fill('2027-01-04')
    await view.page.waitForTimeout(700)
    await time().fill('08:00')
    await keys('Enter')
    await expect(chip('chairs')).toHaveText('Mon 08:00')
    expect(await sent()).toEqual([['chairs', '2027-01-04'], ['chairs', '2027-01-04 08:00']])
    await expect(by('checklist-owner-problem')).toHaveCount(0)

    await set({ delay: 0 })
    await chip('notes').click()
    await someoneSets('shop', 'notes', { due: '2027-01-08' })
    await day().fill('2027-01-06')
    await keys('Enter')
    await expect(by('checklist-owner-problem')).toContainText('changed on Studio')
    await expect(by('checklist-owner-problem')).toBeFocused()
    expect((await world()).lists.shop.find((one) => one.id === 'notes')?.due).toBe('2027-01-08')
    await expect(chip('notes')).toHaveAttribute('title', /2027-01-08/)

    await set({ supported: false })
    await chip('notes').click()
    await day().fill('2027-01-07')
    await keys('Enter')
    await expect(by('checklist-owner-problem')).toContainText('Update CLI Manager on the other Mac')
    await expect(chip('notes')).toHaveAttribute('title', /2027-01-08/)
})

test('T2061 another Mac on an older app says nothing of deadlines: the last one heard of stays; one that says there is none takes it off', async () => {
    await set({ supported: false })
    await pickChecklist(view.page, 'Workshop')
    await expect(row('notes').getByTestId('checklist-item-text')).toBeVisible()
    await someoneSets('shop', 'notes', { text: 'Print all the notes' })
    await expect(row('notes')).toContainText('Print all the notes')
    // read whole: only then can its deadline be opened
    await expect(chip('notes')).toHaveAttribute('aria-disabled', 'false')
    await expect(chip('notes')).toHaveText('Tue')
    await chip('notes').click()
    await expect(by('checklist-owner-problem')).toContainText('older CLI Manager')
    await expect(day()).toHaveCount(0)
    await expect(chip('notes')).toHaveText('Tue')
    await set({ supported: true, cleared: true, macName: 'Design Mac' })
    await someoneSets('shop', 'notes', { text: 'Print the notes' })
    await expect(chip('notes')).toHaveCount(0)
    await expect(by('checklist-owner-problem'), 'renamed or not, it is not older any more').toHaveCount(0)
})

test('T2061 the copy\'s deadline, as the owner\'s older app says none, opens no field; once updated the owner\'s own is read and set', async () => {
    await set({ supported: false, copied: { notes: '2027-01-05' } })
    await someoneSets('shop', 'notes', { due: undefined })
    await pickChecklist(view.page, 'Workshop')
    await expect(chip('notes')).toHaveAttribute('aria-disabled', 'false')
    // what else is edited goes by the item as that app gave it
    await row('notes').getByTestId('checklist-item-text').dblclick()
    await row('notes').getByTestId('checklist-item-input').fill('Print all the notes')
    await keys('Enter')
    await expect(row('notes')).toContainText('Print all the notes')
    await expect(by('checklist-owner-problem')).toHaveCount(0)
    await expect(chip('notes')).toHaveAttribute('aria-disabled', 'false')

    await chip('notes').click()
    await expect(by('checklist-owner-problem')).toContainText('older CLI Manager')
    await expect(day(), 'nothing to start an edit from').toHaveCount(0)
    await expect(chip('notes')).toHaveAttribute('title', /2027-01-05/)
    await set({ supported: true })
    await chip('notes').click()
    await expect(chip('notes'), 'the owner was read again, though no revision moved').toHaveCount(0)
    await expect(by('checklist-owner-problem'), 'it is not older any more').toHaveCount(0)
    expect(await sent()).toEqual([])

    await row('notes').getByTestId('checklist-item-set-due').focus()
    await keys('Enter')
    await day().fill('2027-01-07')
    await keys('Enter')
    await expect.poll(async () => (await world()).lists.shop.find((one) => one.id === 'notes')?.due).toBe('2027-01-07')
    await expect(by('checklist-owner-problem')).toHaveCount(0)
})

test('T2061 by deadline: remembered for that checklist, and nothing of the checklist changes', async () => {
    expect(await order()).toEqual(STORED)
    await by('checklist-order-due').click()
    expect(await order()).toEqual(BY_DUE)
    await expect(by('checklist-order-due')).toHaveAttribute('aria-pressed', 'true')
    await pickChecklist(view.page, 'Garden')
    await expect(by('checklist-order-due')).toHaveCount(0)
    await pickChecklist(view.page, 'Workshop')
    await expect(by('checklist-order-list')).toHaveAttribute('aria-pressed', 'true')
    await view.page.reload()
    await show()
    expect(await order()).toEqual(BY_DUE)
    await row('tickets').getByTestId('checklist-item-text').press('Space')
    await row('ferry').getByTestId('checklist-item-text').press('Shift+Space')
    await expect(view.page.getByRole('toolbar', { name: 'Selected items' })).toContainText('4 selected')
    expect(await sent()).toEqual([])
    expect((await world()).lists.trip.map((one) => one.id)).toEqual(STORED)
    await by('checklist-order-list').click()
    expect(await order()).toEqual(STORED)
})

const MOVED = ['pack', 'visa', 'tickets', 'photos', 'museum', 'ferry', 'garden', 'map']

test('T2061 by deadline, with the mouse: a second press in the same place is on the same item, however long after, and the rows move once the pointer leaves', async () => {
    await by('checklist-order-due').click()
    const at = await pointAt('visa', 'checklist-item-check')
    await view.page.mouse.click(at.x, at.y)
    await expect(row('visa')).toHaveAttribute('data-item-done', 'true')
    await view.page.waitForTimeout(LOOKED_MS)
    expect(await order()).toEqual(BY_DUE)
    await view.page.mouse.click(at.x, at.y)
    await expect(row('visa')).toHaveAttribute('data-item-done', 'false')
    await expect(row('tickets')).toHaveAttribute('data-item-done', 'false')
    await view.page.mouse.click(at.x, at.y)
    await away()
    await expect.poll(order, 'though the box still has the focus').toEqual(['tickets', 'photos', 'museum', 'ferry', 'garden', 'pack', 'visa', 'map'])
})

test('T2061 by deadline: × and a press held down stay on their item while someone else changes the others', async () => {
    await by('checklist-order-due').click()
    const cross = await pointAt('tickets', 'checklist-item-remove')
    await someoneSets('trip', 'visa', { doneAt: 9 })
    await view.page.waitForTimeout(LOOKED_MS)
    await view.page.mouse.click(cross.x, cross.y)
    await expect(row('tickets')).toHaveCount(0)
    expect((await world()).removed).toEqual(['tickets'])
    await away()
    await expect.poll(order).toEqual(['photos', 'museum', 'ferry', 'garden', 'pack', 'visa', 'map'])

    await pointAt('photos', 'checklist-item-check')
    await view.page.mouse.down()
    await someoneSets('trip', 'pack', { due: '2026-12-01' })
    await view.page.waitForTimeout(LOOKED_MS)
    await view.page.mouse.up()
    await expect(row('photos')).toHaveAttribute('data-item-done', 'true')
    await away()
    await expect.poll(order).toEqual(['pack', 'museum', 'ferry', 'garden', 'photos', 'visa', 'map'])
})

test('T2061 by deadline: a new item waits at the end while the pointer is there; the other view and back is in order at once', async () => {
    await by('checklist-order-due').click()
    await pointAt('photos', 'checklist-item-text')
    await view.page.evaluate(() => {
        const { world, change } = window as unknown as { world: World; change: (list: string, id: string, patch: object) => void }
        world.lists.trip.unshift({ id: 'socks', text: 'Socks', createdAt: 1, due: '2026-12-01' } as never)
        change('trip', 'socks', {})
    })
    expect(await order()).toEqual([...BY_DUE, 'socks'])
    await view.page.waitForTimeout(LOOKED_MS)
    expect(await order()).toEqual([...BY_DUE, 'socks'])
    for (const which of ['list', 'due']) await by(`checklist-order-${which}`).evaluate((button: HTMLElement) => button.click())
    expect(await order()).toEqual(['socks', ...BY_DUE])
})

test('T2061 by deadline, with the keyboard only: the rows stay while it is in the list, also right after a deadline is set', async () => {
    await by('checklist-order-due').focus()
    await keys('Enter')
    await row('visa').getByTestId('checklist-item-check').focus()
    await keys('Space')
    await expect(row('visa')).toHaveAttribute('data-item-done', 'true')
    await view.page.waitForTimeout(LOOKED_MS)
    expect(await order()).toEqual(BY_DUE)
    await keys('Space')
    await expect(row('visa')).toHaveAttribute('data-item-done', 'false')
    await chip('visa').focus()
    await keys('Enter')
    await expect(day()).toBeFocused()
    await day().fill('2027-01-20')
    await keys('Enter')
    await expect(chip('visa')).toBeFocused()
    await view.page.waitForTimeout(LOOKED_MS)
    expect(await order()).toEqual(BY_DUE)
    await by('checklist-add-input').focus()
    await expect.poll(order).toEqual(['tickets', 'photos', 'museum', 'ferry', 'visa', 'garden', 'pack', 'map'])
})

test('T2061 by deadline, by touch: a second tap in the same place is on the same item; a tap elsewhere lets the rows move', async () => {
    const touch = await view.page.context().newCDPSession(view.page)
    const tap = async ({ x, y }: { x: number; y: number }): Promise<void> => {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    const middle = async (part: ReturnType<typeof by>): Promise<{ x: number; y: number }> => {
        const box = (await part.boundingBox())!
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    await by('checklist-order-due').click()
    await away()
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    try {
        const box = await middle(row('visa').getByTestId('checklist-item-check'))
        await tap(box)
        await expect(row('visa')).toHaveAttribute('data-item-done', 'true')
        await view.page.waitForTimeout(LOOKED_MS)
        await tap(box)
        await expect(row('visa')).toHaveAttribute('data-item-done', 'false')
        await someoneSets('trip', 'pack', { due: '2026-12-01' })
        await view.page.waitForTimeout(LOOKED_MS)
        expect(await order()).toEqual(BY_DUE)
        await tap(await middle(by('checklist-title')))
        await expect.poll(order).toEqual(MOVED)
    } finally {
        await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
        await touch.detach()
    }
})

test('T2061 by deadline: leaving the open field by a press lands on what was pressed', async () => {
    await by('checklist-order-due').click()
    await chip('visa').click()
    await day().fill('2027-01-20')
    await view.page.waitForTimeout(SAVED_MS)
    expect(await sent()).toEqual([['visa', '2027-01-20']])
    expect(await order(), 'while its field is open').toEqual(BY_DUE)
    const box = await row('tickets').getByTestId('checklist-item-check').boundingBox()
    await view.page.mouse.click(box!.x + 4, box!.y + 4)
    await expect(row('tickets')).toHaveAttribute('data-item-done', 'true')
    expect(await order()).toEqual(BY_DUE)
    await away()
    await expect.poll(order).toEqual(['photos', 'museum', 'ferry', 'visa', 'garden', 'pack', 'tickets', 'map'])
})

test('T2061 a time left half typed keeps the day that was picked, and the time there was', async () => {
    const leaving: Array<[string, () => Promise<unknown>]> = [['Enter', () => keys('Enter')], ['a press elsewhere', () => by('checklist-title').click()], ['the tab going behind', () => by('elsewhere').evaluate((button: HTMLElement) => button.click())]]
    for (const [way, leave] of leaving) {
        await open()
        await row('pack').getByTestId('checklist-item-set-due').focus()
        await keys('Enter')
        await view.page.keyboard.type('01052027')
        await time().focus()
        await view.page.keyboard.type('0930')
        await leave()
        await expect.poll(sent, way).toEqual([['pack', '2027-01-05']])
    }
    await open()
    await chip('ferry').focus()
    await keys('Enter')
    await day().fill('2027-01-09')
    await time().focus()
    await keys('Backspace')
    expect(await time().evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(true)
    await view.page.waitForTimeout(SAVED_MS)
    expect(await sent(), 'saved while the time is typed').toEqual([['ferry', '2027-01-09 02:00']])
    await keys('Enter')
    await expect(chip('ferry')).toHaveAttribute('title', /2027-01-09 02:00/)

    await chip('visa').focus()
    await keys('Enter')
    await day().fill('2027-01-09')
    await time().focus()
    await view.page.keyboard.type('9')
    await keys('Escape')
    await view.page.waitForTimeout(SAVED_MS)
    expect(await sent()).toHaveLength(1)
    await expect(chip('visa')).toHaveText('2d overdue')
})

test('T2061 the same where the clock has 24 hours: an hour without its minutes', async () => {
    // React makes the field before it is in the page, where it has no language yet: it is laid out again
    const by24Hours = async (): Promise<void> => {
        await time().evaluate((input: HTMLInputElement) => { document.documentElement.lang = 'en-GB'; input.type = 'text'; input.type = 'time' })
        await time().focus()
    }
    await chip('ferry').focus()
    await keys('Enter')
    await by24Hours()
    await view.page.keyboard.type('2145')
    expect(await time().inputValue(), 'no AM or PM to type').toBe('21:45')
    await keys('Escape')
    await row('pack').getByTestId('checklist-item-set-due').focus()
    await keys('Enter')
    await day().fill('2027-01-05')
    await by24Hours()
    await view.page.keyboard.type('21')
    expect(await time().evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(true)
    await keys('Enter')
    await expect(chip('pack')).toHaveText('Tue')
    expect(await sent()).toEqual([['pack', '2027-01-05']])
})

test('T2061 this Mac: a deadline an agent set while the field was open is not written over; going on in the same field is', async () => {
    await chip('visa').click()
    await someoneSets('trip', 'visa', { due: '2027-01-08' })
    await day().fill('2027-01-06')
    await keys('Enter')
    await expect(by('checklist-owner-problem')).toContainText('changed meanwhile')
    await expect(by('checklist-owner-problem')).toBeFocused()
    await expect(chip('visa')).toHaveAttribute('title', /2027-01-08/)
    expect(await sent()).toEqual([])

    await chip('visa').click()
    await day().fill('2027-01-06')
    await view.page.waitForTimeout(SAVED_MS)
    await someoneSets('trip', 'visa', { text: 'Send both visa forms' })
    await time().fill('10:00')
    await view.page.waitForTimeout(SAVED_MS)
    await day().fill('2027-01-07')
    await keys('Enter')
    await expect(chip('visa')).toHaveAttribute('title', /2027-01-07 10:00/)
    expect(await sent()).toEqual([['visa', '2027-01-06'], ['visa', '2027-01-06 10:00'], ['visa', '2027-01-07 10:00']])
    await expect(by('checklist-owner-problem')).toHaveCount(0)
})

test('T2061 another Mac, keyboard only: the keyboard stays on the row while its first deadline is on its way', async () => {
    await pickChecklist(view.page, 'Workshop')
    await set({ delay: 700 })
    const button = row('chairs').getByTestId('checklist-item-set-due')
    await expect(button).toHaveAttribute('aria-disabled', 'false')
    await button.focus()
    await keys('Enter')
    await view.page.keyboard.type('01042027')
    await keys('Enter')
    await expect(button).toBeFocused()
    await expect(button).toHaveAttribute('aria-disabled', 'true')
    await keys('Enter')
    await expect(day(), 'not begun again before the answer').toHaveCount(0)
    await expect(chip('chairs')).toBeFocused()
    await expect(chip('chairs')).toHaveText('Mon')
    await expect(chip('chairs')).toHaveAttribute('aria-disabled', 'false')
    await keys('Enter')
    await expect(day()).toHaveValue('2027-01-04')
})

test('T2061 at midnight «Today» becomes overdue by itself, and a time is late only once it comes', async () => {
    await open('2026-12-30T23:59:58')
    await expect(chip('museum')).toHaveText('Tomorrow')
    await someoneSets('trip', 'pack', { due: '2026-12-30' })
    await someoneSets('trip', 'ferry', { due: '2026-12-31 00:05' })
    await expect(chip('pack')).toHaveText('Today')
    await expect(chip('pack')).toHaveText('1d overdue', { timeout: 4_000 })
    await expect(chip('museum')).toHaveText('Today')
    await expect(chip('ferry')).toHaveText('Today 00:05')
})

test('T2061 1200, 900 and 640: a long item, its deadline and the open field do not cover each other', async () => {
    const shots = process.env.T2061_SHOTS
    const shot = async (state: string, width: number): Promise<void> => {
        if (shots) await view.page.screenshot({ path: join(shots, `${process.env.T2061_LABEL ?? 'after'}-${state}-${width}.png`) })
    }
    const apart = async (id: string, others: string[]): Promise<void> => {
        const inside = (await by('checklist-items').boundingBox())!
        const boxes = await Promise.all(['checklist-item-text', ...others].map(async (part) => (await row(id).getByTestId(part).boundingBox())!))
        for (const [i, a] of boxes.entries()) {
            expect(a.x + a.width, `${others[i - 1] ?? 'text'} in the panel`).toBeLessThanOrEqual(inside.x + inside.width)
            for (const b of boxes.slice(i + 1)) expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true)
        }
    }
    try {
        for (const width of [1200, 900, 640]) {
            await view.page.setViewportSize({ width, height: 760 })
            await view.page.locator('[data-checklists-page]').evaluate((el, w) => { el.parentElement!.style.width = `${w}px`; el.parentElement!.style.height = '700px' }, width)
            await by('checklist-order-list').click()
            await view.page.mouse.move(1, 1)
            await apart('photos', ['checklist-item-due'])
            await shot('list', width)
            await by('checklist-order-due').click()
            await view.page.mouse.move(1, 1)
            await shot('by-deadline', width)
            await chip('photos').click()
            await apart('photos', ['checklist-item-due-input', 'checklist-item-due-time', 'checklist-item-due-clear'])
            await shot('editing', width)
            await keys('Escape')
        }
    } finally {
        await view.page.setViewportSize({ width: 1200, height: 800 })
    }
})
