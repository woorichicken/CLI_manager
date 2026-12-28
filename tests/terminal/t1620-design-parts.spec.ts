import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

const entry = `
    import { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { Button, CopyButton, FindField, ListRow, Switch, SwitchControl } from '@r/components/ui'
    import InterfaceGallery from '@r/design/InterfaceGallery'
    import '@r/design/tokens.css'

    Object.defineProperty(navigator, 'clipboard', { value: {
        async writeText(value) {
            if (value === 'fail') throw new Error('denied')
            document.body.dataset.copied = value
        }
    } })
    function mark(node) { if (node) node.dataset.attached = node.tagName }
    function Example() {
        const [checked, check] = useState(false)
        const [selected, select] = useState(false)
        const [running, setRunning] = useState(false)
        const [count, increment] = useState(0)
        const [term, search] = useState('')
        const [confirming, confirm] = useState(false)
        const [settings, findSettings] = useState('')
        return <>
            <Button variant="primary" ref={mark} data-testid="save" title="Keep changes" onClick={() => increment(count + 1)}>Save {count}</Button>
            <Button iconOnly disabled aria-label="Remove">×</Button>
            <Switch label="Worktrees" description="Show folders" more="Show folders in the sidebar"
                checked={checked} onClick={() => check(!checked)} ref={mark} />
            <SwitchControl aria-label="Running" checked={running} onClick={() => setRunning(!running)} ref={mark} />
            <ListRow ref={mark} selected={selected} secondary="Monday" onClick={() => select(true)}>Books</ListRow>
            <ListRow selected={!selected} aria-expanded={!selected} onClick={() => select(false)}>Stock</ListRow>
            <FindField label="Find jobs" value={term} onChange={search} matches={term === '재고' ? 3 : 0} total={14} ref={mark} />
            <CopyButton label="folder" value="~/shop/stock-watch" ref={mark} />
            <CopyButton label="name" value="fail" />
            <Button variant="danger" confirming={confirming} data-testid="delete" onClick={() => confirm(!confirming)}>
                {confirming ? 'Delete — sure?' : 'Delete'}
            </Button>
            <div style={{ width: 175 }} data-testid="settings">
                <FindField label="Search settings" value={settings} onChange={findSettings} clearTestId="clear-settings" />
            </div>
            <InterfaceGallery />
        </>
    }
    createRoot(document.getElementById('root')).render(<Example />)
`

test.describe('T1620 shared Mac controls', () => {
    test('Tab skips disabled actions, Space and Enter operate named buttons, switches and rows', async () => {
        const { page, close } = await openComponentPage(entry, { appStyles: true })
        try {
            const save = page.getByTestId('save')
            const toggle = page.getByRole('switch', { name: 'Worktrees' })
            const control = page.getByRole('switch', { name: 'Running', exact: true })
            const books = page.getByRole('button', { name: 'Books Monday' })
            const stock = page.getByRole('button', { name: 'Stock' })
            await page.keyboard.press('Tab')
            await expect(save).toBeFocused()
            await expect(save).toHaveAttribute('title', 'Keep changes')
            await expect(save).toHaveCSS('outline-width', '2px')
            await expect(save).toHaveCSS('outline-offset', '2px')
            await expect(save).toHaveCSS('background-color', 'rgb(37, 99, 235)')
            await expect(page.getByRole('button', { name: 'Remove' })).toBeDisabled()
            await page.keyboard.press('Enter')
            await expect(save).toHaveAccessibleName('Save 1')
            await page.keyboard.press('Tab')
            await expect(toggle).toBeFocused()
            await expect(toggle).toHaveAccessibleDescription('Show folders')
            await expect(toggle).toHaveCSS('width', '44px')
            await expect(toggle).toHaveCSS('height', '24px')
            await expect(toggle).not.toBeChecked()
            await page.keyboard.press('Space')
            await expect(toggle).toBeChecked()
            await page.keyboard.press('Enter')
            await expect(toggle).not.toBeChecked()
            await page.keyboard.press('Tab')
            await expect(control).toBeFocused()
            await expect(control).toHaveAttribute('aria-label', 'Running')
            await expect(control).toHaveAccessibleDescription('')
            await expect(control).toHaveCSS('width', '44px')
            await expect(control).toHaveCSS('height', '24px')
            await expect(control).not.toBeChecked()
            await page.keyboard.press('Space')
            await expect(control).toBeChecked()
            await page.keyboard.press('Enter')
            await expect(control).not.toBeChecked()
            await page.keyboard.press('Tab')
            await expect(books).toBeFocused()
            await expect(books).toHaveCSS('height', '52px')
            await page.keyboard.press('Enter')
            await expect(books).toHaveAttribute('aria-pressed', 'true')
            await expect(stock).toHaveCSS('height', '36px')
            await page.keyboard.press('Tab')
            await page.keyboard.press('Space')
            await expect(stock).toHaveAttribute('aria-expanded', 'true')
            await expect(stock).not.toHaveAttribute('aria-pressed')
            for (const button of [save, toggle, control, books]) await expect(button).toHaveAttribute('data-attached', 'BUTTON')
        } finally {
            await close()
        }
    })

    test('a danger button fills red only while waiting for the second click', async () => {
        const { page, close } = await openComponentPage(entry, { appStyles: true })
        try {
            const button = page.getByTestId('delete')
            await expect(button).toHaveCSS('color', 'rgb(248, 113, 113)')
            await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
            await button.press('Space')
            await expect(button).toHaveAccessibleName('Delete — sure?')
            await expect(button).toHaveCSS('background-color', 'rgb(220, 38, 38)')
            await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)')
            await button.press('Enter')
            await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
        } finally {
            await close()
        }
    })

    test('a find field without counts leaves the width for the query and the clear button', async () => {
        const { page, close } = await openComponentPage(entry, { appStyles: true })
        try {
            const field = page.getByTestId('settings')
            const input = field.getByRole('textbox', { name: 'Search settings' })
            await input.fill('keep sessions across')
            await expect(field.getByRole('status')).toHaveCount(0)
            const width = await input.evaluate(el => ({ text: el.scrollWidth, visible: el.clientWidth }))
            expect(width.text).toBeLessThanOrEqual(width.visible)
            await field.getByTestId('clear-settings').click()
            await expect(input).toHaveValue('')
            await expect(input).toBeFocused()
            await expect(field.getByTestId('clear-settings')).toHaveCount(0)
        } finally {
            await close()
        }
    })

    test('only a wired field shows ⌘F, composition keeps Korean input and Esc clears before closing', async () => {
        const { page, close } = await openComponentPage(entry)
        try {
            const input = page.getByRole('textbox', { name: 'Find jobs' })
            await expect(input).toHaveAttribute('data-attached', 'INPUT')
            await expect(page.getByText('⌘F')).toHaveCount(0)
            await input.fill('재고')
            await expect(page.getByText('3 / 14')).toBeVisible()
            await input.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })
            await expect(input).toHaveValue('재고')
            await input.fill('잡지')
            await expect(page.getByText('No match')).toBeVisible()
            await page.getByRole('button', { name: 'Clear search' }).click()
            await expect(input).toHaveValue('')
            await expect(input).toBeFocused()
            await page.getByRole('button', { name: 'Interface' }).click()
            const gallery = page.getByRole('dialog', { name: 'Interface components' })
            await expect(gallery.getByText('⌘F')).toHaveCount(1)
            await page.keyboard.press('Meta+f')
            const wired = gallery.getByRole('textbox').first()
            await expect(wired).toBeFocused()
            await wired.fill('재고')
            await page.keyboard.press('Escape')
            await expect(wired).toHaveValue('')
            await expect(gallery).toBeVisible()
            await page.keyboard.press('Escape')
            await expect(gallery).toHaveCount(0)
        } finally {
            await close()
        }
    })

    test('copy announces success and denial in place, then returns to the same named control', async () => {
        const { page, close } = await openComponentPage(entry, { appStyles: true })
        try {
            const folder = page.getByRole('button', { name: 'Copy folder' })
            const denied = page.getByRole('button', { name: 'Copy name' })
            await expect(folder).toHaveAttribute('data-attached', 'BUTTON')
            await expect(folder).toHaveCSS('width', '28px')
            await folder.press('Enter')
            await expect(folder.getByRole('status')).toHaveText('Copied')
            await expect(page.locator('body')).toHaveAttribute('data-copied', '~/shop/stock-watch')
            await denied.press('Space')
            await expect(denied.getByRole('status')).toHaveText('Could not copy')
            await expect(denied).toHaveCSS('height', '28px')
            await expect(denied.getByRole('status')).toBeEmpty()
            await expect(denied).toHaveCSS('width', '28px')
            await expect(denied).toBeFocused()
            await expect(folder.getByRole('status')).toBeEmpty()
        } finally {
            await close()
        }
    })
})
