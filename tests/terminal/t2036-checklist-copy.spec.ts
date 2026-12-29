import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { activateSession, closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'
import { CHECKLISTS_VIEW, pickChecklist } from './fixtures/checklists-view'
import { openComponentPage } from './fixtures/component-page'
import { checklistForAgent } from '../../src/renderer/src/utils/checklistForAgent'

const list = (id: string, title: string, tasks: string[], tags: string[]) => ({
    id, title, client: 'app', createdAt: 1, updatedAt: 1, workspaceId: 'studio', tags,
    items: tasks.map((text, i) => ({ id: id + i, text, createdAt: 1, doneAt: i ? undefined : 2 }))
})
const trip = list('trip', 'Island trip', ['Book ferry', 'Pack lunch', 'Print map', 'Borrow tent', 'Check tide'], ['weekend'])
const garden = list('garden', 'Roof garden', ['Sow basil', 'Water plants'], ['home'])
const book = list('book', 'Book club', ['Pick a novel', 'Send invites'], ['weekend'])
const lists = [trip, garden, book, list('art', 'Art class', ['Bring paper', 'Find brushes'], []), list('tea', 'Tea party', ['Order tea'], [])]
const toggle = (page: Page, title: string) => page.getByRole('checkbox', { name: 'Select ' + title, exact: true })
const item = (page: Page, text: string) => page.getByTestId('checklist-item-text').filter({ hasText: text })
const bar = (page: Page) => page.getByRole('toolbar', { name: /Selected (checklists|items)/ })
const action = (page: Page, name: string) => bar(page).getByRole('button', { name, exact: true })
const primary = process.platform === 'darwin' ? 'Meta' : 'Control'

test('T2036 select checklists in pick order and items in screen order in the app', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-'))
    const ctx = await launchAppWithWorkspaces([{ id: 'studio', name: 'Studio', path: home, sessions: [{ id: 'desk', name: 'Sketches' }] }], {
        settings: { showHomeWorkspace: false, portMonitorEnabled: false },
        config: { checklists: lists }, env: { CLIMANAGER_HOME: home, CODEX_HOME: path.join(home, 'codex') }
    })
    const { page, app } = ctx
    const read = () => app.evaluate(({ clipboard }) => clipboard.readText())
    const before = await read()
    let copying = false
    const capture = async (name: string) => {
        if (!process.env.T2036_SHOTS) return
        for (const width of [1200, 900, 640]) {
            await resizeMainWindow(app, width, 800)
            await page.mouse.move(1, 1)
            await page.waitForTimeout(300)
            await page.screenshot({ path: path.join(process.env.T2036_SHOTS, name + '-' + width + '.png') })
            if (name !== 'before') {
                expect(await bar(page).evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight)).toBe(true)
                const selected = name === 'items-after' ? '[data-testid="checklist-item-text"][aria-pressed=true]' : '[data-testid="checklist-list"] input:checked'
                for (const row of await page.locator(selected).all()) await expect(row).toBeInViewport({ ratio: 1 })
            }
        }
        await resizeMainWindow(app, 1200, 800)
    }
    try {
        await resizeMainWindow(app, 1200, 800)
        await activateSession(page, 'Sketches')
        await page.getByTestId('checklist-chip').click()
        await expect(page.getByTestId('checklist-add-input')).toBeFocused()
        if (process.env.T2036_BEFORE) await capture('before')
        const first = toggle(page, trip.title)
        await page.mouse.move(1, 1)
        await expect(first).toHaveCSS('opacity', '0', { timeout: 2000 })
        await pickChecklist(page, trip.title)
        await expect(page.getByTestId('checklist-title')).toHaveText(trip.title)
        await page.mouse.move(1, 1)
        await page.getByTestId('checklist-new').focus()
        await page.keyboard.press('Tab')
        await expect(page.getByTestId('checklist-tag-filter')).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(first).toBeFocused()
        await expect(first).toHaveCSS('opacity', '1')
        await page.keyboard.press('Space')
        await expect(toggle(page, garden.title)).toHaveCSS('opacity', '1')
        await page.keyboard.press('Escape')
        await expect(bar(page)).toHaveCount(0)
        await page.getByTestId('checklist-row').filter({ hasText: book.title }).hover()
        await expect(toggle(page, book.title)).toHaveCSS('opacity', '1')
        for (const entry of [book, trip, garden]) await toggle(page, entry.title).check()
        await expect(page.getByTestId('checklist-title')).toHaveText(trip.title)
        await capture('lists-after')
        copying = true
        await action(page, 'Copy').press('Enter')
        await expect(bar(page).getByRole('status')).toContainText('Copied')
        expect(await read()).toEqual([book, trip, garden].map(entry => [entry.title, ...entry.items.map(i => (i.doneAt ? '[x] ' : '[ ] ') + i.text)].join('\n')).join('\n\n'))
        await page.getByTestId('checklist-tag-filter').selectOption('weekend')
        await expect(bar(page)).toContainText('2 selected')
        await expect(bar(page)).toContainText('1 hidden by filter')
        await action(page, 'Copy for agent').click()
        await expect.poll(read).toEqual([book, trip].map(entry => checklistForAgent(entry, 'Studio')).join('\n\n'))
        await page.getByTestId('checklist-tag-filter').selectOption('')
        await pickChecklist(page, garden.title)
        await expect(bar(page)).toContainText('3 selected')
        await pickChecklist(page, trip.title)
        const lunch = item(page, 'Pack lunch')
        await lunch.click({ modifiers: [primary] })
        await item(page, 'Borrow tent').click({ modifiers: ['Shift'] })
        await expect(bar(page)).toHaveAccessibleName('Selected items')
        await expect(bar(page)).toContainText('3 selected')
        await expect(first).not.toBeChecked()
        expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('')
        await capture('items-after')
        await item(page, 'Print map').press('Space')
        await expect(item(page, 'Print map')).toHaveAttribute('aria-pressed', 'false')
        await expect(lunch).toHaveAttribute('aria-pressed', 'true')
        await action(page, 'Copy for agent').click()
        const full = checklistForAgent(trip, 'Studio')
        await expect.poll(read).toEqual(full.split('\n').filter(line => !/^[135]\. /.test(line)).join('\n'))
        await action(page, 'Copy').click()
        await expect.poll(read).toBe('[ ] Pack lunch\n[ ] Borrow tent')
        await lunch.dblclick()
        await page.getByTestId('checklist-item-input').press('Escape')
        await lunch.click({ button: 'right' })
        await expect(page.getByTestId('checklist-item-assign')).toBeVisible()
        await page.getByTestId('checklist-item-check').nth(1).check()
        await expect(lunch).toHaveAttribute('aria-pressed', 'true')
        await pickChecklist(page, book.title)
        await expect(bar(page)).toHaveCount(0)
        await item(page, 'Send invites').press('Space')
        await first.check()
        await expect(bar(page)).toHaveAccessibleName('Selected checklists')
        await toggle(page, garden.title).check()
        await pickChecklist(page, garden.title)
        await page.getByTestId('checklist-delete').click()
        await page.getByTestId('checklist-delete').click()
        await expect(bar(page)).toContainText('1 selected')
        await page.getByTestId('checklist-chip').click()
        await page.getByTestId('checklist-chip').click()
        await expect(first).not.toBeChecked()
        await expect(bar(page)).toHaveCount(0)
    } finally {
        if (copying) await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), before)
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})

const entryForMac = (overrides: { direct?: boolean; reachable?: boolean; older?: boolean } = {}) => `
import '@r/design/tokens.css'
import { createRoot } from 'react-dom/client'
${CHECKLISTS_VIEW}
localStorage.clear()
const [local, other] = ${JSON.stringify([trip, garden])}
const mac = { id: 'sun', name: 'Sun', hostIds: ['sun'], direct: true, reachable: true, older: false, ...${JSON.stringify(overrides)} }
let publish
window.reorder = () => publish([{ ...local, items: [local.items[3], local.items[0], local.items[2]] }, other])
window.writes = []
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
    if (window.denied) throw new Error('Denied')
    window.writes.push(text)
} } })
window.api = {
    getChecklists: async () => [local, other],
    onChecklists: cb => { publish = cb; return () => {} },
    onSharedWork: () => () => {}, onHostCatalog: () => () => {},
    getSharedWork: async kind => ({ macs: [mac], items: [{ owner: mac.id, item: kind === 'checklist'
        ? { id: local.id, title: 'River…', project: 'Forest', createdAt: 1, createdBy: 'app', rev: 'r' }
        : { id: 'fish', checklistId: local.id, text: 'Partial…', n: 1, doneAt: null, rev: 'i' } }] }),
    getOwnerChecklist: async (owner, id) => {
        if (window.hold) await new Promise(resolve => window.resume = resolve)
        if (window.offline || owner !== mac.id || id !== local.id) return { ok: false, message: 'Offline' }
        return { ok: true, value: { checklist: { ...local, title: 'River walk', items: [
            { id: 'fish', text: 'Count the fish', createdAt: 1, doneMeans: 'All streams checked' },
            { id: 'birds', text: 'Watch birds', createdAt: 1 }
        ] }, revs: { rev: 'r', headRev: 'h', itemRevs: {} } } }
    }
}
createRoot(document.getElementById('root')).render(<HeaderAndTab />)
`

const entry = entryForMac()

for (const { state, flags, reason } of [
    { state: 'unreachable', flags: { reachable: false }, reason: "Can't reach" },
    { state: 'older', flags: { older: true }, reason: 'older CLI Manager' },
    { state: 'indirect', flags: { direct: false }, reason: 'through another Mac' }
]) {
    test(`T2036 footer copies the visible checklist from an ${state} Mac`, async () => {
        const { page, close } = await openComponentPage(entryForMac(flags), { appStyles: true })
        try {
            await page.getByTestId('checklist-chip').click()
            await pickChecklist(page, 'River…')
            await expect(page.getByTestId('checklist-owner-problem')).toContainText(reason)
            await expect(page.getByTestId('checklist-title')).toHaveText('River…')
            await expect(page.getByTestId('checklist-item-text')).toHaveText(['Partial…'])
            const footer = page.getByTestId('checklist-copy-agent')
            await expect(footer).toBeEnabled({ timeout: 1500 })
            await footer.click()
            await expect(footer).toHaveText('Copied')
            const visible = { ...trip, title: 'River…', items: [{ id: 'fish', text: 'Partial…', createdAt: 1 }] }
            expect(await page.evaluate('window.writes')).toEqual([checklistForAgent(visible, 'Forest')])
            await page.evaluate('window.denied = true')
            await footer.click()
            await expect(footer).toHaveText('Could not copy')
        } finally { await close() }
    })
}

test('T2036 a copy reads the owner, skips hidden rows and never writes a partial or stale result', async () => {
    const { page, close } = await openComponentPage(entry, { appStyles: true })
    page.setDefaultTimeout(4000)
    const writes = () => page.evaluate<string[]>('window.writes')
    try {
        await page.getByTestId('checklist-chip').click()
        await expect(page.getByTestId('checklist-row')).toHaveCount(3)
        await toggle(page, trip.title).check()
        await toggle(page, 'River…').check()
        await action(page, 'Copy for agent').click()
        await expect.poll(writes).toHaveLength(1)
        const [text] = await writes()
        expect(text).toContain('Project: Forest')
        expect(text).toContain('Done means: All streams checked')
        expect(text).toContain('Watch birds')
        expect(text).not.toContain('Partial')
        await page.evaluate('window.offline = true')
        await action(page, 'Copy').click()
        await expect(bar(page).getByRole('status')).toContainText('River…')
        expect(await writes()).toHaveLength(1)
        const mac = page.getByTestId('checklist-mac-filter')
        await mac.selectOption('this')
        await expect(bar(page)).toContainText('1 hidden by filter')
        await action(page, 'Copy').click()
        await expect.poll(writes).toHaveLength(2)
        expect((await writes())[1]).not.toContain('River')
        await page.getByTestId('checklist-tag-filter').selectOption('home')
        await expect(bar(page)).toContainText('2 hidden by filter')
        await expect(action(page, 'Copy')).toBeDisabled()
        await expect(action(page, 'Copy for agent')).toBeDisabled()
        await page.getByTestId('checklist-tag-filter').selectOption('')
        await mac.selectOption('')
        await pickChecklist(page, 'River…')
        await item(page, 'Partial…').press('Space')
        await action(page, 'Copy').click()
        await expect(bar(page).getByRole('status')).toContainText('River…')
        await expect(page.getByTestId('checklist-copy-agent')).toBeEnabled()
        expect(await writes()).toHaveLength(2)
        await pickChecklist(page, trip.title)
        await toggle(page, 'River…').check()
        await page.evaluate('window.offline = false; window.hold = true')
        await action(page, 'Copy').click()
        await page.waitForFunction('!!window.resume')
        await action(page, 'Clear selection').click()
        await page.evaluate('window.hold = false; window.resume()')
        await pickChecklist(page, 'River…')
        await item(page, 'Count the fish').press('Space')
        expect(await writes()).toHaveLength(2)
        await action(page, 'Copy').click()
        await expect.poll(writes).toHaveLength(3)
        expect((await writes())[2]).toBe('[ ] Count the fish')
        await page.evaluate('window.denied = true')
        await action(page, 'Copy for agent').click()
        await expect(bar(page).getByRole('status')).toContainText('Could not copy')
    } finally { await close() }
})

test('T2036 item selection follows ids after deletion and reordering and ignores composition keys', async () => {
    const { page, close } = await openComponentPage(entry, { appStyles: true })
    page.setDefaultTimeout(4000)
    try {
        await page.getByTestId('checklist-chip').click()
        await expect(page.getByTestId('checklist-add-input')).toBeFocused()
        const lunch = item(page, 'Pack lunch')
        await lunch.press('Space')
        const tent = item(page, 'Borrow tent')
        await tent.press('Shift+Space')
        await expect(bar(page)).toContainText('3 selected')
        await page.evaluate('window.reorder()')
        await expect(bar(page)).toContainText('2 selected')
        for (const key of ['Enter', 'Escape']) await tent.dispatchEvent('keydown', { key, isComposing: true })
        await expect(tent).toHaveAttribute('aria-pressed', 'true')
        await action(page, 'Copy').click()
        await expect.poll(() => page.evaluate('window.writes')).toEqual(['[ ] Borrow tent\n[ ] Print map'])
        await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
        await page.keyboard.press('Escape')
        await expect(bar(page)).toHaveCount(0)
        await expect(page.getByTestId('checklist-panel')).toBeVisible()
    } finally { await close() }
})
