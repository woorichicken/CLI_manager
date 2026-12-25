import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1533 — a checklist's deadline field that is left without a change changes nothing, also when someone else set the
 * deadline while it was open; and a day picked right before the panel is closed is saved. The real header chip and panel,
 * with this Mac's checklist «Release» and Mini's «Theirs»; `due` is what is stored, `sent` what the panel asked for.
 */

const HEADER = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { HeaderChecklists } from '@r/components/Checklists/HeaderChecklists'

localStorage.clear()
// the calendar would take the keys that are meant for the field
HTMLInputElement.prototype.showPicker = () => { throw new Error('no calendar') }
const world = { due: { a: null, b: null } as Record<string, string | null>, sent: [] as Array<string | null> }
const own = { id: 'a', title: 'Release', client: 'app', createdAt: 2, updatedAt: 1, items: [] }
const mac = { id: 'mini', name: 'Mini', hostIds: [], direct: true, reachable: true, older: false, asOf: null }
const rev = () => 'due ' + world.due.b
const ownNow = () => [{ ...own, ...(world.due.a ? { due: world.due.a } : {}) }]
const listeners = { own: new Set<(all: unknown[]) => void>(), theirs: new Set<() => void>() }
const set = (id: string, due: string | null) => {
    world.due[id] = due
    listeners.own.forEach((run) => run(ownNow()))
    listeners.theirs.forEach((run) => run())
}
Object.assign(window, { world, set, api: {
    getChecklists: async () => ownNow(),
    onChecklists: (run: (all: unknown[]) => void) => { listeners.own.add(run); return () => listeners.own.delete(run) },
    updateChecklist: async (_id: string, patch: { due: string | null }) => { world.sent.push(patch.due); set('a', patch.due); return true },
    getSharedWork: async (kind: string) => ({ macs: [mac], items: kind === 'checklist' ? [{ owner: 'mini', item: { id: 'b', title: 'Theirs', project: null, createdAt: 1, createdBy: 'app', due: world.due.b, rev: rev() } }] : [] }),
    onSharedWork: (run: () => void) => { listeners.theirs.add(run); return () => listeners.theirs.delete(run) },
    onHostCatalog: () => () => {},
    editOwnerChecklist: async (_mac: string, _id: string, edit: { due: string | null }, from: string) => {
        world.sent.push(edit.due)
        if (from !== rev()) return { ok: false, changed: true, message: 'It was changed on Mini meanwhile.' }
        set('b', edit.due)
        return { ok: true, value: { headRev: rev() } }
    },
    getOwnerChecklist: async () => ({ ok: true, value: { checklist: { ...own, id: 'b', title: 'Theirs', due: world.due.b ?? undefined }, revs: { rev: rev(), headRev: rev(), itemRevs: {} } } })
} })
function Header() {
    const [open, setOpen] = useState(false)
    return <><button data-testid="elsewhere">Elsewhere</button><HeaderChecklists open={open} onOpenChange={setOpen} compact={false} workspaces={[]} viewedSessionId={null} /></>
}
createRoot(document.getElementById('root')!).render(<Header />)
`

interface World { due: Record<string, string | null>; sent: Array<string | null> }

const THEIRS = '2027-01-09'
const MINE = '2027-01-05'
/** Longer than the field waits before it saves a day that was picked. */
const SAVED_BY_MS = 800
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(HEADER)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await by('checklist-chip').click()
    await expect(by('checklist-title')).toHaveText('Release')
    // the panel puts the keyboard there a moment after it opens, which would close a field opened before that
    await expect(by('checklist-add-input')).toBeFocused()
})
test.afterAll(async () => view.close())

const by = (id: string) => view.page.getByTestId(id)
const field = () => by('checklist-due-input')
const world = (): Promise<World> => view.page.evaluate(() => (window as unknown as { world: World }).world)
const someoneSets = (id: string, due: string | null): Promise<void> => view.page.evaluate(([list, day]) => (window as unknown as { set: (id: string, due: string | null) => void }).set(list!, day), [id, due])
const LISTS = [{ where: 'this Mac', id: 'a', show: async () => {} }, {
    where: 'another Mac', id: 'b', show: async () => {
        await by('checklist-next').click()
        await expect(by('checklist-title')).toHaveText('Theirs')
    }
}]
const openField = async ({ id, show }: (typeof LISTS)[number], due: string | null = null): Promise<void> => {
    await someoneSets(id, due)
    await show()
    await by(due ? 'checklist-due' : 'checklist-set-due').click()
    await expect(field()).toBeFocused()
}
const takeOutParts = async (count: number): Promise<void> => {
    for (let part = 0; part < count; part++) {
        if (part > 0) await view.page.keyboard.press('ArrowRight')
        await view.page.keyboard.press('Backspace')
    }
}

for (const list of LISTS) {
    for (const [how, leave] of [['Enter', () => field().press('Enter')], ['a press elsewhere in the panel', () => by('checklist-add-input').click()]] as const) {
        test(`T1533 ${list.where}: a deadline set while the empty field was open stays when it is left with ${how}`, async () => {
            await openField(list)
            await someoneSets(list.id, THEIRS)
            await leave()
            await expect(by('checklist-due')).toHaveAttribute('title', new RegExp(THEIRS))
            await view.page.waitForTimeout(SAVED_BY_MS)
            expect(await world()).toMatchObject({ due: { [list.id]: THEIRS }, sent: [] })
            await expect(by('checklist-owner-problem')).toHaveCount(0)
        })
    }

    test(`T1533 ${list.where}: a deadline taken off while the field was open is not put back`, async () => {
        await openField(list, MINE)
        await someoneSets(list.id, null)
        await field().press('Enter')
        await expect(by('checklist-set-due')).toBeVisible()
        expect(await world()).toMatchObject({ due: { [list.id]: null }, sent: [] })
    })

    test(`T1533 ${list.where}: a day picked right before a press outside the panel is saved, once`, async () => {
        await openField(list)
        await field().fill(MINE)
        await by('elsewhere').click()
        await expect(by('checklist-title')).toHaveCount(0)
        await expect.poll(async () => (await world()).due[list.id]).toBe(MINE)
        await view.page.waitForTimeout(SAVED_BY_MS)
        expect((await world()).sent).toEqual([MINE])
    })

    for (const [how, leave] of [['the panel closed', () => by('elsewhere').click()], ['Enter', () => field().press('Enter')], ['a press elsewhere in the panel', () => by('checklist-add-input').click()]] as const) {
        test(`T1533 ${list.where}: a day picked that was the deadline already is not saved over a later one, ended with ${how}`, async () => {
            await openField(list)
            await someoneSets(list.id, MINE)
            await field().fill(MINE)
            await view.page.waitForTimeout(SAVED_BY_MS)
            await someoneSets(list.id, THEIRS)
            await leave()
            await expect(field()).toHaveCount(0)
            await view.page.waitForTimeout(SAVED_BY_MS)
            expect(await world()).toMatchObject({ due: { [list.id]: THEIRS }, sent: [] })
        })
    }

    test(`T1533 ${list.where}: a day picked that was the deadline already, then the field emptied: that is sent`, async () => {
        await openField(list)
        await someoneSets(list.id, MINE)
        await field().fill(MINE)
        await view.page.waitForTimeout(SAVED_BY_MS)
        await field().fill('')
        await field().press('Enter')
        await expect(field()).toHaveCount(0)
        expect((await world()).sent).toEqual([null])
    })

    // in the real date field: its parts are month, day and year, in the order of the window's language
    for (const [how, leave] of [['left with Enter', () => field().press('Enter')], ['the panel closed under it', () => by('elsewhere').click()]] as const) {
        for (const parts of [1, 2]) {
            test(`T1533 ${list.where}: ${parts} of the 3 parts of the day taken out, ${how}: the deadline stays`, async () => {
                await openField(list, THEIRS)
                await takeOutParts(parts)
                await view.page.waitForTimeout(SAVED_BY_MS)
                await leave()
                await expect(field()).toHaveCount(0)
                await view.page.waitForTimeout(SAVED_BY_MS)
                expect(await world()).toMatchObject({ due: { [list.id]: THEIRS }, sent: [] })
            })
        }

        test(`T1533 ${list.where}: all parts of the day taken out, ${how}: the deadline is taken off`, async () => {
            await openField(list, THEIRS)
            await takeOutParts(3)
            await leave()
            await expect(field()).toHaveCount(0)
            await expect.poll(async () => (await world()).sent).toEqual([null])
            expect((await world()).due[list.id]).toBeNull()
        })
    }

    test(`T1533 ${list.where}: a day taken back with Esc is not saved when the panel closes`, async () => {
        await openField(list)
        await field().fill(MINE)
        await field().press('Escape')
        await expect(by('checklist-set-due')).toBeVisible()
        await by('elsewhere').click()
        await view.page.waitForTimeout(SAVED_BY_MS)
        expect((await world()).sent).toEqual([])
    })

    test(`T1533 ${list.where}: the day it had can be picked again after another one was saved, and the field emptied`, async () => {
        await openField(list, THEIRS)
        await field().fill(MINE)
        await expect.poll(async () => (await world()).due[list.id]).toBe(MINE)
        await field().fill(THEIRS)
        await expect.poll(async () => (await world()).due[list.id]).toBe(THEIRS)
        await field().fill('')
        await field().press('Enter')
        await expect(by('checklist-set-due')).toBeVisible()
        expect((await world()).sent).toEqual([MINE, THEIRS, null])
    })
}
