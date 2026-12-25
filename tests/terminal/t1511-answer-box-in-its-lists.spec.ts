import { test, expect, type Locator } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1511 — the answer box where it is really used, the checklist panel and the bot's list of the sidebar: Esc closes
 * either whatever has the keys, and an answer another Mac may have taken is not shown as one that did not go. What was
 * being typed in «Add an item…» stays with its own checklist until it was added.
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
let gone = false
let added: string[] = []
const adds: Array<{ text: string; end: (answer: unknown) => void }> = []
const listNow = () => ({ id: 'a', title: 'Release', client: 'app', createdAt: 1, updatedAt: 1, items: [itemNow(), ...added.map((text, n) => ({ id: 'added' + n, text, createdAt: 1 }))] })
const second = { id: 'b', title: 'Second', client: 'app', createdAt: 1, updatedAt: 1, items: [] }
const answered = async () => { state = (result as any).took === false ? state : 'working'; setTimeout(() => draw(), 0); return result }
const api = {
    getChecklists: async () => [],
    answerChecklistItem: answered,
    editOwnerChecklist: (_mac: string, _id: string, edit: { kind: string; text: string }) => edit.kind === 'add-item' ? new Promise((end) => adds.push({ text: edit.text, end })) : answered(),
    answerRemoteBotItem: answered,
    getOwnerChecklist: async (_mac: string, id: string) => ({ ok: true, value: { checklist: id === 'b' ? second : listNow(), revs: { rev: 'r', headRev: 'h', itemRevs: { one: 'i' } } } }),
    listRemoteBotItems: async () => ({ items: [{ checklistId: 'a', checklistTitle: 'Release', itemId: 'one', n: 1, text: 'Build', state, wait: null, ask: ask(), answer: null, closedAt: null }], problem: null, readAt: 1 })
}
Object.assign(window, {
    give: (given: unknown) => { result = given },
    adds, take: () => { gone = true; draw() },
    outside: [], has: (text: string) => { added = [...added, text]; draw() },
    api: new Proxy(api, { get: (all: any, name: string) => all[name] ?? (name.startsWith('on') ? () => () => {} : async () => null) })
})
const mac = { id: 'mini', name: 'Mini', hostIds: [], direct: true, reachable: true, older: false, asOf: null }
const hosts = [{ hostId: 'mini', hostName: 'Mini', host: 'mini', bots: [{ name: 'scout', sessionId: null, needsYou: 1, openItems: 1 }], problem: null }]
const nothing = () => {}
function Panel({ there }: { there: boolean }) {
    const [open, setOpen] = useState(false)
    const [index, setIndex] = useState(0)
    const onMini = (list: object) => ({ ...list, other: { mac, rev: 'r' + state + added.length, itemRevs: { one: 'i' }, project: null, assigneeNames: {}, sessionNames: {} } })
    const lists = there ? [onMini(listNow()), onMini(second)].slice(gone ? 1 : 0) : [listNow()]
    Object.assign(window, { follow: () => setIndex(1) })
    const nav = { checklists: lists, all: lists, current: lists[index], macs: [], onMac: null, setOnMac: nothing, index, page: () => setIndex((now) => 1 - now), select: nothing }
    return <><button onClick={() => setOpen(true)}>open</button>{open && <ChecklistPanel nav={nav as never} workspaces={[]} todayKey="2026-12-24" onClose={() => setOpen(false)} style={{ position: 'fixed', top: 60, left: 10, width: 320 }} />}</>
}
function Page() {
    const [, setDrawn] = useState(0)
    draw = () => setDrawn((n) => n + 1)
    if (location.hash !== '#bots') return <Panel there={location.hash === '#other'} />
    return <SidebarBots {...({ bots: [], root: '/b', remoteHosts: hosts, workspaces: [], allWorkspaces: [], hiddenBots: [], onHideBots: async () => null, openRequest: null, onOpenRequestDone: nothing, showWorktrees: true, onReload: nothing, onSelect: nothing, onRemoveSession: nothing, onScreenSessionIds: [], fontSize: 13 } as any)} />
}
window.addEventListener('keydown', (e) => (window as any).outside.push(e.key))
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
    await view.page.getByTestId('checklist-add-input').fill('write the caption')
    await view.page.getByTestId('checklist-set-due').click()
    await view.page.getByTestId('checklist-due-input').fill('2027-01-05')
    await expect(view.page.getByTestId('checklist-due-input')).toHaveCount(0)
    await expect(view.page.getByTestId('checklist-owner-problem')).toBeVisible()
    await view.page.keyboard.press('Escape')
    await expect(panel()).toHaveCount(0)
    await view.page.getByRole('button', { name: 'open', exact: true }).click()
    await expect(box()).toHaveValue('ship it')
    await expect(view.page.getByTestId('checklist-add-input')).toHaveValue('write the caption')
})

test.describe('an item being added on another Mac', () => {
    const add = (): Locator => view.page.getByTestId('checklist-add-input')
    const reopen = (): Promise<void> => view.page.getByRole('button', { name: 'open', exact: true }).click()
    const adds = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as { adds: Array<{ text: string }> }).adds.map((one) => one.text))
    const end = (n: number, answer: unknown): Promise<void> => view.page.evaluate(([at, given]) => (window as unknown as { adds: Array<{ end: (answer: unknown) => void }> }).adds[at as number].end(given), [n, answer] as [number, unknown])
    const has = (text: string): Promise<void> => view.page.evaluate((words) => (window as unknown as { has: (text: string) => void }).has(words), text)

    test('added after the panel was closed: not in the field when it opens again', async () => {
        await show('other')
        await add().fill('write the caption')
        await add().press('Enter')
        await box().press('Escape')
        await expect(panel()).toHaveCount(0)
        await end(0, { ok: true, value: null })
        await reopen()
        await expect(add()).toBeFocused()
        await expect(add()).toHaveValue('')
    })

    test('opened again while it is on its way: it is not sent twice, and goes once it was added', async () => {
        await show('other')
        await add().fill('write the caption')
        await add().press('Enter')
        await box().press('Escape')
        await reopen()
        await expect(add()).toHaveValue('write the caption')
        await add().press('Enter')
        await end(0, { ok: true, value: null })
        await expect(add()).toHaveValue('')
        expect(await adds()).toEqual(['write the caption'])
    })

    test('half written, it is not in the field of another checklist', async () => {
        await show('other')
        await add().fill('for Release')
        await box().press('Escape')
        await reopen()
        await view.page.getByTestId('checklist-next').click()
        await expect(view.page.getByTestId('checklist-title')).toHaveText('Second')
        await expect(add()).toHaveValue('')
        await add().fill('buy milk')
        await add().press('Enter')
        await view.page.getByTestId('checklist-next').click()
        await expect(add()).toHaveValue('for Release')
        expect(await adds()).toEqual(['buy milk'])
    })

    const call = (what: 'take' | 'follow'): Promise<void> => view.page.evaluate((name) => (window as unknown as Record<string, () => void>)[name](), what)
    const title = (): Locator => view.page.getByTestId('checklist-title')

    for (const [how, change] of [['it was deleted', 'take'], ['the panel follows a session', 'follow']] as const) {
        test(`the checklist changes while an item is typed, ${how}: the rest of the line goes nowhere`, async () => {
            await show('other')
            await add().click()
            await view.page.keyboard.type('draft the ')
            await call(change)
            await expect(title()).toHaveText('Second')
            await view.page.evaluate(() => { (window as unknown as { outside: string[] }).outside.length = 0 })
            await view.page.keyboard.type('caption')
            await view.page.keyboard.press('ArrowLeft')
            await view.page.keyboard.press('Enter')
            await expect(add()).toHaveValue('')
            await expect(title()).toHaveText('Second')
            expect(await adds()).toEqual([])
            expect(await view.page.evaluate(() => (window as unknown as { outside: string[] }).outside)).toEqual([])
            if (change === 'follow') {
                await view.page.getByTestId('checklist-next').click()
                await expect(add()).toHaveValue('draft the ')
            }
            await add().click()
            await view.page.keyboard.type('again')
            await expect(add()).toHaveValue(change === 'follow' ? 'draft the again' : 'again')
        })
    }

    test('arrows turn the page after a press on the items, also when the checklist had changed under a line', async () => {
        const item = (): Locator => view.page.getByTestId('checklist-items').getByText('Build', { exact: true })
        await show('other')
        await item().click()
        await view.page.keyboard.press('ArrowRight')
        await expect(title()).toHaveText('Second')

        await show('other')
        await add().click()
        await view.page.keyboard.type('draft the ')
        await call('follow')
        await expect(title()).toHaveText('Second')
        await view.page.keyboard.press('ArrowRight')
        await view.page.waitForTimeout(100)
        await expect(title()).toHaveText('Second')
        await view.page.getByTestId('checklist-items').click()
        await view.page.keyboard.press('ArrowRight')
        await expect(title()).toHaveText('Release')
    })

    test('it changes in the middle of a Korean syllable: none of it is in the next checklist', async () => {
        await show('other')
        await add().click()
        const keys = await view.page.context().newCDPSession(view.page)
        await keys.send('Input.insertText', { text: '사진 ' })
        await keys.send('Input.imeSetComposition', { text: '고르', selectionStart: 2, selectionEnd: 2 })
        await expect(add()).toHaveValue('사진 고르')
        await call('follow')
        await expect(title()).toHaveText('Second')
        await keys.send('Input.imeSetComposition', { text: '고르기', selectionStart: 3, selectionEnd: 3 })
        await keys.send('Input.insertText', { text: '고르기' })
        await view.page.keyboard.press('Enter')
        await expect(add()).toHaveValue('')
        expect(await adds()).toEqual([])
        await view.page.getByTestId('checklist-next').click()
        await expect(add()).toHaveValue('사진 고르')
        await keys.detach()
    })

    test('nobody knows whether it was added: it stays, until the checklist has one more that says the same', async () => {
        await show('other')
        await has('write the caption')
        await add().fill('write the caption')
        await add().press('Enter')
        await end(0, { ok: false, unknown: true, message: 'No answer came back from Mini.' })
        await expect(view.page.getByText('No answer came back from Mini.')).toBeVisible()
        await expect(add()).toHaveValue('write the caption')
        await box().press('Escape')
        await reopen()
        await expect(add()).toHaveValue('write the caption')
        await has('write the caption')
        await expect(add()).toHaveValue('')
    })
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
