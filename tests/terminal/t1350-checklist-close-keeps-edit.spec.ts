import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1350 — An edit in the checklist panel is saved however the panel goes away: a press outside it closes the panel
 * before the field is blurred, and the toggle key never blurs it. Esc still drops the edit, and a deadline field that was
 * only opened saves nothing: the deadline may have been set by an agent meanwhile.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChecklistPanel } from '@r/components/Checklists/ChecklistPanel'

HTMLInputElement.prototype.showPicker = () => {}
const calls: unknown[] = []
const say = (name: string) => async (...args: unknown[]) => { calls.push([name, ...args]); return true }
const list = (id: string) => ({ id, title: 'Release ' + id, client: 'app', createdAt: 1, updatedAt: 1, items: [{ id: id + '-one', text: 'Build', createdAt: 1 }, { id: id + '-two', text: 'Publish', createdAt: 1 }] })
Object.assign(window, { calls, api: { updateChecklist: say('update'), updateChecklistItem: say('item'), addChecklistItem: say('add'), removeChecklist: say('remove'), removeChecklistItem: say('remove-item') } })

function Page() {
    const [open, setOpen] = useState(true)
    const [index, setIndex] = useState(0)
    const [lists, setLists] = useState([list('a'), list('b')])
    Object.assign(window, {
        agentSetsDue: (due: string) => setLists((now) => now.map((entry) => (entry.id === 'a' ? { ...entry, due } : entry)))
    })
    Object.assign(window, { toggle: () => setOpen((now) => !now), show: setIndex })
    const nav = { checklists: lists, all: lists, current: lists[index], macs: [], onMac: null, setOnMac: () => {}, index, page: (step: number) => setIndex((now) => (now + step + 2) % 2), select: () => {} }
    return <div>
        <button id="outside" style={{ position: 'fixed', left: 600, top: 400 }}>Outside</button>
        {open && <ChecklistPanel nav={nav} workspaces={[]} todayKey="2026-12-24" onClose={() => setOpen(false)} style={{ position: 'fixed', top: 10, left: 10, width: 320 }} />}
    </div>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Call = [string, ...unknown[]]
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.getByTestId('checklist-panel')).toBeVisible()
    // the panel puts the keyboard here a moment after it opens: a field opened before that would lose it, and close
    await expect(view.page.getByTestId('checklist-add-input')).toBeFocused()
})
test.afterAll(async () => view.close())

const calls = (): Promise<Call[]> => view.page.evaluate(() => (window as unknown as { calls: Call[] }).calls)
const pressOutside = (): Promise<void> => view.page.mouse.click(620, 410)
const pressToggle = (): Promise<void> => view.page.evaluate(() => (window as unknown as { toggle: () => void }).toggle())
const showOther = (): Promise<void> => view.page.evaluate(() => (window as unknown as { show: (n: number) => void }).show(1))

const EDITS = {
    title: async () => {
        await view.page.getByTestId('checklist-title').dblclick()
        await view.page.getByTestId('checklist-title-input').fill('Release 1.62')
    },
    item: async () => {
        await view.page.getByTestId('checklist-item-text').first().dblclick()
        await view.page.getByTestId('checklist-item-input').fill('Build and notarize')
    },
    deadline: async () => {
        await view.page.getByTestId('checklist-set-due').click()
        await view.page.getByTestId('checklist-due-input').fill('2026-12-31')
    }
}
const SAVED: Record<keyof typeof EDITS, Call> = {
    title: ['update', 'a', { title: 'Release 1.62' }],
    item: ['item', 'a', 'a-one', { text: 'Build and notarize' }],
    deadline: ['update', 'a', { due: '2026-12-31' }]
}
const CLOSES = { 'a press outside': pressOutside, 'the toggle key': pressToggle, 'another checklist taking its place': showOther }

for (const field of Object.keys(EDITS) as Array<keyof typeof EDITS>) {
    for (const [how, leave] of Object.entries(CLOSES)) {
        test(`${field}: ${how} saves the edit once, on the checklist it was made on`, async () => {
            await EDITS[field]()
            await leave()
            await expect.poll(calls).toEqual([SAVED[field]])
            await view.page.waitForTimeout(800)
            expect(await calls()).toEqual([SAVED[field]])
        })
    }

    test(`${field}: Enter saves once, and closing after it saves nothing more`, async () => {
        await EDITS[field]()
        await view.page.keyboard.press('Enter')
        await expect.poll(calls).toEqual([SAVED[field]])
        await pressOutside()
        await view.page.waitForTimeout(800)
        expect(await calls()).toEqual([SAVED[field]])
    })

    test(`${field}: Esc drops the edit`, async () => {
        await EDITS[field]()
        await view.page.keyboard.press('Escape')
        await pressOutside()
        await view.page.waitForTimeout(800)
        expect(await calls()).toEqual([])
    })
}

const agentSetsDue = (due: string): Promise<void> => view.page.evaluate((day) => (window as unknown as { agentSetsDue: (due: string) => void }).agentSetsDue(day), due)
const pressAnotherField = (): Promise<void> => view.page.getByTestId('checklist-add-input').click()

for (const [was, field] of [[null, 'checklist-set-due'], ['2026-12-25', 'checklist-due']] as const) {
    for (const [how, leave] of Object.entries({ ...CLOSES, 'another field of the panel': pressAnotherField })) {
        test(`deadline ${was ?? 'not set'}: only opened, ${how} leaves the one an agent set meanwhile`, async () => {
            if (was) await agentSetsDue(was)
            await view.page.getByTestId(field).click()
            await expect(view.page.getByTestId('checklist-due-input')).toBeFocused()
            await agentSetsDue('2026-12-30')
            await leave()
            await expect(view.page.getByTestId('checklist-due-input')).toHaveCount(0)
            await view.page.waitForTimeout(800)
            expect(await calls()).toEqual([])
        })
    }
}

test('deadline: put back to what it was after another day was saved, and closed at once', async () => {
    await agentSetsDue('2026-12-25')
    await view.page.getByTestId('checklist-due').click()
    await view.page.getByTestId('checklist-due-input').fill('2026-12-31')
    await expect.poll(calls).toEqual([['update', 'a', { due: '2026-12-31' }]])
    await view.page.getByTestId('checklist-due-input').fill('2026-12-25')
    await pressOutside()
    await expect.poll(calls).toEqual([['update', 'a', { due: '2026-12-31' }], ['update', 'a', { due: '2026-12-25' }]])
})

test('deadline: chosen and saved, then changed by an agent, and closed: nothing more is sent', async () => {
    await view.page.getByTestId('checklist-set-due').click()
    await view.page.getByTestId('checklist-due-input').fill('2026-12-31')
    await expect.poll(calls).toEqual([['update', 'a', { due: '2026-12-31' }]])
    await agentSetsDue('2027-01-05')
    await pressOutside()
    await view.page.waitForTimeout(800)
    expect(await calls()).toEqual([['update', 'a', { due: '2026-12-31' }]])
})
