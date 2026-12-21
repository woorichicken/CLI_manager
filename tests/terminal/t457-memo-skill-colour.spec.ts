import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'
import { memoReadPieces } from '../../src/renderer/src/components/SessionMemo'
import type { ChatCommand } from '../../src/shared/conversation'

/**
 * T457 — fb-1212 a9d272f2 «(메모에서) 스킬이면 파란색 등 다른 색상».
 * The memo's reading view paints the session's `/skill` words as the Chat box does (commandPieces):
 *  - unit: a skill anywhere after a space, a built-in only at a line's start, an unknown `/word`, a path and a link stay
 *    as they are, and the pieces put back together are the memo text;
 *  - app: a Claude session with three skills — the reading view paints `/video-maker` and `/eli5` (rgb 147 197 253),
 *    not `/nope` nor `src/a`, keeps the link a link, and a shell session paints nothing.
 *
 * FB1212_SHOTS=<dir> (+ FB1212_LABEL) saves the reading view before the checks. Fails on the code before this change:
 * no word is painted.
 */

const SHOTS = process.env.FB1212_SHOTS ?? ''
const LABEL = process.env.FB1212_LABEL ?? 'after'
const CLAUDE = '45700000-0000-4000-8000-00000000a457'
const SHELL = '45700000-0000-4000-8000-00000000b457'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SKILLS = ['video-maker', 'demo-video', 'eli5']
const MEMO = '/clear the plan then /eli5\n-REA video VS cinetic /video-maker /demo-video 등\nsee https://example.com/a and src/a /nope /clear'

const command = (name: string, source: ChatCommand['source']): ChatCommand => ({ name, description: '', source } as ChatCommand)
const COMMANDS = [command('clear', 'builtin'), ...SKILLS.map((name) => command(name, 'skill'))]

test('T457 unit: the reading view paints skills as the Chat box, line by line', () => {
    const pieces = memoReadPieces(MEMO, COMMANDS, false)
    expect(pieces.map((piece) => ('text' in piece ? piece.text : piece.url)).join('')).toBe(MEMO)
    const painted = pieces.filter((piece) => piece.type === 'command').map((piece) => (piece as { text: string }).text)
    // `/clear` at the opening of the first line, not at the end of the third
    expect(painted).toEqual(['/clear', '/eli5', '/video-maker', '/demo-video'])
    expect(pieces.filter((piece) => piece.type === 'link').map((piece) => (piece as { url: string }).url)).toEqual(['https://example.com/a'])
    // no list (a shell session, or before it came): links only, as before
    expect(memoReadPieces(MEMO, null, false).some((piece) => piece.type === 'command')).toBe(false)
    expect(memoReadPieces(MEMO, [], false).some((piece) => piece.type === 'command')).toBe(false)
    // Codex: `$skill` mid-line, not `/skill`
    const codex = [{ ...command('eli5', 'skill'), trigger: '$' } as ChatCommand]
    expect(memoReadPieces('try $eli5 and /eli5', codex, true).filter((piece) => piece.type === 'command').map((piece) => (piece as { text: string }).text)).toEqual(['$eli5'])
})

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `a9d272f2-${name}-${LABEL}.png`) })
}

test('T457 a9d272f2: the memo\'s reading view paints the session\'s skills blue', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t457-'))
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
            id: 'w-t457',
            name: 'T457 project',
            path: project,
            sessions: [
                { id: CLAUDE, name: 'T457 Claude', cliSessionId: CLAUDE, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300`, memo: MEMO },
                { id: SHELL, name: 'T457 Shell', memo: MEMO }
            ]
        }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { page } = result
    await resizeMainWindow(result.app, 1280, 800)
    await waitForBufferText(page, CLAUDE, 'Claude Code (mock)', 30_000)

    const readView = async (sessionId: string): Promise<ReturnType<Page['locator']>> => {
        await page.locator(`[data-session-item="${sessionId}"]`).first().click()
        await page.locator(`[data-session-memo-toggle="${sessionId}"]`).click()
        const box = page.locator(`[data-session-id="${sessionId}"] textarea[placeholder="Quick notes..."]`)
        await expect(box).toBeFocused()
        await page.getByText('Memo', { exact: true }).first().click()
        const read = page.locator(`[data-session-memo-panel="${sessionId}"]`).getByTestId('session-memo-read')
        await expect(read).toBeVisible()
        return read
    }

    const read = await readView(CLAUDE)
    await page.waitForTimeout(1500)
    await shot(page, 'claude')
    const painted = read.locator('[data-memo-command]')
    await expect.poll(() => painted.allTextContents(), { timeout: 10_000 }).toEqual(['/clear', '/eli5', '/video-maker', '/demo-video'])
    for (const colour of await painted.evaluateAll((els) => els.map((el) => getComputedStyle(el).color))) expect(colour).toBe('rgb(147, 197, 253)')
    await expect(read.locator('a[data-memo-link]')).toHaveCount(1)
    await expect(read).toContainText('/nope')
    await expect(read).toHaveText(MEMO.replace('https://example.com/a', 'example.com/a'))
    // a click on a painted word goes on editing, as anywhere off a link
    await painted.first().click()
    await expect(page.locator(`[data-session-id="${CLAUDE}"] textarea[placeholder="Quick notes..."]`)).toBeVisible()
    await page.keyboard.press('Escape')

    // a shell session has no list: nothing painted
    const shellRead = await readView(SHELL)
    await page.waitForTimeout(1500)
    await shot(page, 'shell')
    await expect(shellRead.locator('[data-memo-command]')).toHaveCount(0)
    expect(result.pageErrors).toEqual([])
})
