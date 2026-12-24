import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1368 — A change a checklist refused says so on that checklist and keeps the words: this Mac's when it is full, another
 * Mac's when the item changed there meanwhile. Two Macs can hold checklists of the same id.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChecklistPanel } from '@r/components/Checklists/ChecklistPanel'

let full = true
let second = false
let reach = false
let revNow = 'i'
let asleep = false
let readable = false
let headNow = 'h1'
let slow = 0
const asked: string[] = []
const updateHead = async (rev?: string) => {
    asked.push(rev + '')
    const taken = rev === headNow
    await new Promise((resolve) => setTimeout(resolve, slow))
    if (asleep) return { ok: false, message: 'Mini is asleep.' }
    if (!taken) return { ok: false, changed: true, message: 'It was changed on Mini meanwhile.' }
    headNow += '+'
    return { ok: true, value: { headRev: headNow } }
}
Object.assign(window, { makeRoom: () => { full = false }, api: { addChecklistItem: async (id: string) => { if (!second) return !full; if (id !== 'a') return true; await new Promise((resolve) => setTimeout(resolve, 300)); return false }, editOwnerChecklist: async (_mac: string, _id: string, edit: { kind: string }, rev?: string) => { if (edit.kind === 'update') return updateHead(rev); if (edit.kind !== 'item') return new Promise(() => {}); asked.push(rev + ''); if (asleep) return { ok: false, message: 'Mini is asleep.' }; return rev === revNow ? { ok: true } : { ok: false, changed: true, message: 'It was changed on Mini meanwhile.' } }, getOwnerChecklist: async () => readable ? { ok: true, value: { checklist: { ...own, id: 'b', title: 'Theirs' }, revs: { rev: headNow, headRev: headNow, itemRevs: { one: 'i' } } } } : { ok: false, message: 'no answer' } } })
const own = { id: 'a', title: 'Release', client: 'app', createdAt: 1, updatedAt: 1, items: [{ id: 'one', text: 'Build', createdAt: 1 }] }
const mac = { id: 'mini', name: 'Mini', hostIds: [], direct: true, get reachable() { return reach }, older: false, asOf: null }
const theirs = { ...own, id: 'b', title: 'Theirs', other: { mac, rev: 'r', itemRevs: { one: 'i' }, project: null, assigneeNames: {}, sessionNames: {} } }
function Page() {
    const [index, setIndex] = useState(0)
    const [sameId, setSameId] = useState(false)
    const [twoOwn, setTwoOwn] = useState(false)
    Object.assign(window, { twin: () => { reach = true; setSameId(true) }, secondOwn: () => { second = true; setTwoOwn(true) } })
    const [itemRev, setItemRev] = useState('i')
    const [listRev, setListRev] = useState('r')
    Object.assign(window, { readMini: () => { reach = true; readable = true; setListRev('h1') }, slowMini: (ms: number) => { slow = ms }, changeHead: () => { headNow = 'h' + (parseInt(headNow.slice(1)) + 1) }, showHead: () => setListRev(headNow) })
    Object.assign(window, { asked, reachMini: () => { reach = true; setItemRev((now) => now + '') }, sleep: () => { asleep = true }, wake: () => { asleep = false }, changeThere: () => { revNow = 'i' + (Number(revNow.slice(1) || 1) + 1) }, showChange: () => setItemRev(revNow) })
    const lists = [own, twoOwn ? { ...own, id: 'c', title: 'Next' } : sameId ? { ...theirs, id: own.id } : { ...theirs, other: { ...theirs.other, rev: listRev, itemRevs: { one: itemRev } } }]
    const nav = { checklists: lists, all: lists, current: lists[index], macs: [], onMac: null, setOnMac: () => {}, index, page: () => setIndex((now) => 1 - now), select: () => {} }
    return <ChecklistPanel nav={nav as never} workspaces={[]} todayKey="2026-12-24" onClose={() => {}} style={{ position: 'fixed', top: 10, left: 10, width: 320 }} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Release')
})
test.afterAll(async () => view.close())

test('an item the full checklist does not take stays in the box, with the reason', async () => {
    const box = view.page.getByTestId('checklist-add-input')
    await box.fill('One more')
    await box.press('Enter')
    await expect(view.page.getByTestId('checklist-owner-problem')).toContainText(/not added/)
    await expect(box).toHaveValue('One more')
    await view.page.evaluate(() => (window as unknown as { makeRoom: () => void }).makeRoom())
    await box.press('Enter')
    await expect(box).toHaveValue('')
    await expect(view.page.getByTestId('checklist-owner-problem')).toHaveCount(0)
})

test('a refusal is not shown under another Mac\'s checklist of the same id', async () => {
    await view.page.evaluate(() => (window as unknown as { twin: () => void }).twin())
    await view.page.getByTestId('checklist-add-input').fill('One more')
    await view.page.getByTestId('checklist-add-input').press('Enter')
    await expect(view.page.getByTestId('checklist-owner-problem')).toContainText(/not added/)
    await view.page.getByTestId('checklist-next').click()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Theirs')
    await expect(view.page.getByText(/not added/)).toHaveCount(0)
})

test('nor is another Mac\'s refusal under this Mac\'s checklist of the same id', async () => {
    await view.page.evaluate(() => {
        const page = window as unknown as { twin: () => void; changeThere: () => void }
        page.twin()
        page.changeThere()
    })
    await view.page.getByTestId('checklist-next').click()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Theirs')
    await view.page.getByTestId('checklist-item-check').click()
    await expect(view.page.getByTestId('checklist-owner-problem')).toContainText('changed on Mini')
    await view.page.getByTestId('checklist-next').click()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Release')
    await expect(view.page.getByText(/changed on Mini/)).toHaveCount(0)
})

test('a refusal that came while another checklist was shown is still there on the way back', async () => {
    const box = view.page.getByTestId('checklist-add-input')
    await view.page.evaluate(() => (window as unknown as { secondOwn: () => void }).secondOwn())
    await box.fill('One more')
    await box.press('Enter')
    await view.page.getByTestId('checklist-next').click()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Next')
    await view.page.waitForTimeout(500)
    await box.fill('Something else')
    await box.press('Enter')
    await expect(box).toHaveValue('')
    await view.page.getByTestId('checklist-next').click()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Release')
    await expect(view.page.getByTestId('checklist-owner-problem')).toContainText(/not added/)
})

test('what is waited for on another Mac does not lock this Mac\'s checklist of the same id', async () => {
    const box = view.page.getByTestId('checklist-add-input')
    await view.page.evaluate(() => {
        const page = window as unknown as { twin: () => void; makeRoom: () => void }
        page.twin()
        page.makeRoom()
    })
    await view.page.getByTestId('checklist-next').click()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Theirs')
    await box.fill('For the Mini')
    await box.press('Enter')
    await view.page.getByTestId('checklist-next').click()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Release')
    await box.fill('For this Mac')
    await box.press('Enter')
    await expect(box).toHaveValue('')
})

test('an assignment refused because the item changed goes through when tried again on what is shown now', async () => {
    const call = (what: string): Promise<void> => view.page.evaluate((name) => (window as unknown as Record<string, () => void>)[name](), what)
    await call('reachMini')
    await view.page.getByTestId('checklist-next').click()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Theirs')
    await view.page.locator('[data-checklist-item="one"]').click({ button: 'right' })
    await view.page.getByTestId('checklist-item-assign-bot').fill('release-bot')
    await call('changeThere')
    await view.page.getByTestId('checklist-item-assign-save').click()
    await expect(view.page.getByTestId('checklist-item-assign')).toContainText('changed on Mini')
    await call('showChange')
    await view.page.getByTestId('checklist-item-assign-save').click()
    await expect(view.page.getByTestId('checklist-item-assign')).toHaveCount(0)
    expect(await view.page.evaluate(() => (window as unknown as { asked: string[] }).asked)).toEqual(['i', 'i2'])
})

test('an assignment that did not reach the Mac is not put over what someone else set there since', async () => {
    const call = (what: string): Promise<void> => view.page.evaluate((name) => (window as unknown as Record<string, () => void>)[name](), what)
    const form = view.page.getByTestId('checklist-item-assign')
    await call('reachMini')
    await call('sleep')
    await view.page.getByTestId('checklist-next').click()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Theirs')
    await view.page.locator('[data-checklist-item="one"]').click({ button: 'right' })
    await view.page.getByTestId('checklist-item-assign-bot').fill('release-bot')
    await view.page.getByTestId('checklist-item-assign-save').click()
    await expect(form).toContainText('asleep')
    await call('wake')
    await call('changeThere')
    await call('showChange')
    await view.page.getByTestId('checklist-item-assign-save').click()
    await expect(form).toContainText('changed on Mini')
    await view.page.getByTestId('checklist-item-assign-save').click()
    await expect(form).toHaveCount(0)
    expect(await view.page.evaluate(() => (window as unknown as { asked: string[] }).asked)).toEqual(['i', 'i', 'i2'])
})

test('nor one that did not reach it after the person was told of an earlier change', async () => {
    const call = (what: string): Promise<void> => view.page.evaluate((name) => (window as unknown as Record<string, () => void>)[name](), what)
    const form = view.page.getByTestId('checklist-item-assign')
    const assign = (): Promise<void> => view.page.getByTestId('checklist-item-assign-save').click()
    const someoneElse = async (): Promise<void> => {
        await call('changeThere')
        await call('showChange')
    }
    await call('reachMini')
    await view.page.getByTestId('checklist-next').click()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Theirs')
    await view.page.locator('[data-checklist-item="one"]').click({ button: 'right' })
    await view.page.getByTestId('checklist-item-assign-bot').fill('release-bot')
    await someoneElse()
    await assign()
    await expect(form).toContainText('changed on Mini')
    await call('sleep')
    await assign()
    await expect(form).toContainText('asleep')
    await call('wake')
    await someoneElse()
    await assign()
    await expect(form).toContainText('changed on Mini')
    expect(await view.page.evaluate(() => (window as unknown as { asked: string[] }).asked)).toEqual(['i', 'i2', 'i2'])
})

const call = (what: string): Promise<void> => view.page.evaluate((name) => (window as unknown as Record<string, () => void>)[name](), what)
const askedWith = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as { asked: string[] }).asked)
const refusal = () => view.page.getByTestId('checklist-owner-problem')
/** The other Mac's checklist, read whole, with its deadline open. */
const openDue = async (): Promise<void> => {
    await call('readMini')
    await view.page.getByTestId('checklist-next').click()
    await expect(view.page.getByTestId('checklist-title')).toHaveText('Theirs')
    await view.page.getByTestId('checklist-set-due').click()
}
const pickDue = (day: string): Promise<void> => view.page.getByTestId('checklist-due-input').fill(day)
/** Someone changes the checklist on its Mac, and the panel shows it. */
const changedThere = async (): Promise<void> => {
    await call('changeHead')
    await call('showHead')
    await view.page.waitForTimeout(100)
}

test('a deadline refused because the checklist changed goes through when another day is picked', async () => {
    await openDue()
    await changedThere()
    await pickDue('2027-01-05')
    await expect(refusal()).toContainText('changed on Mini')
    await pickDue('2027-01-06')
    await expect.poll(askedWith).toEqual(['h1', 'h2'])
    await expect(refusal()).toHaveCount(0)
})

test('a deadline that did not reach the Mac is not put over what someone else set there since', async () => {
    await openDue()
    await call('sleep')
    await pickDue('2027-01-05')
    await expect(refusal()).toContainText('asleep')
    await call('wake')
    await changedThere()
    await pickDue('2027-01-06')
    await expect(refusal()).toContainText('changed on Mini')
    await pickDue('2027-01-07')
    await expect.poll(askedWith).toEqual(['h1', 'h1', 'h2'])
})

const slowMini = (ms: number): Promise<void> => view.page.evaluate((wait) => (window as unknown as { slowMini: (ms: number) => void }).slowMini(wait), ms)
// the refusal comes after the second day is saved, or while that day still waits to be
for (const answersIn of [1500, 400]) {
    test(`nor is a day picked before the refusal of the one before it came, ${answersIn} ms later`, async () => {
        await openDue()
        await slowMini(answersIn)
        await changedThere()
        await pickDue('2027-01-05')
        await expect.poll(askedWith, { intervals: [20] }).toHaveLength(1)
        await pickDue('2027-01-06')
        await expect.poll(askedWith, { timeout: 5_000 }).toHaveLength(2)
        await view.page.waitForTimeout(answersIn + 200)
        expect(await askedWith()).toEqual(['h1', 'h1'])
        await expect(refusal()).toContainText('changed on Mini')
        // told by now, the next day is about what is shown
        await pickDue('2027-01-07')
        await expect.poll(askedWith, { timeout: 5_000 }).toEqual(['h1', 'h1', 'h2'])
        await expect(refusal()).toHaveCount(0, { timeout: 5_000 })
    })
}

test('nor is one picked while the day before it is still asked about, when the first refusal is off the panel again', async () => {
    await openDue()
    await slowMini(1500)
    await changedThere()
    await pickDue('2027-01-05')
    await expect.poll(askedWith).toHaveLength(1)
    await pickDue('2027-01-06')
    await expect.poll(askedWith).toHaveLength(2)
    await expect(refusal()).toHaveCount(0)
    await pickDue('2027-01-07')
    await expect.poll(askedWith, { timeout: 5_000 }).toEqual(['h1', 'h1', 'h1'])
    await expect(refusal()).toContainText('changed on Mini')
    await pickDue('2027-01-08')
    await expect.poll(askedWith, { timeout: 5_000 }).toEqual(['h1', 'h1', 'h1', 'h2'])
    // that one is taken; what someone else sets after it is not gone over either
    await view.page.waitForTimeout(1700)
    await changedThere()
    await pickDue('2027-01-09')
    await expect.poll(askedWith, { timeout: 5_000 }).toEqual(['h1', 'h1', 'h1', 'h2', 'h2+'])
    await expect(refusal()).toContainText('changed on Mini')
})
