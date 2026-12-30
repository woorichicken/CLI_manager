import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { CHECKLISTS_VIEW, checklistRow, pickChecklist } from './fixtures/checklists-view'

const ENTRY = `
import { createRoot } from 'react-dom/client'
import '@r/design/tokens.css'
${CHECKLISTS_VIEW}
localStorage.clear()
localStorage.setItem('checklists-done-open', 'true')
const row = (title: string, tags?: string[], doneAt?: number) => ({
    id: title, title, tags, createdAt: 1, updatedAt: 1, client: 'app', items: [{ id: 'i', text: 'Write', createdAt: 1, doneAt }]
})
let own = [row('Mail', ['Feedback', 'email']), row('Notes', ['release']), row('Posted', ['feedback'], 2)]
const listeners = new Set<(all: any[]) => void>()
const mac = { id: 'mini', name: 'Mini', hostIds: ['mini'], direct: true, reachable: true, older: false, asOf: null }
const shared = new Set<() => void>()
let version = 1
let remoteTags = ['team']
const writes: any[] = []
Object.assign(window, {
    writes,
    change: () => {
        remoteTags = ['revised']
        version++
        shared.forEach((run) => run())
    },
    api: {
        getChecklists: async () => own,
        onChecklists: (run: any) => { listeners.add(run); return () => listeners.delete(run) },
        updateChecklist: async (id: string, patch: any) => {
            own = own.map((list) => list.id === id ? { ...list, ...patch } : list)
            listeners.forEach((run) => run(own))
            return true
        },
        getSharedWork: async (kind: string) => ({ macs: [mac], items: kind === 'checklist'
            ? ['Mini list', 'Old list'].map((id) => ({ owner: 'mini', item: { ...row(id, remoteTags), createdBy: 'app', rev: 'r' + version } }))
            : [] }),
        onSharedWork: (run: () => void) => { shared.add(run); return () => shared.delete(run) },
        onHostCatalog: () => () => {},
        getOwnerChecklist: async (_mac: string, id: string) => ({ ok: true, value: {
            checklist: id === 'Old list' ? { ...row(id), title: 'Original title' } : row(id, remoteTags),
            revs: { rev: 'r' + version, headRev: 'h' + version, itemRevs: {} }
        } }),
        editOwnerChecklist: async (_mac: string, id: string, patch: any, rev: string) => {
            writes.push([id, patch.tags, rev])
            if (rev !== 'h' + version) {
                version++
                remoteTags = ['changed']
                return { ok: false, message: 'Changed on Mini', changed: true }
            }
            remoteTags = patch.tags
            version++
            return { ok: false, message: 'Reply lost', unknown: true }
        }
    }
})
const workspaces = [{ id: 'w', name: 'Shop', sessions: [{ id: 'lead', name: 'Lead', tags: ['mobile', 'RELEASE', 'feedback'] }] }]
createRoot(document.getElementById('root')!).render(<HeaderAndTab workspaces={workspaces} />)
`

let view: ComponentPage
const by = (id: string) => view.page.getByTestId(id)
const button = (name: string) => view.page.getByRole('button', { name, exact: true })
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(4_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await by('checklist-chip').click()
    await expect(by('checklist-row')).toHaveCount(5)
    await expect(by('checklist-add-input')).toBeFocused()
})
test.afterAll(async () => view.close())

test('T1900 tag and Mac filters intersect, including done rows, without starting a new list at zero matches', async () => {
    await expect(checklistRow(view.page, 'Mail')).toContainText('#Feedback')
    await expect(checklistRow(view.page, 'Mail')).toContainText('+1')
    const filter = by('checklist-tag-filter')
    await expect(filter).not.toContainText('mobile')
    await filter.selectOption({ label: '#Feedback' })
    await expect(by('checklist-row')).toHaveCount(2)
    await expect(by('checklist-row')).toContainText(['Mail', 'Posted'])
    await expect(by('checklist-open-count')).toHaveText('1 open')
    await by('checklist-mac-filter').selectOption({ label: 'Mini' })
    await expect(by('checklist-row')).toHaveCount(0)
    await expect(by('checklist-new-input')).toHaveCount(0)
    await expect(by('checklist-title')).toHaveCount(0)
    await button('Clear filter').click()
    await expect(by('checklist-row')).toHaveCount(2)
    await filter.selectOption({ label: '#team' })
    await button('Clear tag filter').click()
    await expect(filter).toHaveValue('')
})

test('T1900 checklist names come before session-only suggestions, with normalized additions and removals', async () => {
    await pickChecklist(view.page, 'Mail')
    await button('Add tag').click()
    await expect(button('#release')).toHaveCount(1)
    await expect(button('#RELEASE')).toHaveCount(0)
    await expect(button('#feedback')).toHaveCount(0)
    await button('#mobile').click()
    await button('Remove #mobile').click()
    await button('Add tag').click()
    const input = view.page.getByPlaceholder('Find or create a tag')
    await input.fill('#Email, #Review   now, REVIEW NOW')
    await input.press('Enter')
    await expect(button('Remove #Review now')).toBeVisible()
    await expect(checklistRow(view.page, 'Mail')).toContainText('+2')
    await button('Add tag').click()
    await input.press('Escape')
    await expect(input).toHaveCount(0)
    await expect(by('checklist-panel')).toBeVisible()
})

test('T1900 the keyboard focus outline fits inside the tag scroller', async () => {
    await pickChecklist(view.page, 'Mail')
    const add = button('Add tag')
    await add.click()
    await view.page.getByPlaceholder('Find or create a tag').press('Escape')
    await expect(add).toBeFocused()
    await expect(add).toHaveCSS('outline-style', 'solid')
    const room = await add.evaluate((el) => {
        const wrap = el.closest('[data-testid="checklist-tags"]')!.getBoundingClientRect()
        const box = el.getBoundingClientRect()
        const css = getComputedStyle(el)
        const ring = parseFloat(css.outlineWidth) + parseFloat(css.outlineOffset)
        return Math.min(box.top - wrap.top, wrap.bottom - box.bottom, box.left - wrap.left, wrap.right - box.right) - ring
    })
    expect(room).toBeGreaterThanOrEqual(0)
})

test('T1900 old owners refuse tag edits, and a conflict re-reads the owner without resubmitting', async () => {
    await pickChecklist(view.page, 'Old list')
    await expect(by('checklist-title')).toHaveText('Original title')
    await expect(button('Remove #team')).toBeDisabled()
    await expect(button('Add tag')).toBeDisabled()
    await pickChecklist(view.page, 'Mini list')
    await button('Add tag').click()
    await view.page.evaluate(() => (window as unknown as { change(): void }).change())
    await expect(button('Remove #revised')).toBeEnabled()
    await button('#mobile').click()
    await expect(by('checklist-detail')).toContainText('Changed on Mini')
    await expect(button('Remove #changed')).toBeVisible()
    expect(await view.page.evaluate(() => (window as unknown as { writes: unknown[] }).writes)).toEqual([['Mini list', ['revised', 'mobile'], 'h1']])
})

test('T1900 after an unanswered removal the owner is read again, with no retry of the write', async () => {
    await pickChecklist(view.page, 'Mini list')
    await button('Remove #team').click()
    await expect(by('checklist-owner-problem')).toContainText('Reply lost')
    await expect(button('Add tag')).toBeEnabled()
    await expect(button('Remove #team')).toHaveCount(0)
    expect(await view.page.evaluate(() => (window as unknown as { writes: unknown[] }).writes)).toEqual([['Mini list', [], 'h1']])
})
