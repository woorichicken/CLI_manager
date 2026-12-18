import { test, expect } from '@playwright/test'
import { launchAppWithWorkspaces, closeApp, waitForBufferText, writeToTerminal, termState } from './helpers'

test('T623 a hidden terminal keeps parsing at full width and paints its last output when shown', async () => {
    const ctx = await launchAppWithWorkspaces([{
        id: 't623', name: 'T623',
        sessions: [{ id: 'other', name: 'Other 623' }, { id: 'log', name: 'Log 623' }]
    }])
    const { page } = ctx
    try {
        const rows = page.locator('[data-session-id="log"] .xterm-rows')
        const show = async (name: string) => {
            await page.getByText(name, { exact: true }).first().click()
            await page.evaluate(() => new Promise<void>(resolve =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        }
        await show('Other 623')
        await expect(rows).toHaveCount(1)
        await expect(rows).toBeHidden()
        // The echoed command must not match the output marker.
        await writeToTerminal(page, 'log', "printf 'READY-%s\\n' 623\r")
        await waitForBufferText(page, 'log', 'READY-623', 15_000)
        await expect.poll(async () => (await termState(page, 'log'))?.cols)
            .toBe((await termState(page, 'other'))!.cols)
        const probe = await rows.evaluateHandle(element => {
            let changes = 0
            const observer = new MutationObserver(records => { changes += records.length })
            observer.observe(element, { childList: true, subtree: true, characterData: true })
            return { observer, count: () => changes }
        })
        await writeToTerminal(page, 'log', "seq 1 1200; printf 'HIDDEN-%s\\n' 623\r")
        await waitForBufferText(page, 'log', 'HIDDEN-623', 15_000)
        await page.evaluate(() => new Promise<void>(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        const changes = await probe.evaluate(p => { p.observer.disconnect(); return p.count() })
        await probe.dispose()
        expect.soft(changes, 'DOM changes while hidden').toBe(0)
        await show('Log 623')
        await expect(rows).toBeVisible()
        await expect(rows).toContainText('HIDDEN-623')
        await show('Other 623')
        await writeToTerminal(page, 'log', "printf 'AGAIN-%s\\n' 623\r")
        await waitForBufferText(page, 'log', 'AGAIN-623', 15_000)
        await show('Log 623')
        await expect(rows).toContainText('AGAIN-623')

        // A new renderer attaches to a running PTY. No further output should
        // be necessary for the restored snapshot to appear on first show.
        await show('Other 623')
        await page.reload()
        await expect(rows).toHaveCount(1, { timeout: 15_000 })
        await expect(rows).toBeHidden()
        await waitForBufferText(page, 'log', 'AGAIN-623', 15_000)
        await show('Log 623')
        await expect(rows).toContainText('AGAIN-623')
        expect(ctx.pageErrors).toEqual([])
    } finally {
        await closeApp(ctx)
    }
})
