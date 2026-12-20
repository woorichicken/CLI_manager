import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, openMapAround, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T731 — the Map's Bots band in the app (report d703e9e8). A lead opened two workers and the bot «event»; event opened
 * two sessions; the bot «content» is in no tree; «stray» is in no tree either. Map › All sessions: a «Bots» label under
 * the trees and above «Not in a tree», event and content in its first column, event's sessions to its right, no line
 * from the lead into event, the lead keeps its workers. Find reaches a session in the band; Hide in Map hides a bot,
 * its branch takes the band away, Show all brings it back. Around event still shows the lead above it (Around is as
 * before).
 *
 * Fails on the code before this change: no `[data-map-bots-label]`, event sits under the lead. T731_BEFORE=1 only takes
 * the capture (with CLIMANAGER_TEST_APP_ROOT at the old build); T731_SHOTS is where the captures go, T731_LABEL their tail.
 */

const SHOTS = process.env.T731_SHOTS ?? ''
const LABEL = process.env.T731_LABEL ?? 'after'
const BEFORE = process.env.T731_BEFORE === '1'
const softly = expect.configure({ soft: true })

const LEAD = 'm-lead'
const WORK_A = 'm-work-a'
const WORK_B = 'm-work-b'
const EVENT = 'm-event'
const INSTA = 'm-insta'
const WEB = 'm-web'
const CONTENT = 'm-content'
const STRAY = 'm-stray'

let ctx: LaunchResult | null = null
const temp: string[] = []

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const map = (page: Page) => page.locator('[data-map-page][data-active="true"]')
const pill = (page: Page, id: string) => map(page).locator(`[data-map-node="${id}"]`)
const sessionMenu = (page: Page) => page.locator('[data-sidebar-menu="session"]')

async function box(page: Page, id: string): Promise<{ x: number; y: number; width: number; height: number }> {
    const found = await pill(page, id).boundingBox()
    if (!found) throw new Error(`no pill ${id}`)
    return found
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `d703e9e8-${name}-${LABEL}.png`) })
}

async function hideFromPill(page: Page, id: string, unit: 'session' | 'branch'): Promise<void> {
    await pill(page, id).click({ button: 'right' })
    await sessionMenu(page).getByTestId('session-menu-hide-in-map').hover()
    await page.locator(`[data-testid="session-menu-hide-in-map-submenu"] [data-hide-in-map="${unit}"]`).click()
    await expect(sessionMenu(page)).toHaveCount(0)
}

test('T731 Map › All sessions draws the bots in their own band', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't731-ws-')))
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't731-home-')))
    temp.push(dir, home)
    // a bot's mark lives on a session in its home (a mark elsewhere is taken off at start — T572)
    const botHome = (name: string): string => {
        const folder = path.join(home, 'bots', name)
        fs.mkdirSync(folder, { recursive: true })
        fs.writeFileSync(path.join(folder, 'SOUL.md'), `# ${name}\n`)
        fs.writeFileSync(path.join(folder, 'MEMORY.md'), '')
        return folder
    }
    ctx = await launchAppWithWorkspaces(
        [
            {
                id: 'ws-t731',
                name: 'Company',
                path: dir,
                sessions: [
                    { id: LEAD, name: '공모전 팀장' },
                    { id: WORK_A, name: '제작 묶음 A' },
                    { id: WORK_B, name: '제작 묶음 B' },
                    { id: INSTA, name: '이벤트 인스타' },
                    { id: WEB, name: '이벤트 웹' },
                    { id: STRAY, name: '대화: 비용 확인' }
                ]
            },
            { id: 'ws-event', name: 'event', path: botHome('event'), sessions: [{ id: EVENT, name: 'event', bot: 'event' }] },
            { id: 'ws-content', name: 'content', path: botHome('content'), sessions: [{ id: CONTENT, name: 'content', bot: 'content' }] }
        ],
        {
            env: { CLIMANAGER_HOME: home },
            settings: { showHomeWorkspace: false, showSessionStatus: false },
            config: {
                sessionRelations: [
                    { from: LEAD, to: WORK_A, kind: 'opened', at: 1 },
                    { from: LEAD, to: EVENT, kind: 'opened', at: 2 },
                    { from: LEAD, to: WORK_B, kind: 'opened', at: 3 },
                    { from: EVENT, to: INSTA, kind: 'opened', at: 4 },
                    { from: EVENT, to: WEB, kind: 'opened', at: 5 }
                ]
            }
        }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200)
    await page.locator(`[data-session-item="${STRAY}"]`).first().click()
    await expect(page.locator('[data-sidebar-bot="event"]')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })

    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(map(page)).toBeVisible()
    const all = map(page).locator('[data-map-scope-all]')
    if (await all.getAttribute('aria-pressed') !== 'true') await all.click()
    await expect(pill(page, LEAD)).toBeVisible({ timeout: 15_000 })
    await shot(page, 'map')
    if (BEFORE) return

    const label = map(page).locator('[data-map-bots-label]')
    await expect(label).toHaveText('Bots')
    const loose = map(page).locator('[data-map-loose-label]')
    await expect(loose).toBeVisible()

    const lead = await box(page, LEAD)
    const event = await box(page, EVENT)
    const content = await box(page, CONTENT)
    const insta = await box(page, INSTA)
    const web = await box(page, WEB)
    const stray = await box(page, STRAY)
    const labelBox = (await label.boundingBox())!
    const looseBox = (await loose.boundingBox())!
    const treeBottom = Math.max(lead.y, (await box(page, WORK_A)).y, (await box(page, WORK_B)).y) + lead.height

    expect(event.x, 'the bots stand in the first column').toBeCloseTo(lead.x, 0)
    expect(content.x).toBeCloseTo(lead.x, 0)
    expect(labelBox.y, 'the band starts under the trees').toBeGreaterThanOrEqual(treeBottom - 1)
    expect(Math.min(event.y, content.y)).toBeGreaterThan(labelBox.y)
    expect(content.y, 'the band in name order').toBeLessThan(event.y)
    expect(insta.x, 'what the bot opened follows it').toBeGreaterThan(event.x + event.width)
    expect(web.x).toBeCloseTo(insta.x, 0)
    expect(looseBox.y, '«Not in a tree» after the band').toBeGreaterThan(Math.max(event.y, content.y, insta.y, web.y))
    expect(stray.y).toBeGreaterThan(looseBox.y)

    const edges = await map(page).locator('[data-map-edge]').evaluateAll(els => els.map(el => el.getAttribute('data-map-edge')))
    expect(edges).not.toContain(`${LEAD}>${EVENT}`)
    expect(edges).toEqual(expect.arrayContaining([`${LEAD}>${WORK_A}`, `${LEAD}>${WORK_B}`, `${EVENT}>${INSTA}`, `${EVENT}>${WEB}`]))

    // Find reaches a session in the band
    await page.keyboard.press('Meta+f')
    await map(page).locator('[data-map-find-input]').fill('인스타')
    await expect(pill(page, INSTA)).toHaveAttribute('data-map-found', 'current')
    await map(page).locator('[data-map-find-input]').fill('')

    // Hide in Map works in the band: the bot alone, then its branch takes the band away
    await hideFromPill(page, CONTENT, 'session')
    await expect(pill(page, CONTENT)).toHaveCount(0)
    await expect(label).toBeVisible()
    await hideFromPill(page, EVENT, 'branch')
    await expect(pill(page, EVENT)).toHaveCount(0)
    await expect(pill(page, INSTA)).toHaveCount(0)
    await expect(pill(page, WORK_A), 'the lead keeps its workers').toBeVisible()
    await expect(label).toHaveCount(0)
    await map(page).locator('[data-map-show-all]').click()
    await expect(label).toBeVisible()
    await expect(pill(page, EVENT)).toBeVisible()

    // r2: «This branch (+N)» counts the tree on screen, and hides that many
    const branchCount = async (id: string): Promise<number> => {
        await pill(page, id).click({ button: 'right' })
        await sessionMenu(page).getByTestId('session-menu-hide-in-map').hover()
        const text = await page.locator('[data-testid="session-menu-hide-in-map-submenu"] [data-hide-in-map="branch"]').innerText()
        await page.keyboard.press('Escape')
        await expect(sessionMenu(page)).toHaveCount(0)
        await expect(map(page)).toBeVisible()
        return Number(/\+(\d+)/.exec(text)?.[1] ?? 0)
    }
    const pillCount = () => map(page).locator('[data-map-node]').count()
    expect.soft(await branchCount(LEAD), 'All: the lead\'s branch is its two workers, not the bot').toBe(2)
    const before = await pillCount()
    await hideFromPill(page, LEAD, 'branch')
    await softly.poll(pillCount, { timeout: 3_000 }).toBe(before - 3)
    await softly(pill(page, EVENT)).toBeVisible({ timeout: 3_000 })
    await map(page).locator('[data-map-show-all]').click()
    await expect.poll(pillCount).toBe(before)

    // r2: a bot with children hidden alone — its children stand alone, not under the lead it was opened by
    await hideFromPill(page, EVENT, 'session')
    await expect(pill(page, EVENT)).toHaveCount(0)
    const keys = await map(page).locator('[data-map-edge]').evaluateAll(els => els.map(el => el.getAttribute('data-map-edge')))
    expect.soft(keys.filter(key => key?.endsWith(`>${INSTA}`) || key?.endsWith(`>${WEB}`))).toEqual([])
    expect.soft((await box(page, INSTA)).x).toBeCloseTo((await box(page, LEAD)).x, 0)
    expect.soft((await box(page, WEB)).x).toBeCloseTo((await box(page, LEAD)).x, 0)
    await map(page).locator('[data-map-show-all]').click()
    await expect(pill(page, EVENT)).toBeVisible()

    // Around is as before: the lead is still above the bot
    await openMapAround(page, EVENT)
    await expect(map(page).locator('[data-related-list]')).toContainText('공모전 팀장')

    // r2: Around › Map draws the bot under the lead, so its branch there counts what the bot opened
    await openMapAround(page, LEAD)
    await map(page).locator('[data-map-view-option="map"]').click()
    await expect(pill(page, EVENT)).toBeVisible()
    expect.soft(await branchCount(EVENT), 'Around: the bot\'s branch is what it opened').toBe(2)
})
