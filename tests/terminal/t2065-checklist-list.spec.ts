import { expect as playwrightExpect, test } from '@playwright/test'
import { join } from 'node:path'
import { CHECKLISTS_VIEW, checklistRow, pickChecklist } from './fixtures/checklists-view'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2065 — the list of the Checklists tab: a find field over titles, tags and items, and a row's menu: what the checklist is as
 * text, and deleting it, on this Mac and on Studio.
 * T2065_SHOTS=<dir> keeps pictures at 1440 and 900.
 */

const expect = playwrightExpect.configure({ timeout: 2_500 })
const primary = process.platform === 'darwin' ? 'Meta' : 'Control'
const PAGE = `
import '@r/design/tokens.css'
import { createRoot } from 'react-dom/client'
import { requestShowChecklist } from '@r/hooks/useChecklists'
${CHECKLISTS_VIEW}
const item = (id, text, more = {}) => ({ id, text, createdAt: 1, ...more })
const list = (id, title, items, more = {}) => ({ id, title, client: 'app', createdAt: 1, updatedAt: 1, items, ...more })
const start = () => [
    list('trip', 'Island trip', [item('ferry', 'Book the ferry'), item('lunch', 'Pack lunch', { doneAt: 2 }), item('gone', 'Rent a car', { status: 'canceled' })],
        { starred: true, tags: ['weekend', 'boat'], workspaceId: 'studio', due: '2026-12-31' }),
    list('garden', 'Roof garden', [item('basil', 'Sow basil'), item('water', 'Water the plants every other morning, the ferns twice as much'), item('letters', '${'İ'.repeat(20)}needle')], { tags: ['home'] }),
    list('korean', '${'한글 목록'.normalize('NFD')}', [item('k1', '${'항구에서 표 찾기'.normalize('NFD')}')]),
    list('old', 'Winter fair', [item('stall', 'Build the ferry model', { doneAt: 3 })]),
    ...['Art class', 'Book club', 'Cellar', 'Drums', 'Easter', 'Fishing', 'Guitar', 'Harbour', 'Ice rink', 'Jam', 'Kites', 'Lamps', 'Maps', 'Nets'].map((title, i) => list('more' + i, title, [item('m' + i, 'First step')]))
]
const world = { own: start(), theirs: [list('shop', 'Workshop', [item('chairs', 'Set out the chairs'), item('ferry2', 'Send the ferry papers')], { tags: ['home'] })],
    mac: { id: 'studio-mac', name: 'Studio', hostIds: ['s'], direct: true, reachable: true, older: false, asOf: null }, removed: [], writes: [], rev: 'seen' }
const listeners = { own: new Set(), theirs: new Set() }
const publish = () => { listeners.own.forEach((run) => run([...world.own])); listeners.theirs.forEach((run) => run()) }
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { if (world.denied) throw new Error('Denied'); world.writes.push(text) } } })
Object.assign(window, { world, item, publish, requestShowChecklist, api: {
    getChecklists: async () => world.own,
    onChecklists: (run) => { listeners.own.add(run); return () => listeners.own.delete(run) },
    removeChecklist: async (id) => {
        world.removed.push(id)
        world.own = world.own.filter((one) => one.id !== id); publish()
        return true
    },
    createChecklist: async (title) => { if (world.slow) await new Promise((done) => { world.answer = done }); world.own = [list('new', title, []), ...world.own]; publish(); return 'new' },
    getResourceMacs: async () => { if (world.slow) await new Promise((done) => { world.answer = done }); return { here: 'Desk Mac', others: [] } },
    getSharedWork: async (kind) => ({ macs: [world.mac], items: world.theirs.flatMap((one) => kind === 'checklist'
        ? [{ owner: world.mac.id, item: { id: one.id, title: one.title, tags: one.tags, project: 'Fair', createdAt: 1, createdBy: 'app', due: null, rev: world.rev } }]
        : one.items.flatMap((entry, i) => entry.id === world.lacks ? [] : ({ owner: world.mac.id, item: { ...entry, n: i + 1, checklistId: one.id, status: 'planned', doneAt: null, assignee: null, wait: null, ask: null, answer: null, due: null, rev: 'i' } }))) }),
    onSharedWork: (run) => { listeners.theirs.add(run); return () => listeners.theirs.delete(run) },
    onHostCatalog: () => () => {},
    getOwnerChecklist: async () => (world.silent && await new Promise(() => {}), world.reads = (world.reads ?? 0) + 1, { ok: true, value: { checklist: { ...world.theirs[0] }, revs: { rev: world.rev, headRev: 'h', itemRevs: { chairs: 'i', ferry2: 'i' } } } }),
    editOwnerChecklist: async (_mac, id, edit, rev) => {
        world.removed.push([id, edit.kind, rev])
        if (world.hold) await new Promise((done) => { world.answer = done })
        if (world.changed) return { ok: false, changed: true, message: 'It was changed on Studio meanwhile.' }
        world.theirs = world.theirs.filter((one) => one.id !== id)
        publish()
        return { ok: true }
    }
} })
document.body.style.cssText = 'margin:0;background:#121216'
createRoot(document.getElementById('root')).render(<HeaderAndTab workspaces={[{ id: 'studio', name: 'Holidays', sessions: [] }]} />)
`

let view: ComponentPage
const by = (id: string) => view.page.getByTestId(id)
const find = () => by('checklist-find')
const rows = () => by('checklist-row')
const change = (patch: string): Promise<unknown> => view.page.evaluate(`Object.assign(world, ${patch}); publish()`)
const wide = async (width: number): Promise<void> => {
    await view.page.setViewportSize({ width, height: 800 })
    await view.page.locator('[data-checklists-page]').evaluate((el) => { el.parentElement!.style.width = '100%'; el.parentElement!.style.height = '740px' })
}
async function shots(name: string): Promise<void> {
    if (!process.env.T2065_SHOTS) return
    for (const width of [900, 1440]) {
        await wide(width)
        await view.page.waitForTimeout(150)
        await view.page.screenshot({ path: join(process.env.T2065_SHOTS, `${name}-${width}.png`) })
    }
}

test.beforeAll(async () => {
    view = await openComponentPage(PAGE, { appStyles: true })
    view.page.setDefaultTimeout(2_500)
})
test.beforeEach(async () => {
    await view.page.mouse.move(1, 1)
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
    await wide(1440)
    await by('checklist-chip').click()
    // the tab puts the keyboard there a moment after it opens
    await expect(by('checklist-add-input')).toBeFocused()
    await expect(rows().filter({ hasText: 'Workshop' })).toBeVisible()
})
test.afterAll(() => view.close())

test('T2065 finds a title, an item and a tag, on both Macs and among the finished', async () => {
    await shots('list')
    await rows().first().focus()
    await view.page.keyboard.press(`${primary}+f`)
    await expect(find()).toBeFocused()
    await find().fill('ferry')
    await expect(rows()).toHaveCount(3)
    await expect(rows()).toContainText(['Island trip', 'Workshop', 'Winter fair'])
    await expect(checklistRow(view.page, 'Island trip').getByTestId('checklist-row-item')).toHaveText('Book the ferry')
    await expect(checklistRow(view.page, 'Workshop')).toContainText('Studio')
    await expect(checklistRow(view.page, 'Workshop').locator('mark')).toHaveText('ferry')
    await expect(by('checklist-list').getByRole('status')).toHaveText('3 / 19')
    await shots('found')
    // every word, each in the title, a tag or one and the same item
    await find().fill('TRIP ferry')
    await expect(rows()).toHaveCount(1)
    await find().fill('ferry lunch')
    await expect(rows()).toHaveCount(0)
    await expect(by('checklist-list')).toContainText('No matching checklists.')
    await expect(by('checklist-new-input')).toHaveCount(0)
    await find().fill('#boat')
    await expect(rows()).toHaveCount(1)
    await expect(rows().locator('mark')).toHaveText('#boat')
    for (const typed of ['한글', '표 찾기']) {
        for (const form of ['NFC', 'NFD']) {
            await find().fill(typed.normalize(form))
            await expect(rows()).toHaveCount(1)
            await expect(rows()).toHaveAttribute('data-checklist-key', 'korean')
        }
    }
})

test('T2065 a match far into an item is on the row, not cut off', async () => {
    await find().fill('twice')
    const [text, mark] = [by('checklist-row-item'), by('checklist-row-item').locator('mark')]
    await expect(mark).toHaveText('twice')
    const [box, hit] = [(await text.boundingBox())!, (await mark.boundingBox())!]
    expect(hit.x + hit.width).toBeLessThanOrEqual(box.x + box.width)
    await expect(text).toHaveAttribute('title', /^Water the plants/)
})

test('T2065 an item with a letter that is longer in lower case is found, without a mark', async () => {
    await find().fill('needle')
    await expect(by('checklist-row-item')).toHaveText(/needle$/)
    await expect(by('checklist-row-item').locator('mark')).toHaveCount(0)
})

test('T2065 a checklist shown from elsewhere is in the list, whatever was being found', async () => {
    await find().fill('basil')
    await expect(rows()).toHaveCount(1)
    await view.page.evaluate("requestShowChecklist('trip')")
    await expect(find()).toHaveValue('')
    await expect(checklistRow(view.page, 'Island trip')).toHaveAttribute('aria-current', 'true')
})

test('T2065 it goes together with the tag, the Mac and what is ticked', async () => {
    await by('checklist-tag-filter').selectOption('home')
    await find().fill('ferry')
    await expect(rows()).toHaveText([/Workshop/])
    await by('checklist-mac-filter').selectOption('this')
    await expect(rows()).toHaveCount(0)
    await by('checklist-mac-filter').selectOption('')
    await by('checklist-tag-filter').selectOption('')
    await view.page.getByRole('checkbox', { name: 'Select Island trip' }).check()
    await find().fill('basil')
    await expect(view.page.getByRole('toolbar', { name: 'Selected checklists' })).toContainText('1 hidden by filter')
})

test('T2065 finding keeps the open checklist, the words being written and the place in the list', async () => {
    await pickChecklist(view.page, 'Roof garden')
    await by('checklist-add-input').fill('Feed the cat')
    const scroller = rows().first().locator('xpath=ancestor::div[contains(@class,"overflow-y-auto")]')
    await rows().first().focus()
    await scroller.evaluate((el) => { el.scrollTop = 120 })
    await view.page.keyboard.press(`${primary}+f`)
    await view.page.keyboard.type('ferry')
    await expect(rows()).toHaveCount(3)
    await expect(by('checklist-title')).toHaveText('Roof garden')
    await expect(by('checklist-add-input')).toHaveValue('Feed the cat')
    await view.page.keyboard.press('Escape')
    await expect(find()).toHaveValue('')
    await expect(find()).toBeFocused()
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(120)
    await expect(by('checklist-title')).toHaveText('Roof garden')
    // the arrows go through what is shown
    await find().fill('ferry')
    await rows().first().focus()
    await view.page.keyboard.press('ArrowRight')
    await expect(by('checklist-title')).toHaveText('Island trip')
    await view.page.keyboard.press('ArrowRight')
    await expect(by('checklist-title')).toHaveText('Workshop')
    // one made now is not hidden by the words
    await by('checklist-new').click()
    await expect(find()).toHaveValue('')
    await by('checklist-new-input').fill('Picnic')
    await by('checklist-new-input').press('Enter')
    await expect(checklistRow(view.page, 'Picnic')).toHaveAttribute('aria-current', 'true')
})

test('T2065 ⌘F does not take the keyboard from words being written', async () => {
    await by('checklist-title').dblclick()
    const title = by('checklist-title-input')
    await title.fill('Island trip, the long one')
    await view.page.keyboard.press(`${primary}+f`)
    await expect(title).toBeFocused()
    await expect(title).toHaveValue('Island trip, the long one')
    await title.press('Escape')
    await by('checklist-tag-filter').focus()
    await view.page.keyboard.press(`${primary}+f`)
    await expect(find()).toBeFocused()
})

test('T2065 ⌘F as soon as the tab is open, and the item being written is still there after', async () => {
    const add = by('checklist-add-input')
    await expect(add).toBeFocused()
    await view.page.keyboard.press(`${primary}+f`)
    await expect(find()).toBeFocused()
    await add.fill('Feed the cat')
    await view.page.keyboard.press(`${primary}+f`)
    await view.page.keyboard.type('ferry')
    await expect(rows()).toHaveCount(3)
    await expect(add).toHaveValue('Feed the cat')
    await view.page.keyboard.press('Escape')
    await expect(find()).toHaveValue('')
    await add.focus()
    await expect(add).toHaveValue('Feed the cat')
    // in the middle of a syllable the keys are the input method's
    const keys = await view.page.context().newCDPSession(view.page)
    await add.fill('')
    await keys.send('Input.imeSetComposition', { text: '우', selectionStart: 1, selectionEnd: 1 })
    await view.page.keyboard.press(`${primary}+f`)
    await expect(add).toBeFocused()
    await keys.send('Input.insertText', { text: '우유' })
    await expect(add).toHaveValue('우유')
    await keys.detach()
})

test('T2065 a checklist made late leaves the words written since, the same ones too', async () => {
    await change('{ slow: true }')
    await find().fill('ferry')
    await by('checklist-new').click()
    await by('checklist-new-input').fill('Picnic')
    await by('checklist-new-input').press('Enter')
    await by('elsewhere').click()
    await by('checklist-chip').click()
    await expect(by('checklist-add-input')).toBeFocused()
    await find().fill('ferry')
    await view.page.evaluate('world.answer()')
    await expect(by('checklist-title')).toHaveText('Picnic')
    await expect(find()).toHaveValue('ferry')
})

test('T2065 a checklist made late does not take the keyboard from the find field', async () => {
    await change('{ slow: true }')
    await by('checklist-new').click()
    await by('checklist-new-input').fill('Picnic')
    await by('checklist-new-input').press('Enter')
    await find().click()
    await view.page.keyboard.type('fer')
    await view.page.evaluate('world.answer()')
    await expect(by('checklist-title')).toHaveText('Picnic')
    await view.page.waitForTimeout(200)
    await view.page.keyboard.type('ry')
    await expect(find()).toHaveValue('ferry')
    await expect(by('checklist-add-input')).toHaveValue('')
})

test('T2065 a checklist made late leaves the keyboard in the next title', async () => {
    await change('{ slow: true }')
    await by('checklist-new').click()
    await by('checklist-new-input').fill('Picnic')
    await by('checklist-new-input').press('Enter')
    await by('checklist-new-input').fill('')
    await view.page.keyboard.type('Din')
    await view.page.evaluate('world.answer()')
    await expect(by('checklist-title')).toHaveText('Picnic')
    await view.page.waitForTimeout(200)
    await view.page.keyboard.type('ner')
    await expect(by('checklist-new-input')).toHaveValue('Dinner')
    await expect(by('checklist-add-input')).toHaveValue('')
})

test('T2065 ⌘F at once when the tab opens keeps the keyboard', async () => {
    await by('elsewhere').click()
    await by('checklist-chip').click()
    await view.page.keyboard.press(`${primary}+f`)
    await view.page.keyboard.type('fer')
    await view.page.waitForTimeout(200)
    await view.page.keyboard.type('ry')
    await expect(find()).toHaveValue('ferry')
    await expect(by('checklist-add-input')).toHaveValue('')
})

test('T2065 a short list has no find field', async () => {
    await change('{ own: world.own.slice(0, 7) }')
    await expect(rows()).toHaveCount(7)
    await expect(find()).toHaveCount(0)
})
