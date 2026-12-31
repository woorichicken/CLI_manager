import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2141 — Assign… says when no bot on this Mac has the name typed, and which ones it has. A bot that is made later can still be named. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { ItemAssignForm } from '@r/components/Checklists/ItemAssignForm'

const query = new URLSearchParams(location.search)
const names = (query.get('bots') ?? '').split(',').filter(Boolean)
const assigned = []
Object.assign(window, { assigned, names, api: { listBots: async () => { if (query.has('unread')) throw new Error('no answer'); await window.slow; return { root: '/bots', bots: names.map(name => ({ name })), incomplete: [] } } } })
createRoot(document.getElementById('root')).render(
    <ItemAssignForm draftKey="k" here={!query.has('elsewhere')} sessionNames={new Map([['s', 'Session']])} onDone={() => {}} onAssign={async who => { assigned.push(who); return { ok: true } }} />
)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const open = async (query: string): Promise<void> => {
    const url = new URL(view.page.url())
    url.search = query
    await view.page.goto(url.href)
}
const name = () => view.page.getByTestId('checklist-item-assign-bot')
const unknown = () => view.page.getByTestId('checklist-item-assign-unknown')
const assigned = () => view.page.evaluate(() => (window as unknown as { assigned: string[] }).assigned)

test('T2141 a mistyped name is said before it is assigned, a real one is not', async () => {
    await open('?bots=keeper,scout')
    await name().fill('keper')
    await expect(unknown()).toHaveText('No bot named “keper” on this Mac — it has keeper, scout.')
    await name().fill('keeper')
    await expect(unknown()).toHaveCount(0)
    await view.page.getByTestId('checklist-item-assign-save').click()
    await expect.poll(assigned).toEqual(['bot:keeper'])
})

test('T2141 many bots are not all listed, and none are said to be none', async () => {
    await open('?bots=a,b,c,d,e,f,g')
    await name().fill('z')
    await expect(unknown()).toHaveText('No bot named “z” on this Mac — it has a, b, c, d, e and 2 more.')
    await open('')
    await name().fill('z')
    await expect(unknown()).toHaveText('No bot named “z” on this Mac.')
    await view.page.getByTestId('checklist-item-assign-save').click()
    await expect.poll(assigned).toEqual(['bot:z'])
})

test('T2141 a bot made while the form is open is known, one taken away is not', async () => {
    await open('?bots=keeper')
    await name().fill('scou')
    await expect(unknown()).toHaveText('No bot named “scou” on this Mac — it has keeper.')
    await view.page.evaluate(() => (window as unknown as { names: string[] }).names.splice(0, 1, 'scout'))
    await name().fill('scout')
    await expect(unknown()).toHaveCount(0)
    await name().fill('keeper')
    await expect(unknown()).toHaveText('No bot named “keeper” on this Mac — it has scout.')
    await name().fill('')
    await expect(unknown()).toHaveCount(0)
})

test('T2141 what is said of one name is not left under the next one while the bots are asked for', async () => {
    await open('?bots=keeper')
    await name().fill('zzz')
    await expect(unknown()).toHaveText('No bot named “zzz” on this Mac — it has keeper.')
    await view.page.evaluate(() => {
        const page = window as unknown as { slow?: Promise<void>; answer: () => void }
        page.slow = new Promise((done) => { page.answer = done })
    })
    await name().fill('keeper')
    await expect(unknown()).toHaveCount(0)
    await name().fill('kee')
    await expect(unknown()).toHaveCount(0)
    await view.page.evaluate(() => (window as unknown as { answer: () => void }).answer())
    await expect(unknown()).toHaveText('No bot named “kee” on this Mac — it has keeper.')
})

for (const [why, query] of [['the checklist is on another Mac', '?bots=keeper&elsewhere'], ['the bots could not be read', '?bots=keeper&unread']]) {
    test(`T2141 nothing is claimed when ${why}`, async () => {
        await open(query)
        await name().fill('keper')
        await view.page.waitForTimeout(200)
        await expect(unknown()).toHaveCount(0)
    })
}
