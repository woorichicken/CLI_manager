import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, waitForBufferText, writeToTerminal, type LaunchResult } from './helpers'

const agents = [
    { agent: 'codex', id: '019ccdee-5e3c-7000-8000-000000000760', ready: 'OpenAI Codex (mock)', folder: 'project' },
    { agent: 'agy', id: '7a12b3cd-0000-4000-8000-000000000760', ready: 'Antigravity CLI (mock)', folder: 'project' },
    { agent: 'opencode', id: 'ses_t760opencode000000000000', ready: 'OpenCode (mock)', folder: '한글 작업' }
] as const

function installAgent(box: Sandbox, { agent, id, folder }: typeof agents[number]): void {
    const project = path.join(box.home, folder)
    fs.mkdirSync(project)
    if (fs.existsSync('/usr/sbin/lsof')) fs.symlinkSync('/usr/sbin/lsof', path.join(box.bin, 'lsof'))
    const launcher = [`#!${process.execPath}`]
    if (agent === 'codex') {
        const timestamp = new Date().toISOString()
        const folder = path.join(box.home, '.codex', 'sessions', ...timestamp.slice(0, 10).split('-'))
        const file = path.join(folder, `rollout-${timestamp.slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`)
        fs.mkdirSync(folder, { recursive: true })
        const payload = { id, timestamp, cwd: fs.realpathSync(project), source: 'cli', originator: 'codex-tui' }
        fs.writeFileSync(file, JSON.stringify({ timestamp, type: 'session_meta', payload }) + '\n')
        const other = '019ccdee-5e3c-7000-8000-000000000761'
        const subagent = file.replace(id, other)
        fs.writeFileSync(subagent, JSON.stringify({ type: 'session_meta', payload: { ...payload, id: other, source: { subagent: {} } } }) + '\n')
        launcher.push(`require('fs').openSync(${JSON.stringify(subagent)}, 'a')`,
            `require('fs').openSync(${JSON.stringify(file)}, 'a')`,
            `process.argv.push('--agent', 'codex', '--work-ms', '200', '--transcript', ${JSON.stringify(file)})`)
    } else {
        launcher.push(`process.env.${agent.toUpperCase()}_MOCK_ID = ${JSON.stringify(id)}`,
            `process.env.${agent.toUpperCase()}_MOCK_WORK_MS = '200'`)
    }
    const mock = path.join(REPO_ROOT, 'scripts/mock-cli', `${agent === 'codex' ? 'chat' : agent}-mock.cjs`)
    launcher.push(`require(${JSON.stringify(mock)})`)
    fs.writeFileSync(path.join(box.bin, agent), launcher.join('\n') + '\n', { mode: 0o755 })
}

for (const example of agents) {
    const { agent, id, ready } = example
    test(`T760 remote Chat reads ${agent} on the host and follows the next turn`, async () => {
        test.setTimeout(90_000)
        const box = sandbox()
        let app: LaunchResult | undefined
        try {
            installAgent(box, example)
            const localHome = path.join(box.root, 'local')
            fs.mkdirSync(localHome)
            const sid = `t760-${agent}`
            const remote = { host: 'fakehost', cwd: `~/${example.folder}`, command: agent }
            app = await launchAppWithWorkspaces(
                [{ id: 'ws-t760', name: 'T760 project', path: localHome, sessions: [{ id: sid, name: `T760 ${agent}`, remote }] }],
                {
                    settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                    env: {
                        HOME: localHome, ZDOTDIR: localHome, CLIMANAGER_HOME: path.join(localHome, '.climanager'),
                        CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'),
                        LC_ALL: 'C',
                        CODEX_HOME: '', ANTIGRAVITY_APP_DATA_DIR: '', OPENCODE_DB: '', XDG_DATA_HOME: '', OPENCODE_MOCK_VERSION: '1'
                    }
                }
            )
            const { page, userDataDir } = app
            const stored = () => {
                const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'))
                return config.workspaces.flatMap((w: { sessions: unknown[] }) => w.sessions).find((s: { id: string }) => s.id === sid)
            }
            await page.locator(`[data-session-item="${sid}"]`).first().click()
            await waitForBufferText(page, sid, ready, 20_000)
            const first = agent === 'opencode' ? '한글 제목' : `remote ${agent} first`
            const second = `remote ${agent} second`
            await writeToTerminal(page, sid, first + '\r')
            await waitForBufferText(page, sid, `ANSWER[1]: ${first}`, 10_000)
            await expect.poll(() => stored()?.remote?.conversation, { timeout: 15_000 }).toEqual({ agent, id })
            expect(stored().cliSessionId).toBeUndefined()
            expect(stored().cliToolName).toBeUndefined()
            await page.getByTestId('view-toggle-chat').click()
            const view = page.locator(`[data-testid="chat-view"][data-session-id="${sid}"]:visible`)
            const users = view.locator('[data-testid="chat-turn"][data-role="user"]')
            const answers = view.getByTestId('chat-answer')
            const answer = (n: number, text: string) => agent === 'codex' ? `Echo: ${text}` : `ANSWER[${n}]: ${text}`
            await expect(users.first()).toContainText(first, { timeout: 15_000 })
            await expect(answers.first()).toContainText(answer(1, first), { timeout: 15_000 })
            await writeToTerminal(page, sid, second + '\r')
            await expect(users.nth(1)).toContainText(second, { timeout: 15_000 })
            await expect(answers.nth(1)).toContainText(answer(2, second), { timeout: 15_000 })
            await expect(answers).toHaveCount(2)
            const discovery = JSON.parse(fs.readFileSync(path.join(localHome, '.climanager', 'control-api.json'), 'utf8'))
            const response = await fetch(`${discovery.url}/v1/sessions/${sid}/turns`, {
                headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't760' }
            })
            expect(response.status).toBe(200)
            const result = await response.json()
            expect(result).toMatchObject({ agent, conversationId: id, total: 4, truncated: false })
            const text = (turn: { parts: { text?: string }[] }) => turn.parts.map(part => part.text ?? '').join('')
            expect(result.turns.map(text)).toEqual([
                first, expect.stringContaining(answer(1, first)), second, expect.stringContaining(answer(2, second))
            ])
            if (process.env.T760_SHOTS) await page.screenshot({ path: path.join(process.env.T760_SHOTS, `t760-${agent}.png`) })
        } finally {
            if (app) await closeApp(app)
            fs.rmSync(box.root, { recursive: true, force: true })
        }
    })
}
