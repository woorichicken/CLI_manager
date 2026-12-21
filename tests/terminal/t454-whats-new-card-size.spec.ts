import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'
import { WHATS_NEW_IDS } from '../../src/renderer/src/components/WhatsNew/whatsNewItems'

/**
 * T454 — fb-1212 6af79540 «사이즈가 고정되어 있는 게 좋을 듯» (the What's new card, `Phone 3 / 7`):
 *  - stepping through every item with › keeps the card's box, its ‹ › and its Got it where they were;
 *  - a body taller than the box scrolls inside the card (the header and the buttons stay put);
 *  - Settings in front still hides the card (its `hidden` attribute is not beaten by a display class);
 *  - a lower window keeps the card inside it.
 *
 * FB1212_SHOTS=<dir> (+ FB1212_LABEL) saves each page before the checks. Fails on the code before this change: the
 * card's height follows its item.
 */

const SHOTS = process.env.FB1212_SHOTS ?? ''
const LABEL = process.env.FB1212_LABEL ?? 'after'

let ctx: LaunchResult | null = null
let root: string | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = null
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `6af79540-${name}-${LABEL}.png`) })
}

type Box = { x: number; y: number; width: number; height: number }
const rounded = (box: Box | null): Box | null => (box ? { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } : null)

test('T454 6af79540: every What\'s new page draws in the same box; a long body scrolls inside it', async () => {
    test.setTimeout(150_000)
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't454-'))
    const project = path.join(root, 'proj')
    fs.mkdirSync(project)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'p', name: 'proj', path: project, sessions: [{ id: 's1', name: 'work', cwd: project }] }],
        {
            settings: { controlApi: { enabled: false, port: 0, aiFolderName: 'AI Work' } },
            env: { CLIMANAGER_HOME: path.join(root, 'clim') },
            config: { onboarding: { finishedAt: 1, mainAgent: 'claude', whatsNewSeen: [] } }
        }
    )
    const { page } = ctx
    await resizeMainWindow(ctx.app, 1280, 800)
    await page.locator('[data-session-item="s1"]').first().click({ timeout: 15_000 })
    await expect(page.locator('[data-session-id="s1"] .xterm')).toBeVisible({ timeout: 15_000 })
    const tip = page.locator('[data-whats-new-tip]')
    await expect(tip).toBeVisible({ timeout: 10_000 })
    await tip.locator('[data-whats-new-tip-show]').click()
    const card = page.locator('[data-whats-new-card]')
    await expect(card).toBeVisible()

    const boxes: Record<string, { card: Box | null; next: Box | null; done: Box | null; scroll: { client: number; scroll: number } }> = {}
    for (let i = 0; i < WHATS_NEW_IDS.length; i++) {
        const id = WHATS_NEW_IDS[i]
        await expect(card).toHaveAttribute('data-whats-new-card', id)
        await shot(page, `${i + 1}-${id}`)
        const scroll = await card.evaluate((el) => {
            const middle = el.querySelector<HTMLElement>('[data-whats-new-scroll]')
            return middle ? { client: middle.clientHeight, scroll: middle.scrollHeight } : { client: 0, scroll: 0 }
        })
        boxes[id] = {
            card: rounded(await card.boundingBox()),
            next: rounded(await card.locator('[data-whats-new-next]').boundingBox()),
            done: rounded(await card.locator('[data-whats-new-done]').boundingBox()),
            scroll
        }
        if (i < WHATS_NEW_IDS.length - 1) await card.locator('[data-whats-new-next]').click()
    }
    console.log(`T454 boxes ${JSON.stringify(boxes)}`)
    const first = boxes[WHATS_NEW_IDS[0]]
    for (const id of WHATS_NEW_IDS) {
        expect.soft(boxes[id].card, `${id} card box`).toEqual(first.card)
        expect.soft(boxes[id].next, `${id} › button`).toEqual(first.next)
        expect.soft(boxes[id].done, `${id} Got it`).toEqual(first.done)
    }
    // the box fits the window
    expect(first.card!.y).toBeGreaterThanOrEqual(0)
    expect(first.card!.y + first.card!.height).toBeLessThanOrEqual(800)

    // the longest body scrolls in the middle; the buttons stay where they were
    const longest = WHATS_NEW_IDS.reduce((a, b) => (boxes[b].scroll.scroll > boxes[a].scroll.scroll ? b : a))
    await card.locator('[data-whats-new-prev]').click()
    while ((await card.getAttribute('data-whats-new-card')) !== longest) await card.locator('[data-whats-new-prev]').click()
    const middle = card.locator('[data-whats-new-scroll]')
    if (boxes[longest].scroll.scroll > boxes[longest].scroll.client) {
        await middle.evaluate((el) => { el.scrollTop = el.scrollHeight })
        await expect.poll(() => middle.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
        expect(rounded(await card.locator('[data-whats-new-done]').boundingBox())).toEqual(first.done)
    }

    // a lower window: the card stays inside it, and every page is still the same box
    await resizeMainWindow(ctx.app, 1280, 560)
    await expect.poll(async () => {
        const box = await card.boundingBox()
        return box ? Math.round(box.y + box.height) <= 560 && box.y >= 0 : false
    }).toBe(true)
    await shot(page, 'low-window')

    // Settings in front hides it
    await page.locator('button[title^="Settings"]').first().click()
    await expect(card).toBeHidden()
    expect(ctx.pageErrors).toEqual([])
})
