import fs from 'fs'
import os from 'os'
import path from 'path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, termText, waitForBufferText, type LaunchResult } from './helpers'

/** T2079 — Codex's usage-limit menu answered from the Chat in the app (chat-mock LIMIT, no real Codex). `T2079_SHOTS=<folder>`, `T2079_LABEL`. */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const ROLLOUT = path.join(__dirname, 'fixtures/transcripts/codex/rollout-2026-11-03T10-00-00-00000000-0000-4000-8000-0000000000c1.jsonl')
const CODEX_ID = '00000000-0000-4000-8000-000000002079'
const ID = 't2079-codex'

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

const chat = (page: Page): Locator => page.locator('[data-testid="chat-view"][data-session-id]:visible')

test('T2079 the limit menu comes up as a card, and only the option pressed is picked', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2079-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const codexDir = path.join(home, 'codex')
    const rollout = path.join(codexDir, 'sessions', '2026', '11', '03', `rollout-2026-11-03T10-00-00-${CODEX_ID}.jsonl`)
    fs.mkdirSync(path.dirname(rollout), { recursive: true })
    fs.copyFileSync(ROLLOUT, rollout)
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t2079', name: 'T2079 project', path: project, sessions: [{ id: ID, name: 'T2079 Codex', cliSessionId: CODEX_ID, cliToolName: 'codex', cliCommand: `node ${MOCK} --agent codex --transcript ${rollout} --work-ms 300` }] }],
        { env: { CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: codexDir, CLIMANAGER_HOME: path.join(home, 'climanager') } }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1200, 800)
    await page.getByText('T2079 Codex').first().click()
    await page.getByTestId('view-toggle-chat').click()
    await waitForBufferText(page, ID, 'OpenAI Codex (mock)', 30_000)

    const card = chat(page).getByTestId('chat-prompt-card')
    const picks = async (): Promise<string[]> => (await termText(page, ID)).match(/CHOSE: .*/g)?.map((line) => line.trim()) ?? []
    const expected: string[] = []
    for (const [label, printed] of [
        ['2Keep current model', 'CHOSE: Keep current model'],
        ['3Keep current model (never show again)Hide future rate limit reminders about switching models', 'CHOSE: Keep current model (never show again)'],
        ['1Switch to gpt-6-lunaFast and affordable model for easier tasks.', 'CHOSE: Switch to gpt-6-luna'],
        ['•Cancel', 'CHOSE: esc']
    ]) {
        const composer = chat(page).getByTestId('chat-composer')
        await composer.fill('LIMIT')
        await composer.press('Enter')
        await expect(card).toBeVisible({ timeout: 10_000 })
        await expect(card.getByTestId('chat-prompt-question')).toHaveText('Switch to gpt-6-luna for lower credit usage?')
        if (process.env.T2079_SHOTS && expected.length === 0) await page.screenshot({ path: path.join(process.env.T2079_SHOTS, `${process.env.T2079_LABEL ?? 'after'}-app-1200x800.png`) })
        // up for a while: nothing answers it by itself
        await page.waitForTimeout(1_500)
        expect(await picks()).toEqual(expected)
        await card.getByTestId('chat-prompt-option').getByText(label.replace(/^[1-3•]/, '').replace(/(Hide|Fast).*/, ''), { exact: true }).click()
        expected.push(printed)
        await expect.poll(picks, { timeout: 10_000 }).toEqual(expected)
        await expect(card).toHaveCount(0, { timeout: 10_000 })
    }
})
