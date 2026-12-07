import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T298 — fb-1204 577a424b: «(메모) 여기서도 / 로 스킬 입력 가능했으면 좋겠음».
 *
 * In an agent session's memo, `/` opens the same command list the Chat box offers (the agent's skills and commands,
 * from `chat-commands`), ranked the same way:
 *  - at the start of a line every command, mid-line only skills (a built-in like /clear does not run there);
 *  - Enter or Tab writes `/name ` in place of what was typed — nothing is sent — and the memo saves it;
 *  - a click on a row does the same and keeps the text box (no swap to the reading view);
 *  - Escape closes the menu only; the next Escape closes the memo;
 *  - a shell session has no agent, so no list and no menu.
 *
 * T298_SHOTS=<dir> (+ T298_LABEL) saves captures before the checks.
 * Fails on the code before this change: no menu opens in the memo.
 */

const CLAUDE = '29800000-0000-4000-8000-00000000a298'
const SHELL = '29800000-0000-4000-8000-00000000b298'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T298_LABEL ?? 'run'
const SKILLS = ['climanager-session', 'progress-report', 'eli5']

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T298_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

function storedMemo(userDataDir: string, sessionId: string): string {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
    for (const workspace of config.workspaces) {
        const found = workspace.sessions.find((session: { id: string }) => session.id === sessionId)
        if (found) return found.memo ?? ''
    }
    return ''
}

async function launch(): Promise<Page> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t298-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    for (const skill of SKILLS) {
        fs.mkdirSync(path.join(claudeDir, 'skills', skill), { recursive: true })
        fs.writeFileSync(path.join(claudeDir, 'skills', skill, 'SKILL.md'), `---\nname: ${skill}\ndescription: The ${skill} skill\n---\n`)
    }
    const transcript = path.join(claudeDir, 'projects', 'x', `${CLAUDE}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t298',
            name: 'T298 project',
            path: project,
            sessions: [
                { id: CLAUDE, name: 'T298 Claude', cliSessionId: CLAUDE, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` },
                { id: SHELL, name: 'T298 Shell' }
            ]
        }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    await resizeMainWindow(result.app, 1280, 800)
    await waitForBufferText(result.page, CLAUDE, 'Claude Code (mock)', 30_000)
    return result.page
}

const menuNames = (page: Page): Promise<string[]> =>
    page.getByTestId('session-memo-commands').getByTestId('session-memo-command').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-name') ?? ''))

test('T298 577a424b: `/` in the memo offers the session\'s commands', async () => {
    test.setTimeout(180_000)
    const page = await launch()
    const userDataDir = result!.userDataDir
    await page.locator(`[data-session-item="${CLAUDE}"]`).first().click()
    const toggle = page.locator(`[data-session-memo-toggle="${CLAUDE}"]`)
    await toggle.click()
    // the text box found the way the old code draws it too (its placeholder), so the old build fails at the menu
    const pad = page.locator(`[data-session-memo-panel="${CLAUDE}"]`)
    const box = page.locator(`[data-session-id="${CLAUDE}"] textarea[placeholder="Quick notes..."]`)
    await expect(box).toBeFocused()
    const menu = page.getByTestId('session-memo-commands')

    // the start of a line: every command, built-ins too
    await box.pressSequentially('/')
    // taken before the check, so the old code leaves its «before»
    await shot(page, 't298-0-menu')
    await expect(menu).toBeVisible({ timeout: 10_000 })
    const all = await menuNames(page)
    for (const skill of SKILLS) expect(all, `${skill} offered`).toContain(skill)
    // the menu is drawn whole, below the memo box (not clipped by it)
    const padBox = (await pad.locator(':scope > div').first().boundingBox())!
    const menuBox = (await menu.boundingBox())!
    expect(menuBox.y >= padBox.y + padBox.height - 1, `menu ${JSON.stringify(menuBox)} under ${JSON.stringify(padBox)}`).toBe(true)
    await box.pressSequentially('prog')
    await expect.poll(() => menuNames(page).then((names) => names[0])).toBe('progress-report')
    await box.press('Enter')
    await expect(box).toHaveValue('/progress-report ')
    await expect(menu).toHaveCount(0)
    await expect.poll(() => storedMemo(userDataDir, CLAUDE), { timeout: 5000 }).toBe('/progress-report ')

    // mid-line: only skills; Tab takes the first
    await box.pressSequentially('then /')
    await expect(menu).toBeVisible()
    const inline = await menuNames(page)
    expect(inline.slice().sort()).toEqual(SKILLS.slice().sort())
    await box.pressSequentially('cli')
    await expect.poll(() => menuNames(page).then((names) => names[0])).toBe('climanager-session')
    await box.press('Tab')
    await expect(box).toHaveValue('/progress-report then /climanager-session ')
    await expect(box).toBeFocused()

    // Escape: the menu only, then the memo
    await box.pressSequentially('\n/el')
    await expect(menu).toBeVisible()
    await box.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(box).toBeVisible()
    await expect(box).toHaveValue('/progress-report then /climanager-session \n/el')
    // typing again brings it back; a click on a row picks it and keeps the text box
    await box.pressSequentially('i')
    await expect(menu).toBeVisible()
    await menu.locator('[data-name="eli5"]').click()
    await expect(box).toHaveValue('/progress-report then /climanager-session \n/eli5 ')
    await expect(box).toBeFocused()
    await expect.poll(() => storedMemo(userDataDir, CLAUDE), { timeout: 5000 }).toBe('/progress-report then /climanager-session \n/eli5 ')
    await shot(page, 't298-1-picked')
    await box.press('Escape')
    await expect(box).toHaveCount(0)

    // a shell session: no agent, no list
    await page.locator(`[data-session-item="${SHELL}"]`).first().click()
    await page.locator(`[data-session-memo-toggle="${SHELL}"]`).click()
    const shellBox = page.locator(`[data-session-id="${SHELL}"] textarea[placeholder="Quick notes..."]`)
    await expect(shellBox).toBeFocused()
    await shellBox.pressSequentially('/')
    await page.waitForTimeout(1500)
    await expect(menu).toHaveCount(0)
    await expect(shellBox).toHaveValue('/')
})
