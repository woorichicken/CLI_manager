import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T387 What's new (onboarding-1206 r2), in the real app:
 *  - someone who finished the wizard and saw Map · Board · Phone gets a Tip for the one row they have not seen,
 *    and its card is a single page (no ‹ ›); Show me opens Settings › Remote hosts,
 *  - an existing user (never through the wizard) gets nothing, even with every row unseen,
 *  - ←/→ belong to the card only while it has the keyboard: in a terminal they stay the terminal's.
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
    ctx = await launch(sandbox, { finishedAt: 1, mainAgent: 'claude', whatsNewSeen: ['map', 'board', 'phone'] })
    const { page, userDataDir } = ctx
    await showSession(page)
    const tip = page.locator('[data-whats-new-tip]')
    await expect(tip).toHaveAttribute('data-whats-new-tip', 'remote-hosts', { timeout: 10_000 })
    await expect(tip).not.toContainText('more to see')
    await expect.poll(() => readConfig(userDataDir).onboarding.whatsNewSeen).toEqual(['map', 'board', 'phone', 'remote-hosts'])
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

test('an existing user gets no What\'s new, though every row is unseen', async () => {
    test.setTimeout(120_000)
    sandbox = makeSandbox()
    ctx = await launch(sandbox, {})
    const { page, userDataDir } = ctx
    await showSession(page)
    await page.waitForTimeout(3000)
    await expect(page.locator('[data-whats-new-tip]')).toHaveCount(0)
    expect(readConfig(userDataDir).onboarding?.whatsNewSeen).toBeUndefined()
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
    // back to the session (the card stays), the keyboard in its terminal: arrows no longer page
    await page.locator('[data-session-item="s1"]').first().click()
    await expect(page.locator('[data-map-page]')).toBeHidden()
    await page.locator('[data-session-id="s1"] .xterm').click()
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.xterm'))).toBe(true)
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowLeft')
    await expect(card).toHaveAttribute('data-whats-new-card', 'board')
    await expect(card).toBeVisible()
})
