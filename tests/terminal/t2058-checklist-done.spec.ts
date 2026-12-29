import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { CHECKLISTS_VIEW } from './fixtures/checklists-view'
import { openComponentPage } from './fixtures/component-page'

function openChecklists(offline = false) {
    return openComponentPage(`
        import '@r/design/tokens.css'
        import { createRoot } from 'react-dom/client'
        import { requestShowChecklist } from '@r/hooks/useChecklists'
        ${CHECKLISTS_VIEW}
        const make = (title, text, done, starred = false) => ({
            id: title, title, starred, createdAt: 1, updatedAt: 1, client: 'app',
            tags: starred ? ['spring'] : [],
            items: [{ id: 'task', text, createdAt: 1, doneAt: done ? 2 : undefined }]
        })
        let lists = [make('Garden', 'Water the plants', false), make('Trip', 'Book the ferry', true),
            make('Workshop', 'Print the notes', true, true)]
        const mac = { id: 'studio', name: 'Studio', direct: true, reachable: false, older: false, hostIds: [] }
        const archive = { id: 'archive', title: 'Archive', createdAt: 1, createdBy: 'app', rev: 'one' }
        const archived = { checklistId: archive.id, id: 'a', n: 1, text: 'File notes', doneAt: 2, rev: 'item' }
        let publish
        window.api = {
            getChecklists: async () => lists, onChecklists: cb => { publish = cb; return () => {} },
            onSharedWork: () => () => {}, onHostCatalog: () => () => {},
            getSharedWork: async kind => ${offline}
                ? { macs: [mac], items: [{ owner: mac.id, item: kind === 'checklist' ? archive : archived }] }
                : { macs: [], items: [] },
            updateChecklistItem: async (id, _, patch) => {
                lists = lists.map(list => list.id === id ? { ...list, items: [{ ...list.items[0], doneAt: patch.done ? 3 : undefined }] } : list)
                publish(lists)
                return true
            }
        }
        window.showTrip = () => requestShowChecklist('Trip')
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text } } })
        createRoot(document.getElementById('root')).render(<HeaderAndTab />)
    `, { appStyles: true })
}

test('T2058 Done keeps the current checklist and the copy selection when folded', async () => {
    const { page, close } = await openChecklists()
    try {
        const chip = page.getByTestId('checklist-chip')
        await chip.click()
        await expect(page.getByTestId('checklist-add-input')).toBeFocused()
        const done = page.locator('[data-checklist-section="done"]')
        const rows = done.getByTestId('checklist-row')
        const toggle = done.getByRole('button', { name: /^Done / })
        const title = page.getByTestId('checklist-title')
        const capture = async (state: string) => {
            if (!process.env.T2058_SHOTS) return
            for (const width of [1200, 900, 640]) {
                await page.setViewportSize({ width, height: 800 })
                await page.locator('[data-checklists-page]').evaluate(el => { el.parentElement!.style.width = '100%' })
                await page.mouse.move(1, 1)
                await expect(page.getByTestId('checklist-panel')).toHaveCSS('width', width + 'px')
                await page.screenshot({ path: join(process.env.T2058_SHOTS, state + '-' + width + '.png') })
            }
        }
        await capture('done')
        await expect(rows).toHaveCount(0, { timeout: 1000 })
        await expect(toggle).toHaveAccessibleName('Done 2')
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await toggle.press('Enter')
        await expect(rows).toContainText(['Workshop', 'Trip'])
        await chip.click()
        await chip.click()
        await expect(toggle).toHaveAttribute('aria-expanded', 'true')
        await done.getByRole('checkbox', { name: 'Select Trip' }).check()
        await toggle.press('Space')
        await expect(rows).toHaveCount(0)
        await expect(toggle).toHaveAccessibleName(/Done 2.*1 selected/)
        const toolbar = page.getByRole('toolbar', { name: 'Selected checklists' })
        await expect(toolbar).toContainText('1 selected')
        await capture('selected')
        await toolbar.getByRole('button', { name: 'Copy', exact: true }).click()
        await expect.poll(() => page.evaluate('window.copied')).toContain('Book the ferry')
        await toolbar.getByRole('button', { name: 'Clear selection' }).click()
        await expect(toggle).toHaveAccessibleName('Done 2')
        await page.getByTestId('checklist-item-check').click()
        const current = async (name: string) => {
            await expect(title).toHaveText(name)
            await expect(rows).toHaveCount(1)
            await expect(rows).toHaveAttribute('aria-current', 'true')
            await expect(rows).toContainText(name)
            await expect(rows).toBeInViewport()
            await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        }
        await current('Garden')
        await toggle.press('ArrowLeft')
        await current('Workshop')
        await expect(toggle).toBeFocused()
        await toggle.press('ArrowRight')
        await current('Garden')
        const draft = page.getByTestId('checklist-add-input')
        await draft.fill('Draft')
        await draft.press('ArrowLeft')
        await expect(draft).toBeFocused()
        await expect(draft).toHaveValue('Draft')
        await current('Garden')
        const filter = page.getByTestId('checklist-tag-filter')
        await filter.focus()
        await filter.selectOption('spring')
        await expect(filter).toBeFocused()
        await current('Workshop')
        await expect(toggle).toHaveAccessibleName('Done 1')
        await page.evaluate('window.showTrip()')
        await current('Trip')
        await chip.click()
        await chip.click()
        await current('Trip')
        expect(await page.evaluate(() => localStorage.getItem('checklists-done-open'))).toBe('false')
    } finally {
        await close()
    }
})

for (const control of ['row', 'checkbox', 'star']) {
    test('T2058 consecutive arrows from a Done ' + control, async () => {
        const { page, close } = await openChecklists()
        try {
            await page.getByTestId('checklist-chip').click()
            await expect(page.getByTestId('checklist-add-input')).toBeFocused()
            const title = page.getByTestId('checklist-title')
            const list = page.getByTestId('checklist-list')
            const row = list.getByTestId('checklist-row')
            await row.filter({ hasText: 'Garden' }).press('ArrowRight')
            await expect(title).toHaveText('Workshop')
            const target = (name: string) => control === 'row'
                ? row.filter({ hasText: name })
                : control === 'star' ? list.getByRole('button', { name: 'Star ' + name })
                : list.getByRole('checkbox', { name: 'Select ' + name })
            if (control === 'star') await row.filter({ hasText: 'Workshop' }).press('Tab')
            else await target('Workshop').click()
            await expect(target('Workshop')).toBeFocused()
            const folded = await page.getByRole('button', { name: /^Done /, expanded: false }).isVisible()
            let focused = 'Workshop'
            for (const [key, name] of [['ArrowRight', 'Trip'], ['ArrowRight', 'Garden'], ['ArrowLeft', 'Trip'], ['ArrowLeft', 'Workshop']]) {
                await page.keyboard.press(key)
                await expect(title).toHaveText(name, { timeout: 1500 })
                if (folded && focused !== 'Garden') focused = name
                await expect(target(focused)).toBeFocused({ timeout: 1000 })
            }
            if (control === 'checkbox') await expect(target('Workshop')).toBeChecked()
        } finally {
            await close()
        }
    })
}

test('T2058 arrows from a star fall back to the row when the next star is disabled', async () => {
    const { page, close } = await openChecklists(true)
    try {
        await page.getByTestId('checklist-chip').click()
        await expect(page.getByTestId('checklist-add-input')).toBeFocused()
        const list = page.getByTestId('checklist-list')
        const row = (name: string) => list.getByTestId('checklist-row').filter({ hasText: name })
        const star = (name: string) => list.getByRole('button', { name: 'Star ' + name })
        await expect(list.getByRole('button', { name: 'Done 3', expanded: false })).toBeVisible()
        await page.evaluate('window.showTrip()')
        await row('Trip').press('Tab')
        await expect(star('Trip')).toBeFocused()
        await page.keyboard.press('ArrowRight')
        await expect(star('Archive')).toBeDisabled()
        await expect(row('Archive')).toBeFocused({ timeout: 1000 })
        await page.keyboard.press('ArrowRight')
        await expect(row('Garden')).toBeFocused()
        await page.keyboard.press('ArrowRight')
        await expect(page.getByTestId('checklist-title')).toHaveText('Workshop')
    } finally {
        await close()
    }
})
