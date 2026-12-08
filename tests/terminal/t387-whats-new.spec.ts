import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'
import { WHATS_NEW_IDS } from '../../src/renderer/src/components/WhatsNew/whatsNewItems'

/**
 * T387 What's new (onboarding-1206 r2), in the real app:
 *  - someone who finished the wizard and saw Map · Board · Phone gets a Tip for the one row they have not seen,
 *    and its card is a single page (no ‹ ›); Show me opens Settings › Remote hosts,
 *  - an existing user (from before the wizard) gets every unseen row; someone who skipped the wizard gets none,
 *  - ←/→ belong to the card only while it has the keyboard: in a terminal they stay the terminal's;
 *    with the keyboard on the Map page, Esc is the page's (back to the session), not held by the card.
 */

interface Sandbox { root: string; project: string; climanagerHome: string }

function makeSandbox(): Sandbox {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 't387-'))
    const project = path.join(root, 'proj')
    const climanagerHome = path.join(root, 'climanager-home')
    for (const dir of [project, climanagerHome]) fs.mkdirSync(dir, { recursive: true })
    return { root, project, climanagerHome }
}

function readConfig(userDataDir: string): Record<string, any> {
    return JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'))
}

async function launch(sandbox: Sandbox, onboarding: Record<string, unknown>): Promise<LaunchResult> {
    const ctx = await launchAppWithWorkspaces(
        [{ id: 'p', name: 'proj', path: sandbox.project, sessions: [{ id: 's1', name: 'work', cwd: sandbox.project }] }],
        {
            settings: { controlApi: { enabled: false, port: 0, aiFolderName: 'AI Work' } },
            env: { CLIMANAGER_HOME: sandbox.climanagerHome },
            config: { onboarding }
        }
    )
    await resizeMainWindow(ctx.app, 1280, 800)
    return ctx
}

let sandbox: Sandbox | null = null
let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (sandbox) fs.rmSync(sandbox.root, { recursive: true, force: true })
    sandbox = null
})

async function showSession(page: LaunchResult['page']): Promise<void> {
    await page.locator('[data-session-item="s1"]').first().click({ timeout: 15_000 })
    await expect(page.locator('[data-session-id="s1"] .xterm')).toBeVisible({ timeout: 15_000 })
}

test('a row added later reaches someone who saw the rest: one page, no ‹ ›, Show me opens Settings › Remote hosts', async () => {
    test.setTimeout(120_000)
    sandbox = makeSandbox()
    const seenBefore = WHATS_NEW_IDS.filter((id) => id !== 'remote-hosts')
    ctx = await launch(sandbox, { finishedAt: 1, mainAgent: 'claude', whatsNewSeen: seenBefore })
    const { page, userDataDir } = ctx
    await showSession(page)
    const tip = page.locator('[data-whats-new-tip]')
    await expect(tip).toHaveAttribute('data-whats-new-tip', 'remote-hosts', { timeout: 10_000 })
    await expect(tip).not.toContainText('more to see')
    await expect.poll(() => readConfig(userDataDir).onboarding.whatsNewSeen).toEqual([...seenBefore, 'remote-hosts'])
    await tip.locator('[data-whats-new-tip-show]').click()
    await expect(page.getByTestId('settings-category-remote-hosts')).toHaveClass(/bg-blue-600/)
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    const card = page.locator('[data-whats-new-card]')
    await expect(card).toHaveAttribute('data-whats-new-card', 'remote-hosts')
    await expect(card.locator('[data-whats-new-count]')).toHaveCount(0)
    await card.locator('[data-whats-new-done]').click()
    await expect(card).toHaveCount(0)
    expect(ctx.pageErrors).toEqual([])
})

test('an existing user (before the wizard) gets every row; someone who skipped the wizard gets none', async () => {
    test.setTimeout(150_000)
    sandbox = makeSandbox()
    ctx = await launch(sandbox, {})
    const { page, userDataDir } = ctx
    await showSession(page)
    const tip = page.locator('[data-whats-new-tip]')
    await expect(tip).toHaveAttribute('data-whats-new-tip', WHATS_NEW_IDS[0], { timeout: 10_000 })
    await expect(tip).toContainText(`And ${WHATS_NEW_IDS.length - 1} more to see.`)
    await expect.poll(() => readConfig(userDataDir).onboarding?.whatsNewSeen).toEqual([...WHATS_NEW_IDS])
    expect(typeof readConfig(userDataDir).onboarding?.existingUserAt).toBe('number')
    expect(readConfig(userDataDir).onboarding?.finishedAt).toBeUndefined()
    await closeApp(ctx)

    ctx = await launch(sandbox, { skippedAt: 1 })
    await showSession(ctx.page)
    await ctx.page.waitForTimeout(3000)
    await expect(ctx.page.locator('[data-whats-new-tip]')).toHaveCount(0)
    expect(readConfig(ctx.userDataDir).onboarding?.whatsNewSeen).toBeUndefined()
    expect(readConfig(ctx.userDataDir).onboarding?.existingUserAt).toBeUndefined()
})

test('←/→ page the card only while it has the keyboard; in the terminal they are the terminal\'s', async () => {
    test.setTimeout(120_000)
    sandbox = makeSandbox()
    ctx = await launch(sandbox, { finishedAt: 1 })
    const { page } = ctx
    await showSession(page)
    await page.locator('[data-whats-new-tip-show]').click({ timeout: 10_000 })
    const card = page.locator('[data-whats-new-card]')
    await expect(card).toHaveAttribute('data-whats-new-card', 'map')
    await expect(card.locator('[data-whats-new-done]')).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(card).toHaveAttribute('data-whats-new-card', 'board')
    // the keyboard on the Map page: Esc leaves the page, the card stays
    await page.locator('[data-map-page]').click({ position: { x: 20, y: 400 } })
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-map-page]')).toBeHidden()
    await expect(card).toHaveAttribute('data-whats-new-card', 'board')
    // back to the session (the card stays), the keyboard in its terminal: arrows no longer page
    await page.locator('[data-session-item="s1"]').first().click()
    await expect(page.locator('[data-map-page]')).toBeHidden()
    await page.locator('[data-session-id="s1"] .xterm').click()
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.xterm'))).toBe(true)
    await page.evaluate(() => {
        const seen: string[] = []
        ;(window as unknown as { __t387Keys: string[] }).__t387Keys = seen
        document.addEventListener('keydown', (event) => { if ((event.target as Element | null)?.closest?.('.xterm')) seen.push(event.key) }, true)
    })
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowLeft')
    await expect(card).toHaveAttribute('data-whats-new-card', 'board')
    await expect(card).toBeVisible()
    expect(await page.evaluate(() => (window as unknown as { __t387Keys: string[] }).__t387Keys)).toEqual(['ArrowRight', 'ArrowLeft'])
})
