import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

/**
 * T2240 in the app, at 1200×800 and 900×600. `T2240_SHOTS=<folder>` keeps the pictures (`T2240_LABEL`, default «after»);
 * `T2240_BEFORE=1` with CLIMANAGER_TEST_APP_ROOT only takes them from an older build.
 */
const TEXTS = [
    'Garden guide: may I share the draft as it is? The new cover shows the greenhouse in spring, and the last page names the photographer. Please answer before 17:30 today — the printer closes at 18:00 and opens again on Monday.',
    'The proofs have arrived — 12 pages, one caption to check.',
    'Which paper size should I use for the autumn calendar? A4 keeps the map readable, A5 fits the envelope we already have, and the printer needs to know by Friday.'
]
const before = !!process.env.T2240_BEFORE

test('T2240 a second press on the chosen request shows all of it beside its session', async () => {
    const at = Date.now()
    const inbox = TEXTS.map((text, i) => ({ id: `r${i}`, text, sessionId: 'proofs', kind: 'review', client: 'proofreader', at: at - i * 60000, createdAt: at }))
    const home = test.info().outputPath('home')
    fs.mkdirSync(home, { recursive: true })
    const ctx = await launchAppWithWorkspaces([{ id: 'press', name: 'Garden Press', sessions: [{ id: 'proofs', name: 'Proofs' }] }],
        { env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'clim') }, settings: { showHomeWorkspace: false }, config: { inbox } })
    try {
        const { app, page } = ctx
        const row = (i: number) => page.locator(`[data-inbox-request="r${i}"]`)
        const shot = async (name: string): Promise<void> => {
            const dir = process.env.T2240_SHOTS
            if (!dir) return
            await page.mouse.move(5, 5)
            await page.screenshot({
                path: path.join(dir, `${name}-${process.env.T2240_LABEL ?? 'after'}.png`), scale: 'css',
                style: '[data-session-peek-tail] { visibility: hidden }',
                mask: [page.getByText('Active Ports:', { exact: true }).locator('../..')], maskColor: '#1e1e20'
            })
        }
        await page.getByTestId('inbox-button').first().click()
        for (const [width, height] of [[1200, 800], [900, 600]]) {
            await resizeMainWindow(app, width, height)
            await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
            const top = (await row(0).boundingBox())!.y
            await row(0).click()
            if (!before) {
                await expect(row(0)).toHaveAttribute('aria-expanded', 'true')
                expect((await row(0).boundingBox())!.y).toBe(top)
                const text = row(0).locator('[data-inbox-text]')
                expect(await text.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
                await expect(page.locator('[data-inbox-banner="r0"]')).toBeVisible()
            }
            await shot(`inbox-${width}x${height}`)
            await row(0).click()
            if (!before) await expect(row(0)).toHaveAttribute('aria-expanded', 'false')
        }
        if (before) return
        await row(0).click()
        await row(2).click()
        await expect(page.locator('[data-inbox-banner="r2"]')).toBeVisible()
        await expect(row(0)).not.toHaveAttribute('aria-expanded')
        await expect(row(2)).toHaveAttribute('aria-expanded', 'false')
        expect((await page.evaluate(() => window.api.getInbox())).filter(r => r.readAt)).toEqual([])
    } finally {
        await closeApp(ctx)
    }
})
