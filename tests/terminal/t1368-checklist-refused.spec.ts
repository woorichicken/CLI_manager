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
const asked: string[] = []
Object.assign(window, { makeRoom: () => { full = false }, api: { addChecklistItem: async (id: string) => { if (!second) return !full; if (id !== 'a') return true; await new Promise((resolve) => setTimeout(resolve, 300)); return false }, editOwnerChecklist: async (_mac: string, _id: string, edit: { kind: string }, rev?: string) => { if (edit.kind !== 'item') return new Promise(() => {}); asked.push(rev + ''); if (asleep) return { ok: false, message: 'Mini is asleep.' }; return rev === revNow ? { ok: true } : { ok: false, changed: true, message: 'It was changed on Mini meanwhile.' } }, getOwnerChecklist: async () => ({ ok: false, message: 'no answer' }) } })
const own = { id: 'a', title: 'Release', client: 'app', createdAt: 1, updatedAt: 1, items: [{ id: 'one', text: 'Build', createdAt: 1 }] }
const mac = { id: 'mini', name: 'Mini', hostIds: [], direct: true, get reachable() { return reach }, older: false, asOf: null }
const theirs = { ...own, id: 'b', title: 'Theirs', other: { mac, rev: 'r', itemRevs: { one: 'i' }, project: null, assigneeNames: {}, sessionNames: {} } }
function Page() {
    const [index, setIndex] = useState(0)
    const [sameId, setSameId] = useState(false)
    const [twoOwn, setTwoOwn] = useState(false)
    Object.assign(window, { twin: () => { reach = true; setSameId(true) }, secondOwn: () => { second = true; setTwoOwn(true) } })
    const [itemRev, setItemRev] = useState('i')
    Object.assign(window, { asked, reachMini: () => { reach = true; setItemRev((now) => now + '') }, sleep: () => { asleep = true }, wake: () => { asleep = false }, changeThere: () => { revNow = 'i' + (Number(revNow.slice(1) || 1) + 1) }, showChange: () => setItemRev(revNow) })
    const lists = [own, twoOwn ? { ...own, id: 'c', title: 'Next' } : sameId ? { ...theirs, id: own.id } : { ...theirs, other: { ...theirs.other, itemRevs: { one: itemRev } } }]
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
