import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, fakeAgentShell, launchAppWithWorkspaces, waitForBufferText, type LaunchResult } from './helpers'

/** T2251 — a real shell whose rc file leaves a helper running, and an agent that ends at once when it is forked. */

const PARENT = '22510000-0000-4000-8000-000000000001'
const CONVERSATION = '22510000-0000-4000-8000-0000000000c1'
const MOCK = path.resolve(__dirname, '../../scripts/mock-cli/chat-mock.cjs')
const TRANSCRIPT = path.resolve(__dirname, 'fixtures/transcripts/claude/tools.jsonl')

let result: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
})

test('T2251 the agent of a new thread does not start: its first message runs nothing and stays to copy', async () => {
    test.setTimeout(180_000)
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2251-')))
    const project = path.join(home, 'project')
    const ran = path.join(home, 'ran')
    const transcript = path.join(home, 'claude/projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${CONVERSATION}.jsonl`)
    fs.mkdirSync(project)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(TRANSCRIPT, transcript)
    const fake = fakeAgentShell(home)
    fs.appendFileSync(path.join(fake.env.ZDOTDIR, '.zshrc'), 'sleep 90 &\n')
    fs.writeFileSync(path.join(fake.bin, 'claude'), `#!/bin/sh\ncase "$*" in *--fork-session*) echo 'could not start'; exit 1;; esac\nexec node '${MOCK}' --transcript '${transcript}'\n`)
    result = await launchAppWithWorkspaces(
        [{ id: 'w', name: 'T2251', path: project, sessions: [{ id: PARENT, name: 'Parent', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: 'claude' }] }],
        { env: { ...fake.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { page } = result
    await waitForBufferText(page, PARENT, 'Claude Code (mock)', 20_000)
    await page.getByText('Parent', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const reply = page.locator('[data-testid="chat-turn"][data-role="assistant"]').last()
    await reply.hover()
    await reply.getByTestId('chat-fork').click({ modifiers: ['Shift'] })
    // a command of the agent's is typed, not given with the start command; a shell would run this one
    const words = `/usr/bin/touch ${ran}`
    await page.getByTestId('chat-fork-message').fill(words)
    await page.getByTestId('chat-fork-submit').click()
    await expect(page.getByTestId('chat-fork-notice')).toHaveAttribute('data-state', 'forked', { timeout: 90_000 })
    await page.waitForTimeout(1_500)
    if (process.env.T2251_SHOTS) await page.screenshot({ path: `${process.env.T2251_SHOTS}/t2251-app.png` })
    const config = JSON.parse(fs.readFileSync(path.join(result.userDataDir, 'config.json'), 'utf8'))
    const child = config.workspaces.find((one: { id: string }) => one.id === 'w').sessions.find((session: { id: string }) => session.id !== PARENT).id as string
    await waitForBufferText(page, child, 'could not start', 10_000)
    const screen = await page.evaluate((id) => window.api.feedbackTerminalContext(id).then((c) => (c.terminal?.recentLines ?? []).join('\n')), child)
    expect(screen).not.toContain('touch')
    expect(fs.existsSync(ran)).toBe(false)
    await expect(page.getByTestId('chat-fork-notice')).toContainText('only a shell is in front')
    await expect(page.locator('.draft-handoff-words')).toHaveText(words)
})
