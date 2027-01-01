import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

const BOT = 'release-notes-for-mobile-clients'

test('T2078 bot profile controls and home details fit beside the open sidebar', async ({}, info) => {
    const project = info.outputPath('workspace')
    const bots = info.outputPath('fixtures', 'a-long-parent-folder-for-release-and-translation-bots')
    const bot = path.join(bots, BOT)
    fs.mkdirSync(project, { recursive: true })
    fs.mkdirSync(bot, { recursive: true })
    fs.writeFileSync(path.join(bot, 'SOUL.md'), 'Review release notes.')
    fs.writeFileSync(path.join(bot, 'bot.json'), JSON.stringify({ displayName: 'Mobile release notes and translations', command: 'claude --model haiku' }))
    const ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'Review project', path: project, sessions: [] }], {
        noTerminals: true,
        settings: { showHomeWorkspace: false, showBots: true, botsFolder: bots, portFilter: { enabled: true, minPort: 65535, maxPort: 65535 } }
    })
    try {
        const { app, page } = ctx
        await page.getByTestId('sidebar-view-menu').click()
        await page.locator('[data-view-tab="bots"]').click()
        const detail = page.locator(`[data-bot-detail="${BOT}"]`)
        const edit = detail.locator('[data-bot-edit="profile"]')
        await expect(detail.locator('[data-bot-command]')).toHaveText('claude --model haiku')
        await expect(edit).toBeVisible()
        for (const width of [700, 1000, 1440]) {
            await resizeMainWindow(app, width, 900)
            await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
            await page.evaluate(() => document.fonts.ready.then(() => true))
            if (process.env.T2078_SHOTS) {
                await page.screenshot({ path: path.join(process.env.T2078_SHOTS, `bot-overview-${width}.png`) })
            }
            const layout = await detail.locator('[data-bot-section="overview"]').evaluate(overview => {
                const box = overview.getBoundingClientRect()
                const bounds = (selector: string) => overview.querySelector(selector)!.getBoundingClientRect()
                const outside = Array.from(overview.querySelectorAll('button, input, dt, dd')).flatMap(control => {
                    const rect = control.getBoundingClientRect()
                    return rect.width && rect.height && (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)
                        ? [control.getAttribute('aria-label') || control.textContent?.trim() || control.tagName]
                        : []
                })
                const labels = Array.from(overview.querySelectorAll('dt'), label => {
                    const name = label.getBoundingClientRect()
                    const value = label.nextElementSibling!.getBoundingClientRect()
                    return { stacked: value.top >= name.bottom - 0.5, leftAligned: Math.abs(name.left - value.left) < 0.5 }
                })
                const edit = bounds('[data-bot-edit="profile"]')
                const picture = bounds('[data-bot-picture-choose]')
                const text = overview.querySelector('dl dd:last-child .font-mono')!
                const range = document.createRange()
                range.selectNodeContents(text)
                const pathLineWidth = Math.max(...Array.from(range.getClientRects(), line => line.width))
                return { outside, labels, controlsSeparate: picture.right <= edit.left + 0.5 || picture.bottom <= edit.top + 0.5, pathWidthRatio: pathLineWidth / box.width }
            })
            expect.soft(layout.outside, `controls outside the ${width}px window's detail area`).toEqual([])
            expect.soft(layout.controlsSeparate, `profile buttons overlap at ${width}px`).toBe(true)
            expect.soft(layout.labels, `label and value placement at ${width}px`).toEqual(
                Array.from({ length: 2 }, () => ({ stacked: width === 700, leftAligned: width === 700 }))
            )
            if (width === 700) expect.soft(layout.pathWidthRatio, 'home path uses most of the available detail width').toBeGreaterThan(0.7)
        }
        await resizeMainWindow(app, 640, 900)
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(640)
        for (const button of ['[data-bot-detail-undo]', '[data-bot-cron-new="tidy"]']) {
            const past = await detail.locator(button).evaluate(element => element.getBoundingClientRect().right - element.closest('section')!.getBoundingClientRect().right)
            expect.soft(past, `${button} stays inside its section at 640px`).toBeLessThanOrEqual(0.5)
        }
        await resizeMainWindow(app, 700, 900)
        const nameWithHostBadge = await detail.locator('[data-bot-detail-name]').evaluate(name => {
            const alone = name.getBoundingClientRect()
            const badge = document.createElement('span')
            badge.style.cssText = 'flex-shrink:0;width:96px;height:20px'
            name.after(badge)
            const beside = name.getBoundingClientRect()
            badge.remove()
            return { alone: alone.height, beside: beside.height, width: beside.width }
        })
        expect.soft(nameWithHostBadge.beside, `the name keeps its lines beside another Mac's badge (${nameWithHostBadge.width}px wide)`).toBe(nameWithHostBadge.alone)
        await edit.click()
        await expect(detail.getByRole('textbox', { name: 'Shown name' })).toBeFocused()
        await detail.locator('[data-bot-profile-cancel]').click()
        expect(ctx.pageErrors).toEqual([])
    } finally {
        await closeApp(ctx)
    }
})
