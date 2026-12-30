import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1364 — Typing a checklist's deadline goes through dates that are not whole: the browser gives those as an empty
 * value, and the deadline must not be deleted for it. A field emptied on purpose, part by part or at once, clears it.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { DueEditor } from '@r/components/Checklists/DueEditor'

HTMLInputElement.prototype.showPicker = () => {}
const saved: Array<string | null> = []
Object.assign(window, { saved })
function Page() {
    const [due, setDue] = useState<string | undefined>('2027-01-31')
    const [open, setOpen] = useState(true)
    Object.assign(window, { setDue, close: () => setOpen(false) })
    return <>{open && <DueEditor due={due} now="2026-12-24 12:00" complete={false} onSave={(next) => saved.push(next)} />}<button>Elsewhere</button></>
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
    await view.page.getByTestId('checklist-due').click()
    await expect(field()).toBeFocused()
})
test.afterAll(async () => view.close())

const field = () => view.page.getByTestId('checklist-due-input')
const saved = (): Promise<Array<string | null>> => view.page.evaluate(() => (window as unknown as { saved: Array<string | null> }).saved)
const shows = (): Promise<unknown[]> => field().evaluate((input: HTMLInputElement) => [input.value, input.validity.badInput])
const eraseOnePart = async (): Promise<void> => {
    await view.page.keyboard.press('Backspace')
    expect(await shows()).toEqual(['', true])
}
const eraseEveryPart = async (): Promise<void> => {
    await eraseOnePart()
    for (const _ of ['the second part', 'the third part']) {
        await view.page.keyboard.press('Tab')
        await view.page.keyboard.press('Backspace')
    }
    await expect(field()).toBeFocused()
    expect(await shows()).toEqual(['', false])
}
const LEAVES = {
    Enter: () => view.page.keyboard.press('Enter'),
    'a press elsewhere': () => view.page.getByRole('button', { name: 'Elsewhere' }).click(),
    'the panel closing': () => view.page.evaluate(() => (window as unknown as { close: () => void }).close())
}

test('a pause while the date is half typed deletes nothing', async () => {
    await eraseOnePart()
    await view.page.waitForTimeout(900)
    expect(await saved()).toEqual([])
    await view.page.keyboard.press('Escape')
    await view.page.waitForTimeout(100)
    expect(await saved()).toEqual([])
})

for (const [how, leave] of Object.entries(LEAVES)) {
    test(`${how} with the date half typed deletes nothing`, async () => {
        await eraseOnePart()
        await leave()
        await expect(field()).toHaveCount(0)
        await view.page.waitForTimeout(900)
        expect(await saved()).toEqual([])
    })

    test(`month, day and year erased one by one, ${how} clears the deadline once`, async () => {
        await eraseEveryPart()
        await leave()
        await expect.poll(saved).toEqual([null])
        await view.page.waitForTimeout(900)
        expect(await saved()).toEqual([null])
    })
}

test('erased part by part and then Esc keeps the deadline', async () => {
    await eraseEveryPart()
    await view.page.keyboard.press('Escape')
    await view.page.waitForTimeout(900)
    expect(await saved()).toEqual([])
})

test('a part typed and erased in a field that had no date saves nothing over one an agent set meanwhile', async () => {
    await view.page.keyboard.press('Escape')
    await view.page.evaluate(() => (window as unknown as { setDue: (due?: string) => void }).setDue(undefined))
    await view.page.getByTestId('checklist-set-due').click()
    await expect(field()).toBeFocused()
    await view.page.keyboard.press('1')
    await view.page.keyboard.press('Backspace')
    await view.page.evaluate(() => (window as unknown as { setDue: (due?: string) => void }).setDue('2026-12-30'))
    await LEAVES['the panel closing']()
    await view.page.waitForTimeout(900)
    expect(await saved()).toEqual([])
})

test('a whole date is saved, and an emptied field clears the deadline', async () => {
    await field().fill('2027-02-15')
    await expect.poll(saved).toEqual(['2027-02-15'])
    await field().fill('')
    await expect.poll(saved).toEqual(['2027-02-15', null])
})
