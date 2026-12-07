import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, termText, waitForBufferText } from './helpers'

/**
 * T381 — the Chat's `/` menu in an Antigravity CLI (agy) session (75c9209c, fb-1206): typing `/` lists agy's
 * built-ins and the skills agy reads (here a temporary HOME's ~/.gemini/config/skills and ~/.agents/skills and
 * the project's .agents/skills), picking one only types `/name ` into the box, and the box's send takes it to agy.
 * Built-ins only opening the message (agy 1.5.25 reads a later `/help` as words); after words or on a later line —
 * where the report's `/pitch-deck` stood — the skills only (agy runs a skill there, 2026-12-07; T393·T394).
 *
 * The agy is scripts/mock-cli/agy-mock.cjs on a PATH with no real one (T178's sandbox). T381_SHOTS=<folder>
 * (and T381_LABEL) keeps a capture of the menu, taken before the menu is checked, so an older build leaves its
 * «before» too.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agy-mock.cjs')
const RESUMED_ID = '00000000-0000-4000-8000-0000000038a1'
const SHOTS = process.env.T381_SHOTS
const LABEL = process.env.T381_LABEL ?? 'after'

let result: LaunchResult | null = null
let root: string | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = null
})

const chat = (page: Page) => page.locator(`[data-testid="chat-view"][data-session-id]:visible`)

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `t381-${LABEL}-${name}.png`) })
}

function skill(folder: string, name: string, description: string, extra = ''): void {
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n${extra}---\nbody\n`)
}

function sandbox() {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't381-'))
    const home = path.join(root, 'home')
    const bin = path.join(root, 'bin')
    const project = path.join(root, 'project')
    const agyHome = path.join(root, 'agy-data')
    for (const dir of [home, bin, project, agyHome]) fs.mkdirSync(dir, { recursive: true })
    fs.mkdirSync(path.join(project, '.git'))
    fs.writeFileSync(path.join(home, '.zshrc'), `export PATH=${JSON.stringify(bin)}:$PATH\n`)
    const launcher = path.join(bin, 'agy')
    fs.writeFileSync(launcher, `#!${process.execPath}\nrequire(${JSON.stringify(MOCK)})\n`)
    fs.chmodSync(launcher, 0o755)
    skill(path.join(home, '.gemini', 'config', 'skills', 'pitch-deck'), 'pitch-deck', 'Make a pitch deck from notes')
    skill(path.join(home, '.agents', 'skills', 'agents-skill'), 'agents-skill', 'A skill in ~/.agents')
    skill(path.join(home, '.agents', 'skills', 'no-slash'), 'no-slash', 'hidden from the menu', 'disable-slash-command: true\n')
    skill(path.join(project, '.agents', 'skills', 'project-skill'), 'project-skill', 'A skill of this project')
    // a Claude skill folder: not agy's
    skill(path.join(home, '.claude', 'skills', 'claude-only'), 'claude-only', 'Claude only')
    const ledger = path.join(agyHome, 'brain', RESUMED_ID, '.system_generated', 'logs', 'transcript_full.jsonl')
    fs.mkdirSync(path.dirname(ledger), { recursive: true })
    const rows = [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-06T03:00:00Z', content: '<USER_REQUEST>\nhello\n</USER_REQUEST>' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-06T03:00:01Z', model: 'gemini-3.8-flash-low', content: 'Hello there.' }
    ]
    fs.writeFileSync(ledger, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
    return { home, bin, project, agyHome }
}

test('T381 agy: the Chat `/` menu lists agy\'s commands and skills, built-ins opening the message only', async () => {
    test.setTimeout(150_000)
    const box = sandbox()
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t381',
            name: 'T381 project',
            path: box.project,
            sessions: [{ id: 't381-agy', name: 'T381 agy', cliSessionId: RESUMED_ID, cliToolName: 'agy', cliCommand: 'agy' }]
        }],
        {
            env: {
                HOME: box.home,
                ZDOTDIR: box.home,
                PATH: `${box.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
                SHELL: '/bin/zsh',
                ANTIGRAVITY_APP_DATA_DIR: box.agyHome,
                AGY_MOCK_WORK_MS: '300',
                CLIMANAGER_AGY_SYNC_MS: '300'
            }
        }
    )
    const { page } = result
    await page.getByText('T381 agy', { exact: true }).first().click()
    await waitForBufferText(page, 't381-agy', 'Antigravity CLI (mock)', 30_000)
    await page.getByTestId('view-toggle-chat').click()
    const view = chat(page)
    await expect(view.locator('[data-testid="chat-answer"]', { hasText: 'Hello there.' })).toBeVisible({ timeout: 15_000 })
    const composer = view.getByTestId('chat-composer')
    const menu = view.getByTestId('chat-complete')
    const rows = menu.getByTestId('chat-complete-row')

    // --- `/` opening the message: agy's built-ins and skills -----------------------------------
    await composer.fill('/')
    await page.waitForTimeout(600)
    await shot(page, 'menu')
    await expect(menu).toBeVisible({ timeout: 10_000 })
    await expect(rows.filter({ hasText: '/help' })).toHaveCount(1)
    await expect(rows.filter({ hasText: '/credits' })).toHaveCount(1)
    await composer.fill('/pit')
    await shot(page, 'menu-pit')
    await expect(rows.filter({ hasText: '/pitch-deck' })).toHaveCount(1)
    await composer.fill('/')
    for (const name of ['agents-skill', 'project-skill']) await expect(rows.filter({ hasText: `/${name}` }), name).toHaveCount(1)
    for (const name of ['no-slash', 'claude-only']) {
        await composer.fill(`/${name}`)
        await expect(rows.filter({ hasText: `/${name}` }), name).toHaveCount(0)
    }

    // --- picking types `/name ` and sends nothing ----------------------------------------------
    await composer.fill('/pitch')
    await expect(rows.first()).toContainText('/pitch-deck')
    await composer.press('Enter')
    await expect(composer).toHaveValue('/pitch-deck ')
    await expect(menu).toHaveCount(0)
    expect(await termText(page, 't381-agy')).not.toContain('ANSWER[')

    // --- the box's send takes it to agy ---------------------------------------------------------
    await composer.pressSequentially('from my notes')
    await composer.press('Enter')
    await waitForBufferText(page, 't381-agy', 'ANSWER[2]: /pitch-deck from my notes', 15_000)

    // --- after words or on a later line: skills only, no built-in (T394 has the pick and the paint) -
    await composer.fill('hello /pit')
    await expect(rows.filter({ hasText: '/pitch-deck' })).toHaveCount(1, { timeout: 10_000 })
    await composer.fill('hello\n/pit')
    await page.waitForTimeout(400)
    await shot(page, 'second-line')
    await expect(rows.filter({ hasText: '/pitch-deck' })).toHaveCount(1)
    await composer.fill('hello /cred')
    await page.waitForTimeout(400)
    await expect(menu).toHaveCount(0)
})
