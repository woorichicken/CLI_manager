import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { LaunchResult, closeApp, launchAppWithWorkspaces, openLoopTab, resizeMainWindow } from './helpers'

/**
 * T359 — fb-1205b c2fd7347: app page tabs (Loop, Board, Map, System Monitor, Plugins)
 * must completely cover the underlying session's top-left and top-right corners so its
 * emerald AI-control top border does not bleed through as green corner triangles.
 */

const SHOTS = process.env.FB1205B_SHOTS
const LABEL = process.env.FB1205B_LABEL ?? 'after'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

/** Counts noticeably green pixels in the top-left and top-right 8×8 CSS-pixel corners of `selector`. */
async function countCornerGreenPixels(page: Page, selector: string): Promise<{ left: number; right: number }> {
    const box = await page.locator(selector).boundingBox()
    if (!box) throw new Error(`Missing box for ${selector}`)
    const buf = await page.screenshot()
    const b64 = buf.toString('base64')
    return page.evaluate(
        async ({ dataUrl, rect }) => {
            const img = new Image()
            img.src = dataUrl
            await img.decode()
            const dpr = img.naturalWidth / window.innerWidth
            const canvas = document.createElement('canvas')
            canvas.width = img.naturalWidth
            canvas.height = img.naturalHeight
            const g = canvas.getContext('2d')!
            g.drawImage(img, 0, 0)

            const sample = (cssX: number, cssY: number): number => {
                const sx = Math.max(0, Math.floor(cssX * dpr))
                const sy = Math.max(0, Math.floor(cssY * dpr))
                const size = Math.max(4, Math.ceil(8 * dpr))
                const data = g.getImageData(sx, sy, Math.min(size, canvas.width - sx), Math.min(size, canvas.height - sy)).data
                let green = 0
                for (let i = 0; i < data.length; i += 4) {
                    const r = data[i], gr = data[i + 1], b = data[i + 2]
                    // Emerald border (#10b981 / 70%) over dark bg has distinctly elevated G over R and B
                    if (gr > r + 18 && gr > b + 12) green++
                }
                return green
            }

            return {
                left: sample(rect.x, rect.y),
                right: sample(rect.x + rect.width - 8, rect.y)
            }
        },
        { dataUrl: `data:image/png;base64,${b64}`, rect: box }
    )
}

test.describe('T359 app tab corner AI border bleed', () => {
    let ctx: LaunchResult | undefined
    let dir: string

    test.beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t359-'))
    })
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        fs.rmSync(dir, { recursive: true, force: true })
    })

    test('c2fd7347: Loop, Board, Map, System Monitor, and Plugins tabs hide the behind-session green AI top border completely', async () => {
        test.setTimeout(120_000)
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-359', name: 'T359 AI', path: dir, sessions: [{ id: 's-359-ai', name: 'T359 AI session' }] }],
            {
                config: {
                    workspaces: [{
                        id: 'ws-359', name: 'T359 AI', path: dir, createdAt: 1700000000000,
                        sessions: [{
                            id: 's-359-ai', name: 'T359 AI session', cwd: dir, type: 'regular',
                            aiControl: { client: 't359-client', since: 1700000000000 }
                        }]
                    }]
                }
            }
        )
        const { page, app } = ctx
        await resizeMainWindow(app, 1200, 800)

        // Confirm the green AI top border is actually visible on the underlying session first
        await page.locator('[data-session-item="s-359-ai"]').first().click()
        await expect(page.locator('[data-session-id="s-359-ai"] .bg-emerald-500\\/70')).toBeVisible()

        // 1) Loop tab
        await openLoopTab(page)
        await expect(page.locator('[data-loop-page]')).toHaveAttribute('data-active', 'true')
        await shot(page, 'c2fd7347')
        const loopGreen = await countCornerGreenPixels(page, '[data-loop-page]')
        expect(loopGreen, 'Loop tab top corners must not leak behind-session AI green border').toEqual({ left: 0, right: 0 })

        // 2) Board tab
        await page.getByTestId('sidebar-view-menu').click()
        await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
        await expect(page.locator('[data-board-page]')).toHaveAttribute('data-active', 'true')
        const boardGreen = await countCornerGreenPixels(page, '[data-board-page]')
        expect(boardGreen, 'Board tab top corners must not leak behind-session AI green border').toEqual({ left: 0, right: 0 })

        // 3) Map tab
        await page.getByTestId('sidebar-view-menu').click()
        await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
        await expect(page.locator('[data-map-page]')).toHaveAttribute('data-active', 'true')
        const mapGreen = await countCornerGreenPixels(page, '[data-map-page]')
        expect(mapGreen, 'Map tab top corners must not leak behind-session AI green border').toEqual({ left: 0, right: 0 })

        // 4) System Monitor tab
        await page.locator('button[title="System Monitor"]').click()
        await expect(page.locator('[data-system-monitor-page]')).toHaveAttribute('data-active', 'true')
        const monGreen = await countCornerGreenPixels(page, '[data-system-monitor-page]')
        expect(monGreen, 'System Monitor tab top corners must not leak behind-session AI green border').toEqual({ left: 0, right: 0 })

        // 5) Plugins tab (if header button is visible)
        const pluginsBtn = page.locator('button[title="Plugins"]')
        if (await pluginsBtn.count()) {
            await pluginsBtn.first().click()
            await expect(page.locator('[data-plugins-page]')).toHaveAttribute('data-active', 'true')
            const pluginsGreen = await countCornerGreenPixels(page, '[data-plugins-page]')
            expect(pluginsGreen, 'Plugins tab top corners must not leak behind-session AI green border').toEqual({ left: 0, right: 0 })
        }
    })
})
