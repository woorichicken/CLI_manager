import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

const entry = `
    import { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { StarWindow } from '@r/components/StarWindow'
    import { showStarWindow } from '@r/utils/starred'
    import { RemoveMacDialog } from '@r/components/RemoteHosts/RemoveMacDialog'
    import '@r/design/tokens.css'

    const star = { id: 'star', sessionName: 'Exports', workspaceName: 'Shop', agent: 'claude', preview: 'Keep…' }
    const plan = {
        id: 'mini', name: 'Mac mini', from: ['MacBook'], names: 1, madeLogins: true,
        ownInto: [], ownFrom: [], unknownInto: [], unknownFrom: [], off: false, offMembers: []
    }
    const pending = (id) => new Promise(resolve => {
        window.failRequest = () => resolve({ ok: false, message: 'Unavailable: ' + id })
    })
    window.api = {
        getStarText: async () => 'Keep this message',
        reopenStar: pending,
        planMacRemoval: async () => plan,
        onMacGroupChanged: () => () => {},
        removeFromMacGroup: pending
    }
    function Example() {
        const [removing, setRemoving] = useState(false)
        return <>
            <button onClick={() => showStarWindow({ kind: 'reopen', star, sessionMovedOn: false })}>Star</button>
            <button onClick={() => showStarWindow({ kind: 'kept', star, why: 'missing' })}>Kept</button>
            <button onClick={() => setRemoving(true)}>Mac</button>
            <StarWindow />
            {removing && <RemoveMacDialog macId={plan.id} onClose={() => setRemoving(false)} />}
        </>
    }
    createRoot(document.getElementById('root')).render(<Example />)
`

test('T1800 Star returns focus after Esc, outside click or Close, but stays open during a reopen', async () => {
    const { page, close } = await openComponentPage(entry, { appStyles: true })
    try {
        const opener = page.getByRole('button', { name: 'Star', exact: true })
        const dialog = page.getByRole('dialog', { name: 'This session is closed' })
        const open = page.getByTestId('star-window-open')
        await opener.press('Enter')
        await expect(open).toBeFocused()
        await page.mouse.click(8, 8)
        await expect(dialog).toHaveCount(0)
        await expect(opener).toBeFocused()

        await page.keyboard.press('Enter')
        await expect(open).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(open).toBeDisabled()
        await page.keyboard.press('Escape')
        await page.mouse.click(8, 8)
        await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled()
        await page.evaluate(() => (window as unknown as { failRequest(): void }).failRequest())
        await expect(dialog.getByRole('alert')).toHaveText('Unavailable: star')
        await expect(page.getByTestId('star-window-text')).toHaveText('Keep this message')
        await expect(open).toBeEnabled()
        await page.keyboard.press('Escape')
        await expect(dialog).toHaveCount(0)
        await expect(opener).toBeFocused()

        const kept = page.getByRole('button', { name: 'Kept' })
        await kept.press('Enter')
        await expect(page.getByRole('button', { name: 'Close' })).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(page.getByTestId('star-window')).toHaveCount(0)
        await expect(kept).toBeFocused()
    } finally {
        await close()
    }
})

test('T1800 Remove Mac starts on Cancel, ignores outside clicks and allows Esc even during removal', async () => {
    const { page, close } = await openComponentPage(entry, { appStyles: true })
    try {
        const opener = page.getByRole('button', { name: 'Mac', exact: true })
        const dialog = page.getByRole('dialog', { name: 'Remove Mac mini' })
        const cancel = dialog.getByRole('button', { name: 'Cancel' })
        const remove = page.getByTestId('remove-mac-confirm')
        await opener.press('Enter')
        await expect(cancel).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(dialog).toHaveCount(0)
        await expect(page.locator('body')).toBeFocused()

        await opener.press('Enter')
        await expect(cancel).toBeFocused()
        await page.mouse.click(8, 8)
        await expect(dialog).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(dialog).toHaveCount(0)
        await expect(page.locator('body')).toBeFocused()

        await opener.press('Enter')
        await expect(cancel).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(remove).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(remove).toBeDisabled()
        await page.evaluate(() => (window as unknown as { failRequest(): void }).failRequest())
        await expect(dialog.getByRole('alert')).toHaveText('Unavailable: mini')
        await expect(page.getByTestId('remove-mac-what')).toContainText('MacBook')
        await remove.click()
        await expect(remove).toBeDisabled()
        await cancel.focus()
        await page.keyboard.press('Escape')
        await expect(dialog).toHaveCount(0)
        await expect(page.locator('body')).toBeFocused()
    } finally {
        await close()
    }
})

test('T1800 Interface shows the dialog and all three field types without a live project', async () => {
    const { page, close } = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import InterfaceGallery from '@r/design/InterfaceGallery'
        import '@r/design/tokens.css'
        createRoot(document.getElementById('root')).render(<InterfaceGallery />)
    `, { appStyles: true })
    try {
        await page.getByRole('button', { name: 'Interface' }).click()
        const gallery = page.getByRole('dialog', { name: 'Interface components' })
        const action = gallery.getByRole('button', { name: 'Create PR' })
        await expect(action).toBeDisabled()
        const select = gallery.getByLabel('Where')
        await expect(select).toHaveCSS('height', '28px')
        await select.selectOption('Bookshop Mini (ssh)')
        const title = gallery.getByLabel('Title', { exact: true })
        await title.fill('Example')
        await expect(title).toHaveCSS('border-color', 'rgb(96, 165, 250)')
        await expect(gallery.getByLabel('Description (optional)')).toHaveCSS('height', '76px')
        await action.click()
        await gallery.getByRole('button', { name: 'Show dialog' }).click()
        await expect(action).toBeDisabled()
        await expect(title).toHaveValue('')
    } finally {
        await close()
    }
})
