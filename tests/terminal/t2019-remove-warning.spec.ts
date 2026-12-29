import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

test('T2019 removing a Mac warns about messages still queued here', async () => {
    const { app, page, close } = await openComponentPage(`
        import '@r/design/tokens.css'
        import { createRoot } from 'react-dom/client'
        import { RemoveMacDialog } from '@r/components/RemoteHosts/RemoveMacDialog'
        window.api = {
            onMacGroupChanged: () => () => {},
            planMacRemoval: async () => ({ name: 'Studio', from: ['Laptop'], names: 1, madeLogins: true,
                ownInto: [], ownFrom: [], unknownInto: [], unknownFrom: [], offMembers: [] })
        }
        createRoot(document.getElementById('root')).render(<RemoveMacDialog macId="one" onClose={() => {}} />)
    `, { appStyles: true })
    try {
        const dialog = page.getByRole('dialog')
        await expect(dialog).toBeVisible()
        for (const width of [1280, 900]) {
            await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 720), width)
            await page.waitForFunction(w => innerWidth === w, width)
            await expect(page.getByTestId('remove-mac-confirm')).toBeInViewport()
            if (process.env.LISTS_SHOTS) await page.screenshot({ path: `${process.env.LISTS_SHOTS}/remove-${width}.png` })
        }
        expect(await dialog.innerText()).toMatch(/messages queued here.*discarded/i)
    } finally { await close() }
})
