import { test, expect } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'
import { CHECKLISTS_VIEW, pickChecklist } from './fixtures/checklists-view'

test('T2051 keyboard follows a moved star in a long list and an older owner explains its disabled star', async () => {
    const { page, close } = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        ${CHECKLISTS_VIEW}
        const make = id => ({ id, title: id, items: [], createdAt: 1, updatedAt: 1, client: 'app' })
        let own = Array.from({ length: 30 }, (_, i) => make('Trip ' + i))
        const mac = { id: 'studio', name: 'Studio', direct: true, reachable: true, older: false, hostIds: [] }
        const remote = { ...make('Archive'), tags: [], rev: 'one' }
        let publish
        window.api = {
            onChecklists: cb => { publish = cb; return () => {} },
            getChecklists: async () => own,
            updateChecklist: async (id, patch) => {
                own = own.map(list => list.id === id ? { ...list, ...patch } : list)
                publish(own)
                return true
            },
            onSharedWork: () => () => {}, onHostCatalog: () => () => {},
            getSharedWork: async kind => ({ macs: [mac], items: kind === 'checklist' ? [{ owner: mac.id, item: remote }] : [] }),
            getOwnerChecklist: async () => ({ ok: true, value: { checklist: remote, revs: { rev: 'one', headRev: 'head', itemRevs: {} } } })
        }
        createRoot(document.getElementById('root')).render(<HeaderAndTab />)
    `, { appStyles: true })
    try {
        await page.getByTestId('checklist-chip').click()
        await expect(page.getByTestId('checklist-add-input')).toBeFocused()
        const list = page.getByTestId('checklist-list')
        const button = list.getByRole('button', { name: 'Star Trip 29', exact: true })
        await button.focus()
        for (const pressed of [true, false]) {
            await page.keyboard.press('Enter')
            await expect(button).toHaveAttribute('aria-pressed', String(pressed))
            await expect(button).toBeFocused()
            await expect(button).toBeInViewport({ ratio: 1 })
            await expect(page.getByTestId('checklist-title')).toHaveText('Trip 0')
        }
        await list.getByRole('button', { name: 'Star Archive' }).press('Space')
        await expect(list.getByRole('alert')).toContainText('Update CLI Manager')
        await pickChecklist(page, 'Archive')
        const star = page.getByTestId('checklist-detail').getByTestId('checklist-star')
        await expect(star).toBeDisabled()
        await expect(star).toHaveCSS('cursor', 'not-allowed')
        await expect(star.locator('svg')).toHaveCSS('opacity', '0.4')
        await expect(star).toHaveAttribute('aria-pressed', 'false')
        await expect(star).toHaveAccessibleDescription(/Update CLI Manager/)
    } finally {
        await close()
    }
})

test('T2051 a finished selection leaves the chip on the first starred open list across Macs', async () => {
    const { page, close } = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        ${CHECKLISTS_VIEW}
        const finished = { id: 'done', title: 'Done', items: [{ id: 'a', text: 'Plan', doneAt: 1 }] }
        const own = [{ id: 'soon', title: 'Soon', due: '2027-01-01', items: [] }, finished,
            { ...finished, title: 'Sent', id: 'sent', starred: true }]
        const mac = { id: 'studio', name: 'Studio', direct: true, reachable: true, older: false, hostIds: [] }
        const later = { id: 'later', title: 'Later', due: '2027-01-31', items: [], rev: 'one', starred: true }
        localStorage.setItem('checklists-last-viewed', 'done')
        window.api = {
            onChecklists: () => () => {}, getChecklists: async () => own,
            onSharedWork: () => () => {}, onHostCatalog: () => () => {},
            getSharedWork: async kind => ({ macs: [mac], items: kind === 'checklist' ? [{ owner: mac.id, item: later }] : [] }),
            getOwnerChecklist: async () => ({ ok: true, value: { checklist: later, revs: { rev: 'one', headRev: 'head', itemRevs: {} } } })
        }
        createRoot(document.getElementById('root')).render(<HeaderAndTab />)
    `, { appStyles: true })
    try {
        const chip = page.getByTestId('checklist-chip')
        await expect(chip).toHaveAttribute('data-checklist-id', 'later')
        await chip.click()
        await expect(page.getByTestId('checklist-title')).toHaveText('Later')
        await page.getByRole('button', { name: /^Done \d/ }).click()
        await expect(page.getByTestId('checklist-row')).toContainText(['Later', 'Soon', 'Sent', 'Done'])
    } finally {
        await close()
    }
})

for (const starred of [false, true]) {
    test(`T2051 initial selection prefers ${starred ? 'a starred list on another Mac after the last list disappeared' : 'this Mac over an earlier deadline on another Mac without stars'}`, async () => {
        const { page, close } = await openComponentPage(`
            import { createRoot } from 'react-dom/client'
            ${CHECKLISTS_VIEW}
            const own = { id: 'garden', title: 'Garden', due: '2027-01-12', items: [] }
            const mac = { id: 'studio', name: 'Studio', direct: true, reachable: true, older: false, hostIds: [] }
            const other = { id: 'trip', title: 'Trip', due: '2027-01-01', items: [], rev: 'one', starred: ${starred} }
            if (other.starred) localStorage.setItem('checklists-last-viewed', 'removed')
            window.api = {
                getChecklists: async () => [own], onChecklists: () => () => {},
                onSharedWork: () => () => {}, onHostCatalog: () => () => {},
                getSharedWork: async kind => ({ macs: [mac], items: kind === 'checklist' ? [{ owner: mac.id, item: other }] : [] }),
                getOwnerChecklist: async () => ({ ok: true, value: { checklist: other, revs: { rev: 'one', headRev: 'head', itemRevs: {} } } })
            }
            createRoot(document.getElementById('root')).render(<HeaderAndTab />)
        `, { appStyles: true })
        try {
            await page.waitForFunction(() => {
                const key = localStorage.getItem('checklists-last-viewed')
                return key && key !== 'removed'
            })
            const chip = page.getByTestId('checklist-chip')
            await expect(chip).toHaveAttribute('data-checklist-id', starred ? 'trip' : 'garden')
            await chip.click()
            await expect(page.getByTestId('checklist-row')).toContainText(['Trip', 'Garden'])
            await expect(page.getByTestId('checklist-title')).toHaveText(starred ? 'Trip' : 'Garden')
        } finally { await close() }
    })
}

const starPage = (remote = false, failOnce = false) => openComponentPage(`
    import { createRoot } from 'react-dom/client'
    ${CHECKLISTS_VIEW}
    let lists = ['April', 'May', 'June'].map(id => ({ id, title: id, items: [], tags: id === 'June' ? [] : ['spring'] }))
    const mac = { id: 'studio', name: 'Studio', direct: true, reachable: true, older: false, hostIds: [] }
    let owner = ${remote} ? { ...lists.pop(), starred: false, rev: 'one' } : null
    let copy = owner
    if (owner) localStorage.setItem('checklists-last-viewed', 'studio/June')
    let fail = ${failOnce}
    let publish, shared
    window.deliver = () => { copy = owner; shared() }
    window.api = {
        getChecklists: async () => lists, onChecklists: cb => { publish = cb; return () => {} },
        updateChecklist: async (id, patch) => {
            lists = lists.map(list => list.id === id ? { ...list, ...patch } : list)
            publish(lists)
            return true
        },
        onSharedWork: cb => { shared = cb; return () => {} }, onHostCatalog: () => () => {},
        getSharedWork: async kind => ({ macs: copy ? [mac] : [], items: copy && kind === 'checklist' ? [{ owner: mac.id, item: copy }] : [] }),
        getOwnerChecklist: async () => ({ ok: true, value: { checklist: owner, revs: { rev: owner.rev, headRev: 'head', itemRevs: {} } } }),
        editOwnerChecklist: async (_, id, edit) => {
            if (fail) { fail = false; return { ok: false, message: 'Could not reach Studio. Nothing was changed.' } }
            owner = { ...owner, starred: edit.starred, rev: 'two' }
            return { ok: true, value: null }
        }
    }
    createRoot(document.getElementById('root')).render(<HeaderAndTab />)
`, { appStyles: true })

test('T2051 a successful star retry clears the previous owner error', async () => {
    const { page, close } = await starPage(true, true)
    try {
        const chip = page.getByTestId('checklist-chip')
        await expect(chip).toHaveAttribute('data-checklist-id', 'June')
        await chip.click()
        const star = page.getByTestId('checklist-detail').getByTestId('checklist-star')
        const problem = page.getByTestId('checklist-owner-problem')
        await star.click()
        await expect(problem).toContainText('Nothing was changed')
        await star.click()
        await expect(star).toHaveAttribute('aria-pressed', 'true')
        await expect(problem).toHaveCount(0, { timeout: 1000 })
    } finally { await close() }
})

for (const [delay, offset, late] of [[100, 0, false], [200, 0, false], [130, 5, false], [130, 8, false], [130, 0, true]] as const) {
    test(`T2051 after a reorder a mouse click ${offset}px away at ${delay}ms is ignored${late ? ' with a 1.2s late copy' : ''}`, async () => {
        const { page, close } = await starPage(late)
        try {
            const chip = page.getByTestId('checklist-chip')
            await expect(chip).toHaveAttribute('data-checklist-id', late ? 'June' : 'April')
            await chip.click()
            await expect(page.getByTestId('checklist-add-input')).toBeFocused()
            const button = (title: string) => page.getByTestId('checklist-list').getByRole('button', { name: 'Star ' + title })
            const box = (await button('June').boundingBox())!
            const click = (dx: number) => page.mouse.click(box.x + box.width / 2 + dx, box.y + box.height / 2)
            await click(0)
            await expect(button('June')).toHaveAttribute('aria-pressed', 'true')
            if (late) {
                await page.waitForTimeout(1200)
                await expect(page.getByTestId('checklist-row').last()).toContainText('June')
                await page.evaluate('window.deliver()')
            }
            await expect(page.getByTestId('checklist-row').first()).toContainText('June')
            await page.waitForTimeout(delay)
            expect((await button('May').boundingBox())?.y).toBe(box.y)
            await click(offset)
            await expect(button('May')).toHaveAttribute('aria-pressed', 'false', { timeout: 500 })
            await button('May').press('Space')
            await expect(button('May')).toHaveAttribute('aria-pressed', 'true')
        } finally { await close() }
    })
}

test('T2051 unchanged order and filter changes allow immediate mouse clicks on other stars', async () => {
    const { page, close } = await starPage()
    try {
        await page.getByTestId('checklist-chip').click()
        await expect(page.getByTestId('checklist-add-input')).toBeFocused()
        const button = (title: string) => page.getByTestId('checklist-list').getByRole('button', { name: 'Star ' + title })
        await button('April').click()
        await expect(button('April')).toHaveAttribute('aria-pressed', 'true')
        await button('June').click()
        await expect(button('June')).toHaveAttribute('aria-pressed', 'true')
        await page.getByTestId('checklist-tag-filter').selectOption('spring')
        await button('May').click()
        await expect(button('May')).toHaveAttribute('aria-pressed', 'true')
    } finally { await close() }
})
