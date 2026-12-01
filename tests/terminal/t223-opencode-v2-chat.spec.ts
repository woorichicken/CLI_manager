import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, waitForBufferText, writeToTerminal } from './helpers'

const ID = 'ses_t223opencodev2'
const TERMINAL = 't223-opencode'
const COMMAND = 'opencode --standalone'
let result: LaunchResult | null = null
let root: string | null = null

test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = null
})

test('T223 OpenCode v2 binds after the first answer, drives Chat, and resumes', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't223-')))
    const userDir = path.join(root, 'home')
    const bin = path.join(root, 'bin')
    const project = path.join(root, 'project')
    for (const dir of [userDir, bin, project]) fs.mkdirSync(dir)
    fs.writeFileSync(path.join(userDir, '.zshrc'), `export PATH=${JSON.stringify(bin)}:$PATH\n`)
    const mock = path.join(REPO_ROOT, 'scripts/mock-cli/opencode-mock.cjs')
    fs.writeFileSync(path.join(bin, 'opencode'), `#!${process.execPath}\nrequire(${JSON.stringify(mock)})\n`, { mode: 0o755 })
    const env = {
        HOME: userDir,
        ZDOTDIR: userDir,
        PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        SHELL: '/bin/zsh',
        XDG_DATA_HOME: path.join(root, 'data'),
        OPENCODE_MOCK_VERSION: '2',
        OPENCODE_MOCK_ID: ID,
        OPENCODE_MOCK_WORK_MS: '2500',
        CLIMANAGER_OPENCODE_SYNC_MS: '300'
    }
    const session = { id: TERMINAL, name: 'T223 OpenCode' }
    const workspace = { id: 'w-t223', name: 'T223 project', path: project }
    result = await launchAppWithWorkspaces([{ ...workspace, sessions: [session] }], { env })
    const page = result.page
    const userDataDir = result.userDataDir
    await page.getByText(session.name, { exact: true }).first().click()
    const saved = () => {
        const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')) as {
            workspaces: { sessions: { id: string; cliSessionId?: string; cliToolName?: string; cliCommand?: string }[] }[]
        }
        return config.workspaces.flatMap((workspace) => workspace.sessions).find((item) => item.id === TERMINAL)
    }

    await writeToTerminal(page, TERMINAL, `${COMMAND}\r`)
    await waitForBufferText(page, TERMINAL, 'OpenCode (mock)', 20_000)
    expect(saved()?.cliSessionId).toBeUndefined()
    await writeToTerminal(page, TERMINAL, 'List the files here\r')
    await waitForBufferText(page, TERMINAL, 'ANSWER[1]: List the files here', 15_000)
    await expect.poll(saved, { timeout: 10_000 }).toMatchObject({ cliToolName: 'opencode', cliSessionId: ID, cliCommand: COMMAND })

    await page.getByTestId('view-toggle-chat').click()
    const view = page.getByTestId('chat-view').filter({ visible: true })
    await expect(view.getByTestId('chat-answer')).toContainText('ANSWER[1]: List the files here')
    await expect(view.getByTestId('chat-model-chip')).toContainText('mock-model')
    await view.getByTestId('chat-work-block').first().locator('.chat-work-head').click()
    await expect(view.getByTestId('chat-tool')).toContainText('ls -la')

    const composer = view.getByTestId('chat-composer')
    await composer.fill('hello from v2 Chat')
    await composer.press('Enter')
    await expect(view.getByTestId('chat-answer').last()).toContainText('ANSWER[2]: hello from v2 Chat', { timeout: 15_000 })

    await composer.fill('stop this v2 turn')
    await composer.press('Enter')
    await expect(view.getByTestId('chat-working')).toBeVisible()
    await view.getByTestId('chat-stop').click()
    await expect(view.getByTestId('chat-working')).toHaveCount(0, { timeout: 10_000 })
    await expect(view.getByTestId('chat-answer')).toHaveCount(2)

    await closeApp(result)
    result = await launchAppWithWorkspaces([{ ...workspace, sessions: [{ ...session, cliToolName: 'opencode', cliSessionId: ID, cliCommand: COMMAND }] }], { env })
    await result.page.getByText(session.name, { exact: true }).first().click()
    await waitForBufferText(result.page, TERMINAL, `ARGS: --standalone --session ${ID}`, 20_000)
    await result.page.getByTestId('view-toggle-chat').click()
    await expect(result.page.getByTestId('chat-view').filter({ visible: true }).getByTestId('chat-answer').last()).toContainText('ANSWER[2]: hello from v2 Chat')
})
