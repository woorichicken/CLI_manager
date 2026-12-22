import fs from 'fs'
import path from 'path'
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { APP_ROOT, REPO_ROOT, type LaunchResult } from '../helpers'

export const CHAT_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
export const conversation = (n: number): string => `00000000-0000-4000-8000-0000000${String(85000 + n)}`

/** A Claude transcript of alternating prompts and answers, one minute apart, the last one an hour ago. */
export function writeClaude(claudeDir: string, cwd: string, id: string, said: string[], startedMsAgo = said.length * 60_000 + 3_600_000): string {
    const file = path.join(claudeDir, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const start = Date.now() - startedMsAgo
    const rows = said.map((text, k) => {
        const role = k % 2 ? 'assistant' : 'user'
        return JSON.stringify({
            type: role, uuid: `${id.slice(-4)}-${k}`, parentUuid: k ? `${id.slice(-4)}-${k - 1}` : null,
            timestamp: new Date(start + k * 60_000).toISOString(), sessionId: id, cwd,
            message: { role, content: role === 'user' ? text : [{ type: 'text', text }], ...(role === 'assistant' ? { stop_reason: 'end_turn' } : {}) }
        })
    })
    fs.writeFileSync(file, rows.join('\n') + '\n')
    return file
}

/** `claude` / `codex` as the app sees it: a stub that runs chat-mock on the transcript. */
export function mockAgent(dir: string, transcript: string, agent: 'claude' | 'codex' = 'claude', extra = ''): string {
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, agent)
    fs.writeFileSync(file, `#!/bin/sh\nexec node ${CHAT_MOCK} --agent ${agent} --transcript ${transcript} --show-args ${extra} "$@"\n`, { mode: 0o755 })
    return `'${file}'`
}

export const starsFile = (result: LaunchResult): string => path.join(result.userDataDir, 'starred-messages.json')
export const storedStars = (result: LaunchResult): Array<Record<string, any>> =>
    fs.existsSync(starsFile(result)) ? JSON.parse(fs.readFileSync(starsFile(result), 'utf8')).stars : []

export const chat = (page: Page) => page.locator('[data-testid="chat-view"]:visible')
export const turnWith = (page: Page, words: string) => chat(page).getByTestId('chat-turn').filter({ hasText: words })
export const starOf = (page: Page, words: string) => turnWith(page, words).getByTestId('chat-star')
export const rows = (page: Page) => page.getByTestId('sidebar-starred-row')

export async function showChat(page: Page, sessionId: string): Promise<void> {
    await page.locator(`[data-session-item="${sessionId}"]`).first().click()
    await page.getByTestId('view-toggle-chat').locator('visible=true').first().click()
    await page.locator(`[data-testid="chat-view"][data-session-id="${sessionId}"]:visible`).getByTestId('chat-turn').first().waitFor({ timeout: 20_000 })
}

/** Whether the turn is inside the chat's scroller, not only in the page. */
export const isInView = (page: Page, words: string): Promise<boolean> => turnWith(page, words).first().evaluate((turn) => {
    const box = turn.getBoundingClientRect()
    const scroller = turn.closest('.chat-scroll')!.getBoundingClientRect()
    return box.bottom > scroller.top && box.top < scroller.bottom
})

export async function resize(app: ElectronApplication, width: number, height: number): Promise<void> {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height })
}

/** Quits the app and starts it again on the same data. */
export async function relaunch(result: LaunchResult, env: Record<string, string>, terminals: number): Promise<LaunchResult> {
    await result.app.close()
    const app = await electron.launch({
        args: [path.join(APP_ROOT, 'out/main/index.js')],
        env: { ...process.env, CLIMANGER_TEST_USERDATA: result.userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
    })
    const page = await app.firstWindow()
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    await page.waitForFunction((expected) => ((window as any).__termDebug?.ids().length ?? 0) >= expected, terminals, { timeout: 30_000 })
    return { app, page, userDataDir: result.userDataDir, pageErrors, consoleErrors: [] }
}
