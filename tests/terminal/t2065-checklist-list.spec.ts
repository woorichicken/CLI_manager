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
const menu = () => view.page.getByRole('menu')
const entry = (name: string) => menu().getByRole('menuitem', { name, exact: true })
const openMenu = (title: string): Promise<void> => checklistRow(view.page, title).click({ button: 'right' })
const writes = (): Promise<string[]> => view.page.evaluate('world.writes')
async function shots(name: string, asking?: string): Promise<void> {
    if (!process.env.T2065_SHOTS) return
    for (const width of [900, 1440]) {
        await wide(width)
        if (asking) {
            await openMenu(asking)
            await entry('Delete').click()
        }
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

test('T2065 a row copies its name, its ID and its details without being opened', async () => {
    await openMenu('Roof garden')
    await expect(menu().getByRole('menuitem')).toHaveText(['Copy Name', 'Copy Checklist ID', 'Copy Details', 'Delete'])
    await shots('menu')
    await wide(1440)
    await entry('Copy Name').click()
    await expect(menu()).toHaveCount(0)
    await expect(by('sidebar-copy-notice')).toContainText('Copied name')
    await openMenu('Roof garden')
    await entry('Copy Checklist ID').click()
    await openMenu('Island trip')
    await entry('Copy Details').click()
    await openMenu('Workshop')
    await entry('Copy Details').click()
    await expect.poll(writes).toEqual([
        'Roof garden',
        'garden',
        'Checklist "Island trip" (id trip)\nMac: Desk Mac · Project: Holidays · Tags: #weekend #boat · Due: 2026-12-31 · Done: 1 of 2',
        'Checklist "Workshop" (id shop)\nMac: Studio · Project: Fair · Tags: #home'
    ])
    await expect(by('checklist-title')).toHaveText('Island trip')
    await change('{ denied: true }')
    await openMenu('Roof garden')
    await entry('Copy Name').click()
    await expect(by('sidebar-copy-notice')).toContainText('Could not copy name')
})

test('T2065 a checklist made late leaves the keyboard on Delete, which was pressed once', async () => {
    await change('{ slow: true }')
    await by('checklist-new').click()
    await view.page.keyboard.type('Cellar shelves')
    await view.page.keyboard.press('Enter')
    await view.page.evaluate(`new Promise((done) => {
        new MutationObserver((_, watch) => {
            if (document.querySelector('[data-testid="checklist-title"]')?.textContent !== 'Cellar shelves') return
            watch.disconnect()
            const button = document.querySelector('[data-testid="checklist-delete"]')
            button.focus()
            button.click()
            setTimeout(done, 200)
        }).observe(document.body, { subtree: true, childList: true, characterData: true })
        world.answer()
    })`)
    await expect(deleteButton()).toHaveText('Click again to delete')
    await expect(deleteButton()).toBeFocused()
    await deleteButton().click()
    await expect.poll(removed).toEqual(['new'])
})

test('T2065 a checklist made late leaves the keyboard on a box to select, and otherwise puts it where items are added', async () => {
    const boxes = { 'a box to select': '[data-testid="checklist-list"] input[type="checkbox"]', 'nothing to press': '[data-testid="checklist-items"]' }
    for (const [name, selector] of Object.entries(boxes)) {
        await change('{ slow: true }')
        await by('checklist-new').click()
        await view.page.keyboard.type(`Late ${name}`)
        await view.page.keyboard.press('Enter')
        const kept = await view.page.evaluate(`new Promise((done) => {
            new MutationObserver((_, watch) => {
                if (document.querySelector('[data-testid="checklist-title"]')?.textContent !== ${JSON.stringify(`Late ${name}`)}) return
                watch.disconnect()
                const control = document.querySelector(${JSON.stringify(selector)})
                control.focus()
                setTimeout(() => done(document.activeElement === control), 200)
            }).observe(document.body, { subtree: true, childList: true, characterData: true })
            world.answer()
        })`)
        expect(kept, name).toBe(name !== 'nothing to press')
        if (!kept) await expect(by('checklist-add-input')).toBeFocused()
    }
})

test('T2065 details that come late change neither the clipboard nor the next menu', async () => {
    await change('{ slow: true }')
    await openMenu('Island trip')
    await entry('Copy Details').click()
    await openMenu('Roof garden')
    await entry('Copy Name').click()
    await expect.poll(writes).toEqual(['Roof garden'])
    await openMenu('Art class')
    await view.page.evaluate('world.answer()')
    await view.page.waitForTimeout(200)
    expect(await writes()).toEqual(['Roof garden'])
    await expect(menu()).toHaveAccessibleName('Art class')
})

test('T2065 a checklist made late leaves the keyboard in a menu', async () => {
    await change('{ slow: true }')
    await by('checklist-new').click()
    await by('checklist-new-input').fill('Picnic')
    await by('checklist-new-input').press('Enter')
    await checklistRow(view.page, 'Roof garden').focus()
    await view.page.keyboard.press('Shift+F10')
    await expect(entry('Copy Name')).toBeFocused()
    await view.page.evaluate('world.answer()')
    await expect(by('checklist-title')).toHaveText('Picnic')
    await view.page.waitForTimeout(200)
    await expect(entry('Copy Name')).toBeFocused()
})

test('T2065 the menu works from the keyboard and stays in the window', async () => {
    const row = checklistRow(view.page, 'Roof garden')
    await row.focus()
    await view.page.keyboard.press('Shift+F10')
    await expect(entry('Copy Name')).toBeFocused()
    await view.page.keyboard.press('ArrowDown')
    await view.page.keyboard.press('ArrowRight')
    await expect(by('checklist-title')).toHaveText('Island trip')
    await view.page.keyboard.press('Enter')
    await expect.poll(writes).toEqual(['garden'])
    await expect(row).toBeFocused()
    await view.page.keyboard.press('Shift+F10')
    await view.page.keyboard.press('Escape')
    await expect(menu()).toHaveCount(0)
    await expect(row).toBeFocused()
    await expect(by('checklist-list')).toBeVisible()
    const last = rows().filter({ hasText: 'Workshop' })
    await last.scrollIntoViewIfNeeded()
    await last.click({ button: 'right' })
    const box = (await menu().boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(800)
})

test('T2065 an item copies its number, its text and the ids', async () => {
    const lunch = view.page.locator('[data-checklist-item="lunch"]')
    await lunch.hover()
    await lunch.getByTestId('checklist-item-copy').click()
    await expect.poll(writes).toEqual(['Checklist "Island trip" (id trip)\n2. [x] Pack lunch (id lunch)'])
    await shots('item')
    // of a Mac that does not answer too: nothing is changed by it
    await change('{ mac: { ...world.mac, reachable: false } }')
    await pickChecklist(view.page, 'Workshop')
    await view.page.locator('[data-checklist-item="chairs"]').hover()
    await view.page.locator('[data-checklist-item="chairs"]').getByTestId('checklist-item-copy').click()
    await expect.poll(writes).toHaveLength(2)
    expect((await writes())[1]).toBe('Checklist "Workshop" (id shop)\n[ ] Set out the chairs (id chairs)')
})

test('T2065 an item of another Mac has its number only while all of that checklist was read', async () => {
    const copied = async (id: string, times: number): Promise<string> => {
        await view.page.locator(`[data-checklist-item="${id}"]`).hover()
        await view.page.locator(`[data-checklist-item="${id}"]`).getByTestId('checklist-item-copy').click()
        await expect.poll(writes).toHaveLength(times)
        return (await writes())[times - 1].split('\n')[1]
    }
    await pickChecklist(view.page, 'Workshop')
    await expect(view.page.locator('[data-checklist-item="ferry2"]').getByTestId('checklist-item-assign-open')).toBeAttached()
    await expect.poll(() => view.page.evaluate('world.reads')).toBeGreaterThan(0)
    expect(await copied('ferry2', 1)).toBe('2. [ ] Send the ferry papers (id ferry2)')
    // a copy came that lacks the first, and its Mac has not answered again yet
    await change("{ lacks: 'chairs', silent: true }")
    await expect(view.page.locator('[data-checklist-item="chairs"]')).toHaveCount(0)
    expect(await copied('ferry2', 2)).toBe('[ ] Send the ferry papers (id ferry2)')
})

const removed = (): Promise<unknown[]> => view.page.evaluate('world.removed')
const deleteButton = () => by('checklist-delete')
const asks = async (): Promise<void> => {
    await expect(deleteButton()).toHaveText('Click again to delete')
    await expect(deleteButton()).toBeFocused()
}

test('T2065 Delete on a row opens the checklist and asks under it; the second press deletes', async () => {
    await by('checklist-add-input').fill('Feed the cat')
    await openMenu('Roof garden')
    await shots('menu')
    await entry('Delete').click()
    await expect(menu()).toHaveCount(0)
    await expect(by('checklist-title')).toHaveText('Roof garden')
    await asks()
    expect(await removed()).toEqual([])
    await shots('delete', 'Roof garden')
    await wide(1440)
    await openMenu('Roof garden')
    await entry('Delete').click()
    await asks()
    await deleteButton().click()
    await expect(checklistRow(view.page, 'Roof garden')).toHaveCount(0)
    expect(await removed()).toEqual(['garden'])
    await pickChecklist(view.page, 'Island trip')
    await expect(by('checklist-add-input')).toHaveValue('Feed the cat')
})

test('T2065 the question goes with its checklist, with the keyboard and with time', async () => {
    const ask = async (title: string): Promise<void> => {
        await openMenu(title)
        await entry('Delete').click()
        await asks()
    }
    await ask('Roof garden')
    await pickChecklist(view.page, 'Island trip')
    await expect(deleteButton()).toHaveText('Delete')
    await pickChecklist(view.page, 'Roof garden')
    await expect(deleteButton()).toHaveText('Delete')
    // of the one that is open already
    await ask('Roof garden')
    await view.page.keyboard.press('Shift+Tab')
    await expect(deleteButton()).toHaveText('Delete')
    await ask('Roof garden')
    await expect(deleteButton()).toHaveText('Delete', { timeout: 4_000 })
    expect(await removed()).toEqual([])
})

test('T2065 deleting from the keyboard: a key held down is one press', async () => {
    await find().fill('basil')
    await rows().first().focus()
    for (const key of ['Shift+F10', 'ArrowUp']) await view.page.keyboard.press(key)
    for (let i = 0; i < 4; i++) await view.page.keyboard.down('Enter')
    await view.page.keyboard.up('Enter')
    await asks()
    expect(await removed()).toEqual([])
    await view.page.keyboard.press('Enter')
    await expect(rows()).toHaveCount(0)
    expect(await removed()).toEqual(['garden'])
    await expect(find()).toHaveValue('basil')
})

test('T2065 a double press on Delete in the menu only asks, where the button comes under the pointer', async () => {
    // the list over the checklist: the menu of a low row reaches down to the title row
    await wide(500)
    await expect(by('checklist-panel')).toHaveAttribute('data-stacked', 'true')
    await openMenu('Art class')
    const drop = (await entry('Delete').boundingBox())!.y - (await menu().boundingBox())!.y
    await view.page.keyboard.press('Escape')
    await expect(menu()).toHaveCount(0)
    const button = (await deleteButton().boundingBox())!
    const from = { x: button.x + 2, y: button.y - drop }
    const key = await view.page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.group')?.querySelector<HTMLElement>('[data-checklist-key]')?.dataset.checklistKey, from)
    await view.page.mouse.click(from.x, from.y, { button: 'right' })
    const at = { x: button.x + button.width / 2, y: button.y + button.height / 2 }
    expect(await entry('Delete').evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), at)).toBe(true)
    const press = async (clickCount: number): Promise<void> => {
        await view.page.mouse.move(at.x, at.y)
        await view.page.mouse.down({ clickCount })
        await view.page.mouse.up({ clickCount })
    }
    await press(1)
    await view.page.waitForTimeout(150)
    expect(await deleteButton().evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), at)).toBe(true)
    await press(2)
    await asks()
    expect(await removed()).toEqual([])
    // one more press, on its own, is the answer
    await press(1)
    await expect.poll(removed).toEqual([key!.split('/').pop()])
})

test('T2065 an item more or less takes the question back, whichever button asked', async () => {
    const items = (change: string): Promise<unknown> => view.page.evaluate(`world.own = world.own.map((one) => one.id === 'garden' ? { ...one, items: ${change} } : one); publish()`)
    await openMenu('Roof garden')
    await entry('Delete').click()
    await asks()
    await items("[...one.items, item('new', 'Buy pots')]")
    await expect(deleteButton()).toHaveText('Delete', { timeout: 1_000 })
    await deleteButton().click()
    await asks()
    await items('one.items.slice(1)')
    await expect(deleteButton()).toHaveText('Delete', { timeout: 1_000 })
    // what changes in an item does not
    await deleteButton().click()
    await items("one.items.map((entry) => ({ ...entry, doneAt: 5 }))")
    await asks()
    expect(await removed()).toEqual([])
})

test('T2065 what was asked about is what is deleted: another name or other items, as many as before, ask again', async () => {
    for (const { title, set } of [
        { title: 'Roof garden', set: (to: string) => `{ own: world.own.map((one) => one.id === 'garden' ? { ...one, ${to} } : one) }` },
        { title: 'Workshop', set: (to: string) => `{ rev: world.rev + '+', theirs: world.theirs.map((one) => ({ ...one, ${to} })) }` }
    ]) {
        for (const to of ["items: one.items.map((entry, i) => i ? entry : item('other', 'Pay the deposit'))", "title: 'Keep this'"]) {
            await openMenu(title)
            await entry('Delete').click()
            await asks()
            await change(set(to))
            await expect(deleteButton()).toHaveText('Delete', { timeout: 1_000 })
            await deleteButton().click()
            await asks()
            expect(await removed()).toEqual([])
            await view.page.keyboard.press('Shift+Tab')
        }
    }
})

test('T2065 another Mac is sent the revision of the first press, whichever button that was', async () => {
    await openMenu('Workshop')
    await entry('Delete').click()
    await asks()
    // its deadline, say: nothing the question is about
    await change("{ hold: true, changed: true, rev: 'second' }")
    await expect.poll(() => view.page.evaluate('world.reads')).toBeGreaterThan(1)
    await asks()
    await deleteButton().click()
    await expect.poll(removed).toEqual([['shop', 'remove', 'seen']])
    await view.page.evaluate('world.answer()')
    await expect(by('checklist-owner-problem')).toHaveText('It was changed on Studio meanwhile.')
    await deleteButton().click()
    await asks()
    await change("{ rev: 'third' }")
    await expect.poll(() => view.page.evaluate('world.reads')).toBeGreaterThan(2)
    await deleteButton().click()
    await expect.poll(removed).toEqual([['shop', 'remove', 'seen'], ['shop', 'remove', 'second']])
})

test('T2065 in a narrow window the button that asks is on screen', async () => {
    await wide(500)
    await expect(by('checklist-panel')).toHaveAttribute('data-stacked', 'true')
    await openMenu('Roof garden')
    await entry('Delete').click()
    await asks()
    await expect(deleteButton()).toBeInViewport({ ratio: 1 })
    const box = (await deleteButton().boundingBox())!
    expect(await deleteButton().evaluate((el, at) => el.contains(document.elementFromPoint(at.x, at.y)), { x: box.x + box.width / 2, y: box.y + box.height / 2 })).toBe(true)
})

test('T2065 another Mac\'s is asked for once, and a refusal is said on it', async () => {
    await change('{ hold: true, changed: true }')
    await openMenu('Workshop')
    await entry('Delete').click()
    await asks()
    await deleteButton().click()
    await expect.poll(removed).toEqual([['shop', 'remove', 'seen']])
    // on its way: the row's menu brings no second one
    await openMenu('Workshop')
    await entry('Delete').click()
    await expect(deleteButton()).toBeDisabled()
    await view.page.evaluate('world.answer()')
    await expect(by('checklist-owner-problem')).toHaveText('It was changed on Studio meanwhile.')
    await expect(deleteButton()).toHaveText('Delete')
    await expect(checklistRow(view.page, 'Workshop')).toBeVisible()
    expect(await removed()).toHaveLength(1)
})

test('T2065 the menu closes with its row, when what is looked for or its name changes', async () => {
    await find().fill('garden')
    await openMenu('Roof garden')
    await change("{ own: world.own.map((one) => one.id === 'garden' ? { ...one, title: 'Orchard' } : one) }")
    await expect(rows()).toHaveCount(0)
    await expect(menu()).toHaveCount(0)
})

test('T2065 the menu of a checklist that went away does not come back with it', async () => {
    await openMenu('Workshop')
    await change('{ away: world.theirs, theirs: [] }')
    await expect(menu()).toHaveCount(0)
    await change('{ theirs: world.away }')
    await expect(checklistRow(view.page, 'Workshop')).toBeVisible()
    await expect(menu()).toHaveCount(0)
})

for (const { state, flags, why } of [
    { state: 'does not answer', flags: '{ reachable: false }', why: "Can't reach Studio" },
    { state: 'runs an older app', flags: '{ older: true }', why: 'older CLI Manager' },
    { state: 'is known through another', flags: '{ direct: false }', why: 'only through another Mac' }
]) {
    test(`T2065 a checklist of a Mac that ${state} is copied, not deleted`, async () => {
        await change(`{ mac: { ...world.mac, ...${flags} } }`)
        await openMenu('Workshop')
        await expect(entry('Delete')).toBeDisabled()
        await expect(entry('Delete').locator('..')).toHaveAttribute('title', new RegExp(why))
        await expect(entry('Copy Details')).toBeEnabled()
    })
}
