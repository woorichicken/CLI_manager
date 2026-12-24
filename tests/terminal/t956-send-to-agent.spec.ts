import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, LaunchResult, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, termText, writeToTerminal } from './helpers'
import { unwrapPastes } from '../../src/main/transcript/claudeTranscript'

/**
 * T956 — «우클릭했을때 에이전트에게 전달 … 세션 선택 & 세션 정보랑 + 단축어 골라서 보낼수 있도록» (6b9dff6e), in the app.
 *
 * A session's right-click › Send to agent…: the `@` menu's sessions with a search (one no agent runs in cannot be
 * picked), a quick reply put in the message, the session's link · folder · state shown as they go. It is sent by the
 * Chat view's send: the agent gets it once, as the person's own message (no AI mark, no «From …», no relation); a
 * question on its screen refuses it with the words kept; a working agent gets it when its turn ends.
 * `T956_SHOTS=<dir>` leaves `<T956_LABEL>-<scene>.png`; `T956_BEFORE=1` takes the menu on an older build and stops.
 */

const SHOTS = process.env.T956_SHOTS
const LABEL = process.env.T956_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T956_BEFORE === '1'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')

const ABOUT = 't956aaaa-build', LEAD = 't956bbbb-lead', BUSY = 't956cccc-docs', SHELL = 't956dddd-shell'

let ctx: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
    home = ''
})

async function shot(page: Page, scene: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${scene}.png`) })
}

const transcriptOf = (n: number): string => path.join(home, 'claude', 'projects', 'x', `00000000-0000-4000-8000-0000000956${n}0.jsonl`)
const agent = (id: string, name: string, n: number) => ({
    id, name,
    cliSessionId: `00000000-0000-4000-8000-0000000956${n}0`,
    cliToolName: 'claude',
    cliCommand: `node ${MOCK} --transcript ${transcriptOf(n)} --work-ms ${n === 3 ? 6000 : 300}`
})
const promptsIn = (n: number): string[] => fs.readFileSync(transcriptOf(n), 'utf8').split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as { type: string; message?: { content?: unknown } })
    .filter((record) => record.type === 'user' && typeof record.message?.content === 'string')
    .map((record) => unwrapPastes(record.message!.content as string))

async function openFor(page: Page, id: string) {
    await page.locator(`[data-session-item="${id}"]`).first().click({ button: 'right' })
    await page.getByTestId('session-menu-send-to-agent').click()
    const dialog = page.locator(`[data-send-to-agent="${id}"]`)
    await expect(dialog).toBeVisible()
    return dialog
}

test('T956 a session is handed to another session\'s agent from its menu', async () => {
    test.setTimeout(150_000)
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t956-'))
    const project = path.join(home, 'shop')
    fs.mkdirSync(project)
    fs.mkdirSync(path.dirname(transcriptOf(2)), { recursive: true })
    for (const n of [2, 3]) fs.writeFileSync(transcriptOf(n), '')
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t956', name: '쇼핑몰', path: project, sessions: [
            { id: ABOUT, name: '결제 화면 빌드' },
            agent(LEAD, '이벤트 팀장', 2),
            agent(BUSY, '문서 정리', 3),
            { id: SHELL, name: '로그 보기' }
        ] }],
        {
            settings: { showHomeWorkspace: false, chat: { quickReplies: ['이어서 진행해줘', '리뷰해줘', '/progress-report'], quickReplyColors: { '리뷰해줘': 'green' } } },
            env: { CLIMANAGER_HOME: path.join(home, 'clim'), CLAUDE_CONFIG_DIR: path.join(home, 'claude') }
        }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1200, 800)
    for (const id of [LEAD, BUSY]) await expect.poll(() => termText(page, id), { timeout: 40_000 }).toContain('Claude')
    await page.locator(`[data-session-item="${ABOUT}"]`).first().click()
    await page.locator(`[data-session-item="${ABOUT}"]`).first().click({ button: 'right' })
    await expect(page.getByTestId('session-menu-copy-for-agent')).toBeVisible()
    await shot(page, 'menu')
    if (BEFORE_ONLY) return
    await page.keyboard.press('Escape')

    const dialog = await openFor(page, ABOUT)
    await expect(page.locator('[data-send-search]')).toBeFocused()
    await expect(dialog.locator('[data-send-row]')).toHaveCount(3)
    await expect(dialog.locator(`[data-send-row="${ABOUT}"]`)).toHaveCount(0)
    await expect(dialog.locator('[data-send-row]').last()).toHaveAttribute('data-send-row', SHELL)
    await expect(dialog.locator(`[data-send-row="${SHELL}"]`)).toBeDisabled()
    await expect(dialog.locator('[data-send-button]')).toBeDisabled()
    await expect(dialog.locator(`[data-send-row="${LEAD}"]`)).toContainText('idle', { timeout: 20_000 })
    await expect(dialog.locator('[data-send-info]')).toContainText('Now: idle', { timeout: 20_000 })
    await shot(page, 'pick')
    await page.keyboard.type('팀장')
    await expect(dialog.locator('[data-send-row]')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(dialog.locator(`[data-send-target="${LEAD}"]`)).toBeVisible()
    await expect(page.locator('[data-send-words]')).toBeFocused()
    await dialog.getByRole('button', { name: '리뷰해줘' }).click()
    await expect(page.locator('[data-send-words]')).toHaveValue('리뷰해줘')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('버튼 색만 봐줘')
    await expect(dialog.locator('[data-send-info]')).toContainText(`Folder: ${project}`)
    expect(promptsIn(2), 'nothing goes before Send').toEqual([])
    await shot(page, 'filled')
    await page.keyboard.press('Enter')
    await expect(dialog.locator('[data-send-status="sent"]')).toContainText('Sent to 이벤트 팀장')
    await shot(page, 'sent')
    const info = `Session: 결제 화면 빌드 (climanager://session/${ABOUT.slice(0, 8)})\nFolder: ${project}\nNow: idle`
    await expect.poll(() => promptsIn(2)).toEqual([`리뷰해줘\n버튼 색만 봐줘\n\n${info}`])
    const stored = JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf8')) as { sessionRelations?: unknown[]; workspaces: Array<{ sessions: Array<{ id: string; aiControl?: unknown }> }> }
    expect(stored.sessionRelations ?? []).toEqual([])
    expect(stored.workspaces.flatMap((w) => w.sessions).filter((s) => s.aiControl)).toEqual([])
    await expect(page.locator(`[data-session-id="${ABOUT}"] .xterm`).first(), 'the screen stays').toBeVisible()
    await dialog.locator('[data-send-open]').click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator(`[data-session-id="${LEAD}"] .xterm, [data-chat-session="${LEAD}"]`).first()).toBeVisible()

    // a question on its screen: refused, the words kept
    await writeToTerminal(page, LEAD, 'ASK\r')
    await expect.poll(() => termText(page, LEAD)).toContain('Do you want to proceed?')
    const refused = await openFor(page, ABOUT)
    await refused.locator(`[data-send-row="${LEAD}"]`).click()
    await page.keyboard.type('확인해줘')
    await page.keyboard.press('Enter')
    await expect(refused.locator('[data-send-status="rejected"]')).toContainText(/question/i)
    await expect(page.locator('[data-send-words]')).toHaveValue('확인해줘')
    await shot(page, 'refused')

    // a working agent: queued, and it goes in when the turn ends
    await refused.locator('[data-send-change]').click()
    await writeToTerminal(page, BUSY, 'long work\r')
    await expect.poll(() => promptsIn(3)).toEqual(['long work'])
    await refused.locator(`[data-send-row="${BUSY}"]`).click()
    await refused.locator('[data-send-button]').click()
    await expect(refused.locator('[data-send-status="queued"]')).toBeVisible()
    await shot(page, 'queued')
    await expect.poll(() => promptsIn(3).length, { timeout: 30_000 }).toBe(2)
    expect(promptsIn(3)[1]).toBe(`확인해줘\n\n${info}`)
    await page.keyboard.press('Escape')
    await expect(refused).toHaveCount(0)

    // the tab's menu has it too, and closing sends nothing
    await page.locator(`[data-session-tab="${LEAD}"]`).click({ button: 'right' })
    await page.locator('[data-tab-menu-item="send-to-agent"]').click()
    await expect(page.locator(`[data-send-to-agent="${LEAD}"]`)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-send-to-agent]')).toHaveCount(0)
    expect(ctx.pageErrors).toEqual([])
})
