import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T732 — the sidebar's Bots section takes a height (report b72e10db, 「높이 조절 가능했으면 좋겠음」). Six bots (home
 * folders with a SOUL.md under CLIMANAGER_HOME/bots). The section's top edge is a handle: dragged up the section grows
 * past the old 40% cap and the workspace list above shrinks, both scrolling inside; it stops at 70% of the sidebar and
 * at its heading plus one row; the height is kept in localStorage and comes back after a reload; ↑ ↓ on the focused
 * handle grow and shrink it; a double-click gives back the default (as tall as the rows, up to 40%).
 *
 * Fails on the code before this change: no `[data-sidebar-bots-resize]`. T732_BEFORE=1 only takes the capture (with
 * CLIMANAGER_TEST_APP_ROOT at the old build); T732_SHOTS is where the captures go, T732_LABEL their tail.
 */

const SHOTS = process.env.T732_SHOTS ?? ''
const LABEL = process.env.T732_LABEL ?? 'after'
const BEFORE = process.env.T732_BEFORE === '1'
const BOTS = Array.from({ length: 18 }, (_, i) => `bot-${String(i + 1).padStart(2, '0')}`)

let ctx: LaunchResult | null = null
const temp: string[] = []

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
    temp.push(dir)
    return dir
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `b72e10db-${name}-${LABEL}.png`) })
}

test('T732 the Bots section is dragged taller and shorter, kept, keyed and reset', async () => {
    const home = tempDir('t732-home-')
    for (const name of BOTS) {
        fs.mkdirSync(path.join(home, 'bots', name), { recursive: true })
        fs.writeFileSync(path.join(home, 'bots', name, 'SOUL.md'), `# ${name}\n`)
        fs.writeFileSync(path.join(home, 'bots', name, 'MEMORY.md'), '')
    }
    const workspaces = Array.from({ length: 14 }, (_, i) => ({
        id: `ws-${i}`,
        name: `Project ${String(i + 1).padStart(2, '0')}`,
        path: tempDir(`t732-ws-${i}-`),
        sessions: [{ id: `s-${i}`, name: `Session ${i + 1}` }]
    }))
    ctx = await launchAppWithWorkspaces(workspaces, {
        settings: { showHomeWorkspace: false, showSessionStatus: false },
        env: { CLIMANAGER_HOME: home }
    })
    const { page, app } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200)
    await page.locator('[data-session-item="s-0"]').first().click()

    const section = page.locator('[data-sidebar-bots]')
    await expect(section.locator('[data-sidebar-bot]')).toHaveCount(BOTS.length, { timeout: 15_000 })
    await shot(page, 'sidebar')
    if (BEFORE) return

    const handle = section.locator('[data-sidebar-bots-resize]')
    // r2: the handle tells its range from the start
    await expect(handle).toHaveAttribute('aria-valuemin', /^\d+$/)
    await expect(handle).toHaveAttribute('aria-valuemax', /^\d+$/)
    await expect(handle).toHaveAttribute('aria-valuenow', /^\d+$/)
    const list = page.getByTestId('sidebar-workspace-list')
    const sidebar = await section.evaluate(el => el.parentElement!.getBoundingClientRect().height)
    const start = (await section.boundingBox())!
    const listStart = (await list.boundingBox())!
    expect(start.height, 'the default: up to 40% of the sidebar').toBeLessThanOrEqual(sidebar * 0.4 + 1)

    // drag the top edge up: taller than the old cap, the list shrinks
    const grab = (await handle.boundingBox())!
    const x = grab.x + grab.width / 2
    const y = grab.y + grab.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y - 120, { steps: 6 })
    await page.mouse.up()
    const taller = (await section.boundingBox())!
    expect(taller.height).toBeGreaterThan(sidebar * 0.4 + 20)
    expect(Math.abs(taller.height - (start.height + 120))).toBeLessThanOrEqual(3)
    expect((await list.boundingBox())!.height).toBeLessThan(listStart.height - 100)
    await expect(section).toHaveAttribute('data-resized', 'true')
    const saved = Number(await page.evaluate(() => localStorage.getItem('sidebar-bots-height')))
    expect(Math.abs(saved - taller.height)).toBeLessThanOrEqual(1)
    await shot(page, 'sidebar-taller')

    // the top: 70% of the sidebar
    await page.mouse.move(x, taller.y + 2)
    await page.mouse.down()
    await page.mouse.move(x, 0, { steps: 6 })
    await page.mouse.up()
    expect((await section.boundingBox())!.height).toBeLessThanOrEqual(Math.floor(sidebar * 0.7) + 1)
    expect((await section.boundingBox())!.height).toBeGreaterThan(sidebar * 0.7 - 3)
    const scroll = section.locator('[data-sidebar-bots-scroll]')
    const listScrolls = await list.evaluate(el => el.scrollHeight > el.clientHeight)
    expect(listScrolls, 'the list above scrolls inside').toBe(true)

    // the bottom: the heading and one row
    const high = (await section.boundingBox())!
    await page.mouse.move(x, high.y + 2)
    await page.mouse.down()
    await page.mouse.move(x, 799, { steps: 6 })
    await page.mouse.up()
    const low = (await section.boundingBox())!
    const heading = (await section.locator('[data-sidebar-bots-heading]').boundingBox())!
    const firstRow = (await section.locator('[data-sidebar-bot-row]').first().boundingBox())!
    expect(low.height).toBeLessThan(start.height)
    expect(firstRow.y + firstRow.height, 'one row is whole').toBeLessThanOrEqual(low.y + low.height + 1)
    expect(heading.y).toBeGreaterThanOrEqual(low.y - 1)
    expect(await scroll.evaluate(el => el.scrollHeight > el.clientHeight), 'the rows scroll inside').toBe(true)

    // the keyboard: ↑ grows, ↓ shrinks, kept
    await handle.focus()
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    const keyed = (await section.boundingBox())!
    expect(Math.abs(keyed.height - (low.height + 32))).toBeLessThanOrEqual(2)
    await page.keyboard.press('ArrowDown')
    const back = (await section.boundingBox())!
    expect(Math.abs(back.height - (low.height + 16))).toBeLessThanOrEqual(2)
    await expect.poll(async () => Number(await page.evaluate(() => localStorage.getItem('sidebar-bots-height')))).toBe(Math.round(back.height))

    // kept across a reload
    await page.reload()
    await expect(section.locator('[data-sidebar-bot]')).toHaveCount(BOTS.length, { timeout: 15_000 })
    expect(Math.abs((await section.boundingBox())!.height - back.height)).toBeLessThanOrEqual(1)

    // r2: fewer bots than the kept height holds — as tall as the rows, no empty room; the kept height stays for later
    await handle.focus()
    await page.keyboard.press('Home')
    const kept = Number(await page.evaluate(() => localStorage.getItem('sidebar-bots-height')))
    for (const name of BOTS.slice(2)) fs.rmSync(path.join(home, 'bots', name), { recursive: true, force: true })
    await page.reload()
    await expect(section.locator('[data-sidebar-bot]')).toHaveCount(2, { timeout: 15_000 })
    await expect.poll(async () => {
        const outer = (await section.boundingBox())!
        const newButton = (await section.locator('[data-sidebar-bots-new]').boundingBox())!
        return outer.y + outer.height - (newButton.y + newButton.height)
    }, { message: 'no empty room under «New bot»' }).toBeLessThanOrEqual(16)
    expect((await section.boundingBox())!.height).toBeLessThan(kept - 50)
    expect(Number(await page.evaluate(() => localStorage.getItem('sidebar-bots-height')))).toBe(kept)

    // a double-click: back to the default
    await section.locator('[data-sidebar-bots-resize]').dblclick()
    await expect(section).not.toHaveAttribute('data-resized', 'true')
    expect(await page.evaluate(() => localStorage.getItem('sidebar-bots-height'))).toBeNull()
    const reset = (await section.boundingBox())!
    const resetButton = (await section.locator('[data-sidebar-bots-new]').boundingBox())!
    expect(reset.height).toBeLessThanOrEqual(sidebar * 0.4 + 1)
    expect(reset.y + reset.height - (resetButton.y + resetButton.height)).toBeLessThanOrEqual(16)
})

test('T732 r2 with the Playground on, the tallest Bots section leaves the Playground and the panel\'s foot on screen', async () => {
    const home = tempDir('t732-home-')
    for (const name of BOTS) {
        fs.mkdirSync(path.join(home, 'bots', name), { recursive: true })
        fs.writeFileSync(path.join(home, 'bots', name, 'SOUL.md'), `# ${name}\n`)
        fs.writeFileSync(path.join(home, 'bots', name, 'MEMORY.md'), '')
    }
    ctx = await launchAppWithWorkspaces([{ id: 'ws-0', name: 'Project', path: tempDir('t732-ws-'), sessions: [{ id: 's-0', name: 'Session' }] }], {
        settings: { showHomeWorkspace: false, showSessionStatus: false, showPlayground: true },
        env: { CLIMANAGER_HOME: home }
    })
    const { page, app } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200)
    const section = page.locator('[data-sidebar-bots]')
    await expect(section.locator('[data-sidebar-bot]')).toHaveCount(BOTS.length, { timeout: 15_000 })
    const newPlayground = page.getByRole('button', { name: 'New Playground' })
    await expect(newPlayground).toBeVisible()

    const handle = section.locator('[data-sidebar-bots-resize]')
    await handle.focus()
    await page.keyboard.press('Home')
    const grab = (await handle.boundingBox())!
    await page.mouse.move(grab.x + 20, grab.y + 2)
    await page.mouse.down()
    await page.mouse.move(grab.x + 20, 0, { steps: 6 })
    await page.mouse.up()
    const panel = (await section.evaluate(el => {
        const box = el.parentElement!.getBoundingClientRect()
        return { bottom: box.bottom, height: box.height }
    }))
    const button = (await newPlayground.boundingBox())!
    expect(button.y + button.height, 'New Playground stays inside the panel').toBeLessThanOrEqual(panel.bottom + 1)
    expect(button.y + button.height).toBeLessThanOrEqual(800)
    expect((await section.boundingBox())!.height).toBeGreaterThan(100)
    const list = (await page.getByTestId('sidebar-workspace-list').boundingBox())!
    expect(list.height, 'the list above keeps a row').toBeGreaterThanOrEqual(40)
    await shot(page, 'playground-max')
})
