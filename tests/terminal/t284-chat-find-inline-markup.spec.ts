import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T284 — QA 12-03 cbf35f46: Chat's ⌘F counts a match that bold, italic or inline code split into several text nodes.
 *
 * One answer reads «alpha ne**ed**le beta **needle** gamma *need*le delta `ne`edle» — four times «needle» on screen, in
 * pieces. The old find looked at each text node alone and found one. A match never crosses a paragraph: «ne» at the end
 * of one paragraph and «edle» at the start of the next are two lines, not a word.
 */

const SESSION = 't284-session'
const SESSION_ID = '00000000-0000-4000-8000-0000000a0284'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const ANSWER = 'alpha ne**ed**le beta **needle** gamma *need*le delta `ne`edle\n\nends with ne\n\nedle starts here'

let result: LaunchResult | null = null

test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

function writeTranscript(file: string): void {
    const at = (n: number): string => new Date(Date.UTC(2026, 11, 1, 1, 0, n)).toISOString()
    const entries = [
        { type: 'user', uuid: '00000000-0000-4000-8000-000000000001', timestamp: at(0), message: { role: 'user', content: 'Say the word.' } },
        { type: 'assistant', uuid: '00000000-0000-4000-8000-000000000002', timestamp: at(1), message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: ANSWER }] } }
    ]
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
}

async function launch(): Promise<Page> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t284-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const file = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${SESSION_ID}.jsonl`)
    writeTranscript(file)
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t284', name: 'T284 project', path: project, sessions: [
            { id: SESSION, name: 'T284 Lead', cliSessionId: SESSION_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${file} --work-ms 300` }
        ] }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    await resizeMainWindow(result.app, 1280, 800)
    await waitForBufferText(result.page, SESSION, 'Claude Code (mock)', 20_000)
    return result.page
}

test('T284 cbf35f46: ⌘F finds «needle» across bold, italic and inline code — not across paragraphs', async () => {
    test.setTimeout(120_000)
    const page = await launch()
    await page.getByText('T284 Lead', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible')
    const answer = chat.locator('[data-testid="chat-turn"][data-role="assistant"]').last()
    await expect(answer).toContainText('starts here', { timeout: 15_000 })
    // the answer really is split into pieces — the premise of the test
    expect(await answer.locator('strong').count()).toBeGreaterThanOrEqual(2)
    expect(await answer.locator('code').count()).toBeGreaterThanOrEqual(1)

    await chat.locator('textarea').first().click()
    await page.keyboard.press('Meta+f')
    await expect(chat.getByTestId('chat-find')).toBeVisible()
    await chat.getByTestId('chat-find-input').fill('needle')
    await expect(chat.getByTestId('chat-find-count')).toHaveText('1 / 4')
    expect(await page.evaluate(() => (CSS as unknown as { highlights: Map<string, { size: number }> }).highlights.get('chat-find')?.size)).toBe(4)

    // «ne» ending one paragraph and «edle» starting the next are not a word: still four, not five
    expect(await chat.getByTestId('chat-find-count').textContent()).toBe('1 / 4')
    // case is ignored, and one that starts inside bold and ends in plain text counts
    await chat.getByTestId('chat-find-input').fill('EDLE BETA')
    await expect(chat.getByTestId('chat-find-count')).toHaveText('1 / 1')

    // a box that is not a <p> but draws as a block (a <span class="block">, a flex item — PromptCard's option label) is a line edge too
    await page.evaluate(() => {
        const turn = document.createElement('div')
        turn.className = 'chat-turn'
        turn.innerHTML = '<p>edited <span style="display:inline-block">src/a.ts</span> to fix, a <button style="display:inline-flex">chip</button>s ok</p><span style="display:block">ne</span><span style="display:flex">edle</span><span style="display:block">zz</span><span style="display:block">qq</span>'
        document.querySelector('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]) [data-testid="chat-scroll"]')!.appendChild(turn)
    })
    // an inline-block (file link) or inline-flex (chip) inside a sentence does not cut the line
    await chat.getByTestId('chat-find-input').fill('a.ts to fix')
    await expect(chat.getByTestId('chat-find-count')).toHaveText('1 / 1')
    await chat.getByTestId('chat-find-input').fill('a chipS')
    await expect(chat.getByTestId('chat-find-count')).toHaveText('1 / 1')
    await chat.getByTestId('chat-find-input').fill('zzqq')
    await expect(chat.getByTestId('chat-find-count')).toHaveText('No match')
    await chat.getByTestId('chat-find-input').fill('needle')
    await expect(chat.getByTestId('chat-find-count')).toHaveText('1 / 4')
})
