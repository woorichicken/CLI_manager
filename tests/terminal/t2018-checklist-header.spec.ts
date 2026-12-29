import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'
import { CHECKLISTS_VIEW, pickChecklist } from './fixtures/checklists-view'

test('T2018 the header prefers open work in the current project while the tab keeps the selected finished list', async () => {
    const { app, page, close } = await openComponentPage(`
        import '@r/design/tokens.css'
        import { createRoot } from 'react-dom/client'
        ${CHECKLISTS_VIEW}
        const lists = ['Shipping', 'Planning', 'Other project'].map((title, i) => ({
            id: String(i), title, workspaceId: i === 2 ? 'other' : 'release', due: i === 2 ? '2027-01-01' : undefined, createdAt: 1, updatedAt: 1, client: 'app',
            items: [{ id: 'step', text: 'Review', createdAt: 1, doneAt: i ? undefined : 2 }]
        }))
        localStorage.setItem('checklists-last-viewed', '0')
        window.api = {
            getChecklists: async () => lists,
            onChecklists: cb => { window.finish = () => cb(lists.map(list => ({ ...list, items: [{ ...list.items[0], status: 'canceled' }] }))); return () => {} },
            onSharedWork: () => () => {}, onHostCatalog: () => () => {}, getSharedWork: async () => ({ macs: [], items: [] })
        }
        createRoot(document.getElementById('root')).render(<HeaderAndTab activeWorkspaceId="release" />)
    `, { appStyles: true })
    try {
        const chip = page.getByTestId('checklist-chip')
        await chip.click()
        await expect(page.getByTestId('checklist-title')).toBeVisible()
        for (const width of [1280, 900]) {
            await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 720), width)
            await page.waitForFunction(w => innerWidth === w, width)
            if (process.env.LISTS_SHOTS) await page.screenshot({ path: `${process.env.LISTS_SHOTS}/header-${width}.png` })
        }
        await expect(page.getByTestId('checklist-title')).toHaveText('Planning', { timeout: 1800 })
        await page.getByRole('button', { name: /^Done \d/ }).click()
        await pickChecklist(page, 'Shipping')
        await expect(page.getByTestId('checklist-title')).toHaveText('Shipping')
        expect(await chip.getAttribute('data-checklist-id')).toBe('1')
        await page.getByTestId('elsewhere').click()
        await chip.click()
        await expect(page.getByTestId('checklist-title')).toHaveText('Planning')
        await page.evaluate('window.finish()')
        await expect(chip).toHaveAttribute('data-progress', '')
        await expect(page.getByTestId('checklist-row')).toHaveCount(3)
    } finally { await close() }
})

test('T2018 a project with only finished lists leaves the open selection alone', async () => {
    const { page, close } = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        ${CHECKLISTS_VIEW}
        const lists = ['First', 'Chosen', 'Done'].map((title, i) => ({
            id: String(i), title, workspaceId: i === 2 ? 'done' : 'open', createdAt: i, updatedAt: 1, client: 'app',
            items: [{ id: 'step', text: 'Review', createdAt: 1, doneAt: i === 2 ? 2 : undefined }]
        }))
        window.api = { getChecklists: async () => lists, onChecklists: () => () => {},
            onSharedWork: () => () => {}, onHostCatalog: () => () => {}, getSharedWork: async () => ({ macs: [], items: [] }) }
        const root = createRoot(document.getElementById('root'))
        window.go = id => root.render(<HeaderAndTab activeWorkspaceId={id} />)
        window.go('open')
    `)
    try {
        const chip = page.getByTestId('checklist-chip')
        await chip.click()
        await pickChecklist(page, 'Chosen')
        await expect(chip).toHaveAttribute('data-checklist-id', '1')
        await page.getByTestId('elsewhere').click()
        await page.evaluate("window.go('done')")
        await chip.click()
        await expect(page.getByTestId('checklist-title')).toHaveText('Chosen', { timeout: 1800 })
    } finally { await close() }
})
