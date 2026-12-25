import { test, expect, type Locator } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1511 — the answer box where it is really used, the checklist panel and the bot's list of the sidebar: Esc closes
 * either whatever has the keys, and an answer another Mac may have taken is not shown as one that did not go.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChecklistPanel } from '@r/components/Checklists/ChecklistPanel'
import { SidebarBots } from '@r/components/Sidebar/SidebarBots'

document.hasFocus = () => true
let state = 'needs_you'
let result: unknown = { ok: true }
let draw = () => {}
const ask = () => ({ id: 'q1', text: 'Ship it?', replies: [], at: 1 })
const itemNow = () => ({ id: 'one', text: 'Build', createdAt: 1, status: state, assignee: { kind: 'bot', name: 'scout' }, ask: ask() })
const listNow = () => ({ id: 'a', title: 'Release', client: 'app', createdAt: 1, updatedAt: 1, items: [itemNow()] })
const answered = async () => { state = (result as any).took === false ? state : 'working'; setTimeout(() => draw(), 0); return result }
const api = {
    getChecklists: async () => [],
    answerChecklistItem: answered,
    editOwnerChecklist: answered,
    answerRemoteBotItem: answered,
    getOwnerChecklist: async () => ({ ok: true, value: { checklist: listNow(), revs: { rev: 'r', headRev: 'h', itemRevs: { one: 'i' } } } }),
    listRemoteBotItems: async () => ({ items: [{ checklistId: 'a', checklistTitle: 'Release', itemId: 'one', n: 1, text: 'Build', state, wait: null, ask: ask(), answer: null, closedAt: null }], problem: null, readAt: 1 })
}
Object.assign(window, {
    give: (given: unknown) => { result = given },
    api: new Proxy(api, { get: (all: any, name: string) => all[name] ?? (name.startsWith('on') ? () => () => {} : async () => null) })
})
const mac = { id: 'mini', name: 'Mini', hostIds: [], direct: true, reachable: true, older: false, asOf: null }
const hosts = [{ hostId: 'mini', hostName: 'Mini', host: 'mini', bots: [{ name: 'scout', sessionId: null, needsYou: 1, openItems: 1 }], problem: null }]
const nothing = () => {}
function Panel({ there }: { there: boolean }) {
    const [open, setOpen] = useState(false)
    const list = there ? { ...listNow(), other: { mac, rev: 'r' + state, itemRevs: { one: 'i' }, project: null, assigneeNames: {}, sessionNames: {} } } : listNow()
    const nav = { checklists: [list], all: [list], current: list, macs: [], onMac: null, setOnMac: nothing, index: 0, page: nothing, select: nothing }
    return <><button onClick={() => setOpen(true)}>open</button>{open && <ChecklistPanel nav={nav as never} workspaces={[]} todayKey="2026-12-24" onClose={() => setOpen(false)} style={{ position: 'fixed', top: 60, left: 10, width: 320 }} />}</>
}
function Page() {
    const [, setDrawn] = useState(0)
    draw = () => setDrawn((n) => n + 1)
    if (location.hash !== '#bots') return <Panel there={location.hash === '#other'} />
    return <SidebarBots {...({ bots: [], root: '/b', remoteHosts: hosts, workspaces: [], allWorkspaces: [], hiddenBots: [], onHideBots: async () => null, openRequest: null, onOpenRequestDone: nothing, showWorktrees: true, onReload: nothing, onSelect: nothing, onRemoveSession: nothing, onScreenSessionIds: [], fontSize: 13 } as any)} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(4_000)
})
test.afterAll(async () => view.close())

const box = (): Locator => view.page.getByTestId('checklist-item-answer-input')
const panel = (): Locator => view.page.getByTestId('checklist-panel')
const list = (): Locator => view.page.locator('[data-bot-items]')
type Where = 'here' | 'other' | 'bots'
const show = async (where: Where): Promise<void> => {
    await view.page.evaluate((hash) => { location.hash = hash }, where)
    await view.page.reload()
    if (where === 'bots') await view.page.locator('[data-sidebar-bot-items-button="needs-you"]').click()
    else {
        await view.page.getByRole('button', { name: 'open', exact: true }).click()
        // the panel puts the keys in its first field a moment after it opens
        await expect(view.page.getByTestId('checklist-add-input')).toBeFocused()
    }
    await expect(box()).toBeEnabled()
}
const give = (result: unknown): Promise<void> => view.page.evaluate((given) => (window as unknown as { give: (result: unknown) => void }).give(given), result)

for (const where of ['here', 'bots'] as const) {
    const holder = where === 'bots' ? list : panel
    test(`Esc closes ${where === 'bots' ? 'the bot’s list' : 'the checklist panel'}: from the answer box, after an answer took the box away, with the keys on nothing`, async () => {
        await show(where)
        await box().fill('yes')
        await view.page.keyboard.press('Escape')
        await expect(holder()).toHaveCount(0)

        await show(where)
        await box().fill('yes')
        await box().press('Enter')
        await expect(box()).toHaveCount(0)
        await view.page.keyboard.press('Escape')
        await expect(holder()).toHaveCount(0)

        await show(where)
        await view.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await view.page.keyboard.press('Escape')
        await expect(holder()).toHaveCount(0)
    })
}

test('what is half written at the bottom of the panel is there after an Esc in the answer box or on nothing; its own Esc drops it', async () => {
    const add = view.page.getByTestId('checklist-add-input')
    const open = view.page.getByRole('button', { name: 'open', exact: true })
    await show('here')
    await add.fill('write the caption')
    await box().press('Escape')
    await expect(panel()).toHaveCount(0)
    await open.click()
    await expect(add).toHaveValue('write the caption')
    await expect(add).toBeFocused()
    await view.page.evaluate(() => (document.activeElement as HTMLElement).blur())
    await view.page.keyboard.press('Escape')
    await expect(panel()).toHaveCount(0)
    await open.click()
    await expect(add).toHaveValue('write the caption')
    await expect(add).toBeFocused()
    await add.press('Escape')
    await expect(panel()).toHaveCount(0)
    await open.click()
    await expect(add).toHaveValue('')
})

test('Esc closes the checklist panel after a refused deadline took its field away, and the words in the box stay', async () => {
    await show('other')
    await give({ ok: false, took: false, changed: true, message: 'It was changed on Mini meanwhile.' })
    await box().fill('ship it')
    await view.page.getByTestId('checklist-set-due').click()
    await view.page.getByTestId('checklist-due-input').fill('2027-01-05')
    await expect(view.page.getByTestId('checklist-due-input')).toHaveCount(0)
    await expect(view.page.getByTestId('checklist-owner-problem')).toBeVisible()
    await view.page.keyboard.press('Escape')
    await expect(panel()).toHaveCount(0)
    await view.page.getByRole('button', { name: 'open', exact: true }).click()
    await expect(box()).toHaveValue('ship it')
})

for (const where of ['other', 'bots'] as const) {
    test(`an answer another Mac may have taken: to be checked, not «unsent» — ${where === 'bots' ? 'the bot’s list' : 'the checklist panel'}`, async () => {
        await show(where)
        await give({ ok: false, unknown: true, message: 'No answer came back from Mini.' })
        await box().fill('ship it')
        await box().press('Enter')
        await expect(view.page.getByTestId('checklist-item-answer-maybe')).toContainText('Check whether this answer went: ship it')
        await expect(view.page.getByTestId('checklist-item-answer-kept')).toHaveCount(0)
    })

    test(`one that Mac refused comes back to the box — ${where === 'bots' ? 'the bot’s list' : 'the checklist panel'}`, async () => {
        await show(where)
        await give({ ok: false, took: false, message: 'It was asked again.' })
        await box().fill('ship it')
        await box().press('Enter')
        await expect(view.page.getByText('It was asked again.').first()).toBeVisible()
        await expect(box()).toHaveValue('ship it')
        await expect(view.page.getByTestId('checklist-item-answer-maybe')).toHaveCount(0)
    })
}
