import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, type LaunchResult } from './helpers'

/**
 * T560 — fb-1218. 99bedfb6: an edit of «Claude account on this Mac» (Settings › Agents) is saved by the footer Save too,
 * also after moving to another category; a bad name keeps Settings open on Agents with the reason; Cancel drops it.
 * 875283ab: the folder row's hover icons and the Settings close × have a tooltip and an accessible name.
 * `T560_SHOTS=<dir>` + `T560_LABEL` keep `<report id8>-<label>.png` at 1200×800.
 */

const SHOTS = process.env.T560_SHOTS
const LABEL = process.env.T560_LABEL ?? 'after'

const stored = (userDataDir: string): unknown =>
    JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).localClaudeAccount

const dialog = (page: Page) => page.locator('[data-settings-dialog]')
const footerSave = (page: Page) => dialog(page).locator(':scope > div').last().getByRole('button', { name: 'Save', exact: true })

async function openAgents(page: Page): Promise<void> {
    await page.locator('button[title^="Settings"]').first().click()
    await dialog(page).getByTestId('settings-category-agents').click()
    await page.getByTestId('local-claude-account-setting').scrollIntoViewIfNeeded()
}

async function shot(page: Page, id: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${id}-${LABEL}.png`) })
}

test.describe('T560 Settings footer Save and icon names', () => {
    let app: LaunchResult | null = null
    const temps: string[] = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }

    test.afterEach(async () => {
        if (app) await closeApp(app).catch(() => undefined)
        app = null
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    })

    async function launch(): Promise<LaunchResult> {
        const home = temp('climanager-t560-home-')
        const folder = temp('climanager-t560-ws-')
        app = await launchAppWithWorkspaces([{ id: 'ws-560', name: 'T560', path: folder, sessions: [{ id: 's-560', name: 'Shell' }] }], {
            env: { HOME: home }
        })
        await app.page.setViewportSize({ width: 1200, height: 800 }).catch(() => undefined)
        return app
    }

    test('99bedfb6: the footer Save keeps the account edit; a bad name stays open; Cancel drops it', async () => {
        test.setTimeout(120_000)
        const { page, userDataDir } = await launch()

        await openAgents(page)
        await expect(page.getByTestId('local-claude-account-mode')).toHaveValue('none')
        await page.getByTestId('local-claude-account-mode').selectOption('fixed')
        await page.getByTestId('local-claude-account-name').fill('qa1218')
        await footerSave(page).click()
        await expect(dialog(page)).toHaveCount(0)
        await page.waitForTimeout(500)

        // reopened, as the report did: the shot is taken before judging so the old build leaves its picture too
        await openAgents(page)
        await expect(page.getByTestId('local-claude-account-mode')).toBeEnabled()
        await shot(page, '99bedfb6')
        expect(stored(userDataDir)).toEqual({ mode: 'fixed', name: 'qa1218' })
        await expect(page.getByTestId('local-claude-account-mode')).toHaveValue('fixed')
        await expect(page.getByTestId('local-claude-account-name')).toHaveValue('qa1218')

        // the edit survives leaving the category before the footer Save
        await page.getByTestId('local-claude-account-name').fill('night')
        await dialog(page).getByTestId('settings-category-general').click()
        await footerSave(page).click()
        await expect(dialog(page)).toHaveCount(0)
        await expect.poll(() => stored(userDataDir), { timeout: 5_000 }).toEqual({ mode: 'fixed', name: 'night' })

        // a bad name: nothing saved, Settings comes back to Agents with the name field in view and says why
        await openAgents(page)
        await page.getByTestId('local-claude-account-name').fill('x;rm')
        await dialog(page).getByTestId('settings-category-general').click()
        await footerSave(page).click()
        await expect(dialog(page)).toHaveCount(1)
        await expect(page.getByTestId('local-claude-account-error')).toContainText('Not saved')
        await expect(page.getByTestId('local-claude-account-name')).toBeFocused()
        await expect(page.getByTestId('local-claude-account-name')).toBeInViewport()
        await expect(page.getByTestId('local-claude-account-error')).toBeInViewport()
        // moving away and back does not pull the focus again
        await dialog(page).getByTestId('settings-category-general').click()
        await dialog(page).getByTestId('settings-category-agents').click()
        await expect(page.getByTestId('local-claude-account-name')).not.toBeFocused()
        await expect(page.getByTestId('local-claude-account-name')).toHaveValue('x;rm')
        expect(stored(userDataDir)).toEqual({ mode: 'fixed', name: 'night' })

        // Cancel drops the edit: the next open shows what is saved
        await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click()
        await expect(dialog(page)).toHaveCount(0)
        await page.locator('button[title^="Settings"]').first().click()
        await dialog(page).getByTestId('settings-category-agents').click()
        // read at once, not retried: the reopened window must not flash the old edit or its error first
        expect(await page.getByTestId('local-claude-account-error').count()).toBe(0)
        expect(await page.getByTestId('local-claude-account-name').inputValue().catch(() => '')).not.toBe('x;rm')
        await expect(page.getByTestId('local-claude-account-name')).toHaveValue('night')
        await expect(page.getByTestId('local-claude-account-error')).toHaveCount(0)

        // back to None through the footer Save
        await page.getByTestId('local-claude-account-mode').selectOption('none')
        await footerSave(page).click()
        await expect(dialog(page)).toHaveCount(0)
        await expect.poll(() => stored(userDataDir) ?? { mode: 'none' }, { timeout: 5_000 }).toEqual({ mode: 'none' })
    })

    test('875283ab: the folder row icons and the Settings × have a tooltip and a name', async () => {
        test.setTimeout(90_000)
        const { page } = await launch()

        const editor = page.locator('button[title="Open in editor"]').first()
        const row = editor.locator('xpath=ancestor::div[contains(@class,"group")][1]')
        await row.hover()
        const bar = editor.locator('..')
        const buttons = bar.locator('button')
        await expect(buttons).toHaveCount(3)
        const names = await buttons.evaluateAll((els) => els.map((el) => ({ title: el.getAttribute('title'), label: el.getAttribute('aria-label') })))

        await page.locator('button[title^="Settings"]').first().click()
        const close = dialog(page).locator('button').first()
        const closeName = { title: await close.getAttribute('title'), label: await close.getAttribute('aria-label') }

        if (SHOTS) {
            await page.keyboard.press('Escape')
            await expect(dialog(page)).toHaveCount(0)
            await row.hover()
            await page.waitForTimeout(400)
            await page.evaluate((lines) => {
                const note = document.createElement('div')
                note.setAttribute('data-t560-note', '')
                note.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:9999;padding:10px 12px;background:#111827;color:#e5e7eb;font:12px Menlo,monospace;border:1px solid #f59e0b;border-radius:6px;white-space:pre'
                note.textContent = 'Test overlay — title / aria-label read from the DOM\n' + lines.join('\n')
                document.body.appendChild(note)
            }, [...names.map((n, i) => `row icon ${i + 1}: ${n.title ?? '(none)'} / ${n.label ?? '(none)'}`), `Settings ×: ${closeName.title ?? '(none)'} / ${closeName.label ?? '(none)'}`])
            await shot(page, '875283ab')
        }

        expect(names).toEqual([
            { title: 'Open in editor', label: 'Open in editor' },
            { title: 'New session…', label: 'New session…' },
            { title: 'Delete Workspace', label: 'Delete Workspace' }
        ])
        expect(closeName).toEqual({ title: 'Close Settings', label: 'Close Settings' })
    })
})
