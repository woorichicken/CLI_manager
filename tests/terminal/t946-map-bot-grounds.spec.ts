import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T946 — Map › All: each bot stands on its own pale ground with all it opened (e1c3df5c, the person's pick of six). A
 * bot that opened nothing has one too; the trees and «Not in a tree» have none. It holds at 50%, after Hide in Map,
 * under a search and under the hover card, and it never takes a click from a pill.
 *
 * Fails on the build before it: no `[data-map-bot-ground]`. T946_SHOTS is a folder for captures.
 */

const SHOTS = process.env.T946_SHOTS ?? ''
const FAMILY: Record<string, string[]> = {
    content: ['b-content'],
    event: ['b-event', 'e1', 'e2', 'e3'],
    gongmo: ['b-gongmo', 'g1', 'g2', 'g2x'],
    scout: ['b-scout']
}
const OUTSIDE = ['lead', 'work', 'stray']
/** The ring of the current search match reaches this far past its pill. */
const FOUND_RING_WIDTH = 3

let ctx: LaunchResult | null = null
const temp: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

interface Box { x: number; y: number; width: number; height: number }
const mapOf = (page: Page) => page.locator('[data-map-page][data-active="true"]')
const pill = (page: Page, id: string) => mapOf(page).locator(`[data-map-node="${id}"]`)
const boxOf = async (page: Page, id: string): Promise<Box> => (await pill(page, id).boundingBox())!
const groundsOf = (page: Page): Promise<Array<Box & { bot: string }>> =>
    mapOf(page).locator('[data-map-bot-ground]').evaluateAll((all) => all.map((ground) => {
        const { x, y, width, height } = ground.getBoundingClientRect()
        return { bot: ground.getAttribute('data-map-bot-ground')!.replace('b-', ''), x, y, width, height }
    }))
const holds = (ground: Box, inner: Box, room = 0): boolean =>
    inner.x - room >= ground.x && inner.y - room >= ground.y &&
    inner.x + inner.width + room <= ground.x + ground.width && inner.y + inner.height + room <= ground.y + ground.height
const touches = (a: Box, b: Box): boolean => a.y < b.y + b.height && b.y < a.y + a.height

async function expectGrounds(page: Page, bots: string[]): Promise<void> {
    await expect.poll(async () => (await groundsOf(page)).map((ground) => ground.bot)).toEqual(bots)
    const grounds = await groundsOf(page)
    for (const ground of grounds) {
        for (const id of FAMILY[ground.bot]) expect(holds(ground, await boxOf(page, id)), `${id} on ${ground.bot}`).toBe(true)
        const others = [...OUTSIDE, ...bots.filter((bot) => bot !== ground.bot).flatMap((bot) => FAMILY[bot])]
        for (const id of others) expect(touches(ground, await boxOf(page, id)), `${id} off ${ground.bot}`).toBe(false)
        expect(ground.width, 'every bot’s ground is as wide').toBeCloseTo(grounds[0].width, 1)
    }
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `t946-${name}.png`) })
}

test('T946 each bot of the Map on its own ground — 50%, Hide in Map, search, hover card', async () => {
    test.setTimeout(120_000)
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't946-ws-')))
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't946-home-')))
    temp.push(dir, home)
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
                id: 'ws-t946', name: 'Company', path: dir,
                sessions: [
                    { id: 'lead', name: '제품 팀장' }, { id: 'work', name: '로그인 고치기' }, { id: 'stray', name: '비용 확인' },
                    { id: 'e1', name: '인스타 응모' }, { id: 'e2', name: '당첨 확인' }, { id: 'e3', name: '웹 이벤트' },
                    { id: 'g1', name: '요강 읽기' }, { id: 'g2', name: '초안 쓰기' }, { id: 'g2x', name: '심사 A' }
                ]
            },
            ...Object.keys(FAMILY).map((name) => ({ id: `ws-${name}`, name, path: botHome(name), sessions: [{ id: `b-${name}`, name, bot: name }] }))
        ],
        {
            env: { CLIMANAGER_HOME: home },
            settings: { showHomeWorkspace: false },
            config: {
                sessionRelations: [['lead', 'work'], ['b-event', 'e1'], ['b-event', 'e2'], ['b-event', 'e3'], ['b-gongmo', 'g1'], ['b-gongmo', 'g2'], ['g2', 'g2x']]
                    .map(([from, to], at) => ({ from, to, kind: 'opened', at: at + 1 }))
            }
        }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1200, 800)
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    const map = mapOf(page)
    const all = map.locator('[data-map-scope-all]')
    if (await all.getAttribute('aria-pressed') !== 'true') await all.click()
    await expect(pill(page, 'b-scout')).toBeVisible({ timeout: 15_000 })

    await test.step('every bot, one that opened nothing too', async () => {
        await expectGrounds(page, ['content', 'event', 'gongmo', 'scout'])
        await shot(page, 'all')
    })

    await test.step('50%', async () => {
        const [full] = await groundsOf(page)
        const canvas = map.locator('[data-map-canvas]')
        while (await canvas.getAttribute('data-map-zoom') !== '0.5') {
            const was = await canvas.getAttribute('data-map-zoom')
            await map.locator('[data-map-zoom-out]').click()
            await expect(canvas).not.toHaveAttribute('data-map-zoom', was!)
        }
        await expectGrounds(page, ['content', 'event', 'gongmo', 'scout'])
        const [half] = await groundsOf(page)
        expect(half.height).toBeCloseTo(full.height / 2, 1)
        expect(half.width).toBeCloseTo(full.width / 2, 1)
        await shot(page, 'half')
        await map.locator('button[title^="Actual size"]').click()
        await expect(canvas).toHaveAttribute('data-map-zoom', '1')
    })

    await test.step('a search: the ring stays on its bot’s ground', async () => {
        await map.locator('input[aria-label="Find a session in the map"]').fill('심사')
        await expect(pill(page, 'g2x')).toHaveAttribute('data-map-found', 'current')
        await expectGrounds(page, ['content', 'event', 'gongmo', 'scout'])
        const gongmo = (await groundsOf(page)).find((ground) => ground.bot === 'gongmo')!
        expect(holds(gongmo, await boxOf(page, 'g2x'), FOUND_RING_WIDTH)).toBe(true)
    })

    await test.step('the hover card is over the grounds', async () => {
        await pill(page, 'e1').hover()
        const card = map.locator('[data-map-card]')
        await expect(card).toBeVisible()
        await shot(page, 'search-card')
        const cardBox = (await card.boundingBox())!
        expect((await groundsOf(page)).some((ground) => touches(ground, cardBox) && ground.x < cardBox.x + cardBox.width && cardBox.x < ground.x + ground.width), 'the card lies over a ground').toBe(true)
        // the card and the grounds let the pointer through: made to take it here, the topmost of the two answers
        const top = await card.evaluate((el) => {
            const style = document.createElement('style')
            style.textContent = '[data-map-card],[data-map-bot-ground]{pointer-events:auto!important}'
            document.head.append(style)
            const box = el.getBoundingClientRect()
            const ground = Array.from(document.querySelectorAll('[data-map-bot-ground]')).map((g) => g.getBoundingClientRect())
                .find((g) => g.top < box.bottom && g.bottom > box.top)!
            const y = (Math.max(ground.top, box.top) + Math.min(ground.bottom, box.bottom)) / 2
            const hit = document.elementFromPoint(box.left + 12, y)
            style.remove()
            return hit?.closest('[data-map-card]') !== null
        })
        expect(top).toBe(true)
        await map.locator('input[aria-label="Find a session in the map"]').fill('')
    })

    await test.step('Hide in Map takes a bot’s ground with it, Show all brings it back', async () => {
        await pill(page, 'b-event').click({ button: 'right' })
        await page.locator('[data-sidebar-menu="session"]').getByTestId('session-menu-hide-in-map').hover()
        await page.locator('[data-testid="session-menu-hide-in-map-submenu"] [data-hide-in-map="branch"]').click()
        await expect(pill(page, 'e1')).toHaveCount(0)
        await expectGrounds(page, ['content', 'gongmo', 'scout'])
        await shot(page, 'hidden')
        await map.getByText('Show all').click()
        await expectGrounds(page, ['content', 'event', 'gongmo', 'scout'])
    })

    await test.step('a pill on a ground still takes its click', async () => {
        await pill(page, 'b-content').click()
        await expect(page.locator('[data-session-peek="b-content"]')).toBeVisible()
    })
})
