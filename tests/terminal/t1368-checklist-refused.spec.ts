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

/**
 * The header's chip and the panel under it, and a Mac that keeps a checklist: `theirDue` is what is stored there, and its
 * revision is what the deadline is.
 */
const HEADER = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { HeaderChecklists } from '@r/components/Checklists/HeaderChecklists'

localStorage.clear()
// the calendar would take the keys that are meant for the field
HTMLInputElement.prototype.showPicker = () => { throw new Error('no calendar') }
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const world = { theirDue: null as string | null, asleep: false, answersIn: 0, copyIn: 0, ownGone: false, sent: [] as Array<string | null> }
const own = { id: 'a', title: 'Release', client: 'app', createdAt: 2, updatedAt: 1, items: [] }
const rev = () => 'due ' + world.theirDue
const mac = { id: 'mini', name: 'Mini', hostIds: [], direct: true, reachable: true, older: false, asOf: null }
const listeners = new Set<() => void>()
let copied = { due: world.theirDue, rev: rev() }
const tell = async () => { await wait(world.copyIn); copied = { due: world.theirDue, rev: rev() }; listeners.forEach((run) => run()) }
const update = async (due: string | null, from: string) => {
    world.sent.push(due)
    const taken = from === rev()
    if (taken && !world.asleep) { world.theirDue = due; void tell() }
    await wait(world.answersIn)
    if (world.asleep) return { ok: false, message: 'Mini is asleep.' }
    return taken ? { ok: true, value: { headRev: 'due ' + due } } : { ok: false, changed: true, message: 'It was changed on Mini meanwhile.' }
}
const api = {
    getChecklists: async () => [own],
    onChecklists: () => () => {},
    updateChecklist: async () => !world.ownGone,
    getSharedWork: async (kind: string) => ({ macs: [mac], items: kind === 'checklist' ? [{ owner: 'mini', item: { id: 'b', title: 'Theirs', project: null, createdAt: 1, createdBy: 'app', ...copied } }] : [] }),
    onSharedWork: (run: () => void) => { listeners.add(run); return () => listeners.delete(run) },
    onHostCatalog: () => () => {},
    editOwnerChecklist: (_mac: string, _id: string, edit: { due: string | null }, from: string) => update(edit.due, from),
    getOwnerChecklist: async () => ({ ok: true, value: { checklist: { ...own, id: 'b', title: 'Theirs', due: world.theirDue ?? undefined }, revs: { rev: rev(), headRev: rev(), itemRevs: {} } } })
}
Object.assign(window, { api, world, setThere: (due: string | null) => { world.theirDue = due; void tell() } })
function Header() {
    const [open, setOpen] = useState(false)
    return <HeaderChecklists open={open} onOpenChange={setOpen} compact={false} workspaces={[]} viewedSessionId={null} />
}
createRoot(document.getElementById('root')!).render(<Header />)
`

interface World {
    theirDue: string | null
    asleep: boolean
    /** How long its Mac takes to answer a change, and how long until the change shows here (ms). */
    answersIn: number
    copyIn: number
    ownGone: boolean
    sent: Array<string | null>
}

test.describe('a deadline refused because the checklist changed', () => {
    const MINE = '2027-01-05'
    const THEIRS = '2027-01-09'
    const NEXT = '2027-01-06'
    let header: ComponentPage

    test.beforeAll(async () => {
        header = await openComponentPage(HEADER)
        header.page.setDefaultTimeout(5_000)
    })
    test.beforeEach(async () => {
        await header.page.reload()
        await expect(header.page.getByTestId('checklist-chip')).toHaveAttribute('data-checklist-id', 'a')
        await header.page.getByTestId('checklist-chip').click()
        await expect(header.page.getByTestId('checklist-title')).toHaveText('Release')
        // the panel puts the keyboard there a moment after it opens, which would close a field opened before that
        await expect(header.page.getByTestId('checklist-add-input')).toBeFocused()
    })
    test.afterAll(async () => header.close())

    const by = (id: string) => header.page.getByTestId(id)
    const world = (): Promise<World> => header.page.evaluate(() => (window as unknown as { world: World }).world)
    const set = (more: Partial<World>): Promise<void> => header.page.evaluate((values) => void Object.assign((window as unknown as { world: World }).world, values), more)
    const someoneSets = (due: string | null): Promise<void> => header.page.evaluate((value) => (window as unknown as { setThere: (due: string | null) => void }).setThere(value), due)
    const field = () => by('checklist-due-input')
    const refusal = () => by('checklist-owner-problem')
    const openTheirs = async (due: string | null = null): Promise<void> => {
        await someoneSets(due)
        await by('checklist-next').click()
        await expect(by('checklist-title')).toHaveText('Theirs')
        await by(due ? 'checklist-due' : 'checklist-set-due').click()
        await expect(field()).toBeFocused()
    }
    const sent = async (count: number): Promise<void> => {
        await expect.poll(async () => (await world()).sent.length, { intervals: [20] }).toBe(count)
    }
    /** What someone else set is on the line and on the header's chip, and nothing says that my day was saved. */
    const theirsIsShown = async (): Promise<void> => {
        await expect(refusal()).toContainText('changed on Mini')
        await expect(field()).toHaveCount(0)
        await expect(by('checklist-due')).toHaveAttribute('title', new RegExp(THEIRS))
        await expect(by('checklist-chip')).toHaveAttribute('title', new RegExp(THEIRS))
        expect(await header.page.content()).not.toContain(MINE)
        expect((await world()).theirDue).toBe(THEIRS)
    }
    const keyboardIn = (): Promise<string | null | undefined> => header.page.evaluate(() => document.activeElement?.getAttribute('data-testid'))

    test('what it is now is shown instead of the day picked, and a day picked after that is saved', async () => {
        await openTheirs()
        await someoneSets(THEIRS)
        await field().fill(MINE)
        await theirsIsShown()
        expect(await keyboardIn()).toBe('checklist-owner-problem')
        // nothing more goes there from the field that closed
        await header.page.waitForTimeout(800)
        expect((await world()).sent).toEqual([MINE])

        await by('checklist-due').click()
        await expect(field()).toHaveValue(THEIRS)
        await field().fill(NEXT)
        await expect.poll(async () => (await world()).theirDue).toBe(NEXT)
        await expect(refusal()).toHaveCount(0)
        await expect(field()).toHaveValue(NEXT)
    })

    test('the same with the keyboard: the keys that come after it go nowhere', async () => {
        await openTheirs('2027-03-20')
        await set({ answersIn: 600 })
        await someoneSets(THEIRS)
        await header.page.keyboard.press('ArrowUp')
        await sent(1)
        await header.page.keyboard.press('ArrowUp')
        await theirsIsShown()
        for (const key of ['ArrowUp', 'ArrowRight', '7', 'Enter']) await header.page.keyboard.press(key)
        await header.page.waitForTimeout(800)
        await theirsIsShown()
        await expect(by('checklist-title')).toHaveText('Theirs')
        expect((await world()).sent).toHaveLength(1)

        await by('checklist-due').click()
        await expect(field()).toBeFocused()
        await header.page.keyboard.press('ArrowUp')
        await expect.poll(async () => (await world()).theirDue).not.toBe(THEIRS)
        await expect(refusal()).toHaveCount(0)
    })

    // still waiting to be sent when the refusal comes, or sent behind the one that is refused; or the field emptied
    for (const [what, answersIn, second] of [['another day', 300, NEXT], ['another day', 1500, NEXT], ['no day', 300, ''], ['no day', 1500, '']] as const) {
        test(`${what} chosen before the refusal of the one before it came, ${answersIn} ms later, is not put over it`, async () => {
            await openTheirs()
            await set({ answersIn })
            await someoneSets(THEIRS)
            await field().fill(MINE)
            await sent(1)
            await field().fill(second)
            await theirsIsShown()
            await header.page.waitForTimeout(800)
            await theirsIsShown()
            expect((await world()).sent).toEqual([MINE])
        })
    }

    test('the same day is sent again when it is picked with theirs in sight', async () => {
        await openTheirs()
        await someoneSets(THEIRS)
        await field().fill(MINE)
        await theirsIsShown()
        await by('checklist-due').click()
        await field().fill(MINE)
        await expect.poll(async () => (await world()).theirDue).toBe(MINE)
    })

    test('while the change is not known here yet, a field opened again is refused again', async () => {
        await openTheirs()
        await set({ copyIn: 2500 })
        await someoneSets(THEIRS)
        await field().fill(MINE)
        await expect(refusal()).toContainText('changed on Mini')
        await expect(by('checklist-set-due')).toBeVisible()
        expect(await header.page.content()).not.toContain(MINE)
        await by('checklist-set-due').click()
        await field().fill(NEXT)
        await sent(2)
        await theirsIsShown()
    })

    test('a field left and opened again before the refusal came closes too', async () => {
        await openTheirs()
        await set({ answersIn: 700, copyIn: 1200 })
        await someoneSets(THEIRS)
        await field().fill(MINE)
        await field().press('Enter')
        await by('checklist-set-due').click()
        await expect(field()).toBeVisible()
        await theirsIsShown()
        expect((await world()).sent).toEqual([MINE])
    })

    test('one opened again with theirs in sight stays open when the refusal comes, and the day picked is saved', async () => {
        await openTheirs()
        await set({ answersIn: 1500, copyIn: 200 })
        await someoneSets(THEIRS)
        await field().fill(MINE)
        await field().press('Enter')
        await expect(by('checklist-due')).toHaveAttribute('title', new RegExp(THEIRS))
        await by('checklist-due').click()
        await expect(field()).toHaveValue(THEIRS)
        await expect(refusal()).toHaveCount(0)
        await expect(refusal()).toContainText('changed on Mini')
        await header.page.waitForTimeout(200)
        await expect(field()).toHaveValue(THEIRS)
        await expect(field()).toBeFocused()
        await set({ answersIn: 0 })
        await field().fill(NEXT)
        await expect.poll(async () => (await world()).theirDue).toBe(NEXT)
        await expect(refusal()).toHaveCount(0)
    })

    test('the keyboard stays where the person types by now, and so do the words', async () => {
        await openTheirs()
        await set({ answersIn: 600 })
        await someoneSets(THEIRS)
        await field().fill(MINE)
        await by('checklist-add-input').click()
        await by('checklist-add-input').pressSequentially('One more')
        await theirsIsShown()
        await expect(by('checklist-add-input')).toBeFocused()
        await expect(by('checklist-add-input')).toHaveValue('One more')
    })

    test('only the field it is about closes, not that of another checklist', async () => {
        await openTheirs()
        await set({ answersIn: 900 })
        await someoneSets(THEIRS)
        await field().fill(MINE)
        await sent(1)
        await by('checklist-next').click()
        await expect(by('checklist-title')).toHaveText('Release')
        await by('checklist-set-due').click()
        await header.page.waitForTimeout(1200)
        await expect(field()).toBeFocused()
        await expect(refusal()).toHaveCount(0)
        await by('checklist-next').click()
        await theirsIsShown()
    })

    test('one that only did not reach the Mac stays in the field, and does not go over what is set there since', async () => {
        await openTheirs()
        await set({ asleep: true })
        await field().fill(MINE)
        await expect(refusal()).toContainText('asleep')
        await expect(field()).toHaveValue(MINE)
        await expect(field()).toBeFocused()
        await set({ asleep: false })
        await someoneSets(THEIRS)
        await field().fill(NEXT)
        await theirsIsShown()
    })

    test('this Mac\'s checklist that was deleted meanwhile: it says so, and the field is left as it is', async () => {
        await set({ ownGone: true })
        await by('checklist-set-due').click()
        await field().fill(MINE)
        await expect(refusal()).toContainText('did not go through')
        await expect(field()).toHaveValue(MINE)
        await field().press('Enter')
        await expect(by('checklist-set-due')).toBeVisible()
        expect(await header.page.content()).not.toContain(MINE)
    })
})
