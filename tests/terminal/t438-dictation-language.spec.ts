import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T438 (app) — Settings › Chat › Dictation language:
 *   - lists on-device locales from the helper (`locales` command) with "Mac language" as default
 *   - choosing a locale and saving persists `chat.dictationLocale` and passes `--locale <id>`
 *     to both `status` (on-device check) and `listen` (`dictation-start`)
 *   - choosing an unsupported locale hides the mic button; returning to Mac language restores it
 *
 * T438_SHOTS=<dir> (+ T438_LABEL) saves the end of Settings › Chat at 1280 and 900 wide; T438_BEFORE=1 only takes them
 * (CLIMANAGER_TEST_APP_ROOT = an older build).
 */

const SESSION = 't438-session'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FAKE = path.join(__dirname, 'fixtures/fake-dictation.cjs')

let result: LaunchResult | null = null
const tempDirs: string[] = []

test.afterEach(async () => {
    if (result) {
        const done = result
        result = null
        const closed = await Promise.race([
            closeApp(done).then(() => true),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000))
        ])
        if (!closed) {
            done.app.process().kill('SIGKILL')
            fs.rmSync(done.userDataDir, { recursive: true, force: true })
        }
    }
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shotSettings(launched: LaunchResult): Promise<void> {
    const folder = process.env.T438_SHOTS
    if (!folder) return
    fs.mkdirSync(folder, { recursive: true })
    for (const width of [900, 1280]) {
        await resizeMainWindow(launched.app, width, 800)
        await launched.page.getByTestId('chat-dictation-log-settings').scrollIntoViewIfNeeded()
        await launched.page.getByTestId('chat-view-settings').evaluate((el) => el.scrollIntoView({ block: 'end' }))
        await launched.page.waitForTimeout(400)
        await launched.page.screenshot({ path: path.join(folder, `settings-chat-${width}-${process.env.T438_LABEL ?? 'after'}.png`) })
    }
}

const chat = (page: Page) => page.locator('[data-testid="chat-view"][data-session-id]:visible')

test('T438 app: Settings › Chat › Dictation language passes --locale to status and listen and reacts to unsupported locale', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t438-app-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project, { recursive: true })
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', 'x', '00000000-0000-4000-8000-0000000438a0.jsonl')
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    const callLog = path.join(home, 'dictation-calls.log')
    const calls = (): string[] => (fs.existsSync(callLog) ? fs.readFileSync(callLog, 'utf8').trim().split('\n') : [])

    result = await launchAppWithWorkspaces(
        [
            {
                id: 'w-t438',
                name: 'T438 project',
                path: project,
                sessions: [
                    {
                        id: SESSION,
                        name: 'T438 Chat',
                        cliSessionId: '00000000-0000-4000-8000-0000000438a0',
                        cliToolName: 'claude',
                        cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300`
                    }
                ]
            }
        ],
        {
            env: {
                CLAUDE_CONFIG_DIR: claudeDir,
                CLIMANAGER_HOME: path.join(home, 'clim'),
                CLIMANAGER_DICTATION_HELPER: FAKE,
                FAKE_DICTATION_MODE: 'ok',
                FAKE_DICTATION_LOG: callLog,
                FAKE_DICTATION_UNSUPPORTED_LOCALES: 'ja_JP'
            }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, SESSION, 'Claude Code (mock)', 20_000)

    // Open Chat view — default (Mac language) runs `status` without --locale and shows mic
    await page.getByText('T438 Chat', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const composer = chat(page).getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 15_000 })
    const mic = chat(page).getByTestId('chat-dictation')
    await expect(mic).toBeVisible({ timeout: 10_000 })
    await expect.poll(calls).toContain('status')

    // Open Settings › Chat and select en_US
    await page.locator('button[title^="Settings"]').first().click()
    const modal = page.locator('.w-\\[800px\\]')
    await expect(modal).toBeVisible()
    await modal.getByTestId('settings-category-chat').click()
    if (process.env.T438_BEFORE === '1') return shotSettings(result)
    const select = modal.getByTestId('chat-setting-dictation-language')
    await expect(select).toBeVisible()
    await expect(select).toHaveValue('')
    // the default names the Mac's language, and the closed box shows all of it
    await expect(select.locator('option[value=""]')).toHaveText('Mac language — Korean (South Korea)', { timeout: 10_000 })
    expect(await select.evaluate((el) => {
        const style = getComputedStyle(el)
        const pen = document.createElement('canvas').getContext('2d')!
        pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
        const arrow = 20
        return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - arrow - pen.measureText('Mac language — Korean (South Korea)').width
    })).toBeGreaterThanOrEqual(0)
    await expect(select.locator('option[value="en_US"]')).toHaveText('English (United States)', { timeout: 10_000 })
    await shotSettings(result)
    await select.selectOption('en_US')
    await modal.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(modal).toHaveCount(0)

    // Status re-checked with `--locale en_US`
    await expect.poll(calls, { timeout: 10_000 }).toContain('status --locale en_US')
    await expect(mic).toBeVisible()

    // Click mic → `listen --locale en_US`
    await mic.click()
    await expect(mic).toHaveAttribute('data-state', 'listening', { timeout: 10_000 })
    await composer.press('Enter')
    await expect(mic).toHaveAttribute('data-state', 'idle', { timeout: 10_000 })
    expect(calls()).toContain('listen --locale en_US')

    // Switch to unsupported locale (ja_JP) → `status --locale ja_JP` hides mic button
    await page.locator('button[title^="Settings"]').first().click()
    await expect(modal).toBeVisible()
    await modal.getByTestId('settings-category-chat').click()
    await expect(modal.getByTestId('chat-setting-dictation-language')).toHaveValue('en_US')
    await modal.getByTestId('chat-setting-dictation-language').selectOption('ja_JP')
    await modal.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(modal).toHaveCount(0)

    await expect.poll(calls, { timeout: 10_000 }).toContain('status --locale ja_JP')
    await expect(mic).toHaveCount(0, { timeout: 10_000 })

    // Switch back to Mac language ("") → mic button returns
    await page.locator('button[title^="Settings"]').first().click()
    await expect(modal).toBeVisible()
    await modal.getByTestId('settings-category-chat').click()
    await modal.getByTestId('chat-setting-dictation-language').selectOption('')
    await modal.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(modal).toHaveCount(0)
    await expect(mic).toBeVisible({ timeout: 10_000 })
})
