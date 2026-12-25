import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, type LaunchResult } from './helpers'
import type { TerminalSession, TerminalTemplate, Workspace } from '../../src/shared/types'
import { OPEN_IN_CHAT_CHECKS_MS } from '../../src/renderer/src/hooks/useSessionViewMode'

/**
 * T491 — new agent sessions open on Chat by default (2026-12-16), the terminal is the fallback and a choice.
 *
 *  - nothing saved: a template on Default (no «Open in»), a Codex template and a Control API `command: "claude"` open on Chat; a template
 *    on Terminal, a shell template and a session that already existed stay on the terminal
 *  - a startup question (Claude's folder trust) shows as a card in the Chat
 *  - an agent that never starts (the stand-in quits at once) goes back to its terminal after the two checks
 *  - Settings › Chat «Open new sessions in» → Terminal: the next Default session opens on the terminal; the Control
 *    API's `newSessionView` turns it back to Chat, and refuses a value it does not know
 *
 * The agent is a stand-in `claude` on a temporary PATH (as T171): the Chat mock, the agent mock's folder-trust dialog
 * with `--trust`, an immediate exit with `--die`. T491_SHOTS + T491_LABEL save the Chat and the setting.
 */

const CHAT_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const AGENT_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')
const LABEL = process.env.T491_LABEL ?? 'run'
const DEFAULT_TPL: TerminalTemplate = { id: 'tpl-t491-default', name: 'T491Default', icon: 'terminal', description: '', command: 'claude' }
const TERMINAL_TPL: TerminalTemplate = { id: 'tpl-t491-term', name: 'T491Term', icon: 'code', description: '', command: 'claude', openIn: 'terminal' }
const DEAD_TPL: TerminalTemplate = { id: 'tpl-t491-dead', name: 'T491Dead', icon: 'bug', description: '', command: 'claude --die' }
const CODEX_TPL: TerminalTemplate = { id: 'tpl-t491-codex', name: 'T491Codex', icon: 'code', description: '', command: 'codex' }
const SHELL_TPL: TerminalTemplate = { id: 'tpl-t491-shell', name: 'T491Shell', icon: 'play', description: '', command: 'echo T491-SHELL' }
const OLD = { id: 's-t491-old', name: 'T491OLD' }

function makeSandbox(): { root: string; home: string; claudeDir: string; bin: string; project: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 't491-'))
    const home = path.join(root, 'home')
    const claudeDir = path.join(root, 'claude-config')
    const bin = path.join(root, 'bin')
    const project = path.join(root, 'my-project')
    for (const dir of [home, claudeDir, bin, project]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(home, '.zshrc'), `export PATH=${JSON.stringify(bin)}:$PATH\nunset HISTFILE\n`)
    const fake = path.join(bin, 'claude')
    fs.writeFileSync(fake, [
        `#!${process.execPath}`,
        "const fs = require('fs'), path = require('path')",
        "if (process.argv.includes('--die')) { console.log('T491: claude failed to start'); process.exit(3) }",
        `if (process.argv.includes('--trust')) { process.argv = [process.argv[0], ${JSON.stringify(AGENT_MOCK)}, '--claude-trust', '--box']; require(${JSON.stringify(AGENT_MOCK)}); return }`,
        "const at = process.argv.indexOf('--session-id')",
        "const id = at > 0 ? process.argv[at + 1] : 'no-id'",
        "const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'fake')",
        'fs.mkdirSync(dir, { recursive: true })',
        `process.argv = [process.argv[0], ${JSON.stringify(CHAT_MOCK)}, '--transcript', path.join(dir, id + '.jsonl')]`,
        `require(${JSON.stringify(CHAT_MOCK)})`
    ].join('\n'))
    fs.chmodSync(fake, 0o755)
    // Codex writes no conversation before the first message: the Chat waits on main's «agent pending» (T413 R3)
    const codex = path.join(bin, 'codex')
    fs.writeFileSync(codex, [
        `#!${process.execPath}`,
        `process.argv = [process.argv[0], ${JSON.stringify(CHAT_MOCK)}, '--agent', 'codex', '--transcript', ${JSON.stringify(path.join(root, 'codex-out.jsonl'))}]`,
        `require(${JSON.stringify(CHAT_MOCK)})`
    ].join('\n'))
    fs.chmodSync(codex, 0o755)
    return { root, home, claudeDir, bin, project }
}

const readConfig = (dir: string): { workspaces: Workspace[]; settings: { newSessionView?: string } } => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))
const sessionsOf = (dir: string): TerminalSession[] => readConfig(dir).workspaces.flatMap((w) => w.sessions)
const row = (page: Page, id: string): Locator => page.locator(`[data-session-item="${id}"]`).first()
const storedView = (page: Page, id: string): Promise<string> =>
    page.evaluate((sessionId) => JSON.parse(localStorage.getItem('session-view-modes') ?? '{}')[sessionId] ?? 'terminal', id)

let ctx: LaunchResult | null = null
let root = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = ''
})

test('T491 new agent sessions open on Chat by default — the terminal is the fallback and a choice', async () => {
    test.setTimeout(300_000)
    const box = makeSandbox()
    root = box.root
    const transcript = path.join(box.claudeDir, 'projects', 'x', '00000000-0000-4000-8000-0000000c4910.jsonl')
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    ctx = await launchAppWithWorkspaces(
        [
            {
                id: 'ws-t491',
                name: 'T491WS',
                path: box.project,
                sessions: [{ ...OLD, cliSessionId: '00000000-0000-4000-8000-0000000c4910', cliToolName: 'claude', cliCommand: `node ${CHAT_MOCK} --transcript ${transcript}` }]
            }
        ],
        {
            customTemplates: [DEFAULT_TPL, TERMINAL_TPL, DEAD_TPL, SHELL_TPL, CODEX_TPL],
            // the helpers seed Terminal for the older tests: this one runs with nothing saved, the app's own default
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 }, newSessionView: undefined },
            env: {
                HOME: box.home,
                CLAUDE_CONFIG_DIR: box.claudeDir,
                CODEX_HOME: path.join(box.root, 'codex-home'),
                PATH: `${box.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
                SHELL: '/bin/zsh',
                CLIMANAGER_HOME: box.home
            }
        }
    )
    const { app, page, userDataDir } = ctx
    expect(readConfig(userDataDir).settings.newSessionView).toBeUndefined()
    await resizeMainWindow(app, 1280, 800)
    const known = new Set<string>([OLD.id])
    const nextCreated = async (): Promise<TerminalSession> => {
        let found: TerminalSession | undefined
        await expect.poll(() => (found = sessionsOf(userDataDir).find((s) => !known.has(s.id))) !== undefined, { timeout: 30_000 }).toBe(true)
        known.add(found!.id)
        return found!
    }
    const fromMenu = async (template: TerminalTemplate): Promise<TerminalSession> => {
        await page.getByText('T491WS', { exact: true }).first().click({ button: 'right' })
        await page.getByRole('button', { name: template.name, exact: true }).last().click()
        return nextCreated()
    }
    const chat = page.locator('[data-testid="chat-view"][data-session-id]:visible')
    const shot = async (name: string): Promise<void> => {
        if (!process.env.T491_SHOTS) return
        fs.mkdirSync(process.env.T491_SHOTS, { recursive: true })
        await page.waitForTimeout(300)
        await page.screenshot({ path: path.join(process.env.T491_SHOTS, `${name}-${LABEL}.png`) })
    }

    // the header toggle shows the session on screen: put this one there first (a new session may not be in front yet —
    // the mac mini ran past the trust session's Chat, 2026-12-16)
    const shows = async (id: string, mode: 'chat' | 'terminal'): Promise<void> => {
        await row(page, id).click()
        await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', mode, { timeout: 60_000 })
    }

    // --- the session that existed keeps its terminal ---------------------------------------------
    await row(page, OLD.id).click()
    await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'terminal')

    // --- a template on Default, nothing saved: Chat ----------------------------------------------
    const plain = await fromMenu(DEFAULT_TPL)
    await shows(plain.id, 'chat')
    await expect(chat.getByTestId('chat-composer')).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => sessionsOf(userDataDir).find((s) => s.id === plain.id)?.openInChat).toBeUndefined()
    await shot('default-chat')

    // --- Codex: Chat once main sees it waiting for its first message, and the start-up checks leave it there ---
    const codex = await fromMenu(CODEX_TPL)
    await expect.poll(() => storedView(page, codex.id)).toBe('chat')
    await shows(codex.id, 'chat')
    await expect(chat.getByTestId('chat-composer')).toBeVisible({ timeout: 30_000 })

    // --- a template on Terminal, and a shell template: the terminal -------------------------------
    const term = await fromMenu(TERMINAL_TPL)
    expect(term.openInChat).toBeUndefined()
    await shows(term.id, 'terminal')
    const shell = await fromMenu(SHELL_TPL)
    expect(shell.openInChat).toBeUndefined()
    await page.waitForTimeout(800)
    expect(await storedView(page, shell.id)).toBe('terminal')

    // --- Control API with a bare command, no template: Chat ---------------------------------------
    const discoveryPath = path.join(box.home, 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf-8')) as { url: string; token: string }
    const api = (route: string, method: string, body?: unknown): Promise<Response> =>
        fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't491' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        })
    const opened = await api('/v1/sessions', 'POST', { path: box.project, command: 'claude', name: 'T491API' })
    expect(opened.status).toBe(200)
    const apiId = ((await opened.json()) as { session: { id: string } }).session.id
    known.add(apiId)
    await expect.poll(() => sessionsOf(userDataDir).some((s) => s.id === apiId)).toBe(true)
    await shows(apiId, 'chat')

    // --- a startup question shows as a card in the Chat ---------------------------------------------
    const trusting = await api('/v1/sessions', 'POST', { path: box.project, command: 'claude --trust', name: 'T491Trust' })
    expect(trusting.status).toBe(200)
    const trustId = ((await trusting.json()) as { session: { id: string } }).session.id
    known.add(trustId)
    await expect.poll(() => sessionsOf(userDataDir).some((s) => s.id === trustId)).toBe(true)
    await shows(trustId, 'chat')
    await expect(chat.getByTestId('chat-prompt-card')).toBeVisible({ timeout: 30_000 })
    await shot('startup-question')

    // --- an agent that never starts goes back to its terminal ----------------------------------------
    const dead = await fromMenu(DEAD_TPL)
    // first on Chat (the flag applied — before that the stored view reads «terminal» by default), then the checks
    await expect.poll(() => storedView(page, dead.id), { timeout: 30_000 }).toBe('chat')
    const onChatAt = Date.now()
    await shows(dead.id, 'chat')
    await expect.poll(() => storedView(page, dead.id), { timeout: OPEN_IN_CHAT_CHECKS_MS[1] + 25_000 }).toBe('terminal')
    expect(Date.now() - onChatAt, 'went back after the second check, not at once').toBeGreaterThan(OPEN_IN_CHAT_CHECKS_MS[0])
    await shows(dead.id, 'terminal')
    // a live agent's session was not touched by the same checks
    expect(await storedView(page, plain.id)).toBe('chat')
    expect(await storedView(page, codex.id)).toBe('chat')

    // --- the person's choice: Settings › Chat «Open new sessions in» → Terminal ----------------------
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-chat').click()
    const setting = page.getByTestId('chat-setting-new-session-view')
    await expect(setting.getByTestId('chat-setting-new-session-view-chat')).toHaveAttribute('aria-checked', 'true')
    await setting.getByTestId('chat-setting-new-session-view-terminal').click()
    await shot('setting')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => readConfig(userDataDir).settings.newSessionView).toBe('terminal')
    const afterSetting = await fromMenu(DEFAULT_TPL)
    expect(afterSetting.openInChat).toBeUndefined()
    await shows(afterSetting.id, 'terminal')

    // --- the Control API reads and changes the same setting ----------------------------------------
    const read = (await (await api('/v1/settings', 'GET')).json()) as { settings: Record<string, unknown>; keys: Record<string, { access: string }> }
    expect(read.settings.newSessionView).toBe('terminal')
    expect(read.keys.newSessionView.access).toBe('open')
    expect((await api('/v1/settings', 'PATCH', { newSessionView: 'gui' })).status).toBe(400)
    expect((await api('/v1/settings', 'PATCH', { newSessionView: 'chat' })).status).toBe(200)
    await expect.poll(() => readConfig(userDataDir).settings.newSessionView).toBe('chat')
    const backToChat = await fromMenu(DEFAULT_TPL)
    await shows(backToChat.id, 'chat')
})
