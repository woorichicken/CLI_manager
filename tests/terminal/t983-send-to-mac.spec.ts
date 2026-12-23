import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText } from './helpers'
import { sandbox } from './fixtures/fake-ssh-host'
import { shQuote } from '../../src/shared/remoteSession'

/**
 * T983 — 「& remote host 연결되면 좋겠는데, 이건 커스텀 할수 있어야」 (63b0b7c9): `&Mini fix it` in a chat starts a session on
 * that Mac.
 *
 * A fake ssh host whose `claude` is chat-mock. The menu lists the hosts that are on; the line over the box says where it
 * goes; Enter leaves this chat alone and the new session on the host answers the task — no AI mark, under this session,
 * in the host's folder. A name no host has goes to this chat and says so. A host that asks a question first keeps the
 * words in the new session's box. The symbol and the switch in Settings take effect. Fails on the build before: the
 * words go to this chat. `T983_SHOTS=<dir>` keeps `<T983_LABEL>-*.png`; `T983_BEFORE=1` takes the first and stops.
 */

const SHOTS = process.env.T983_SHOTS
const LABEL = process.env.T983_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T983_BEFORE === '1'
const CHAT = 't983-chat'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f983'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const AGENT_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const box = (page: Page) => page.getByTestId('chat-composer')
const macNote = (page: Page) => page.getByTestId('chat-mac-note')
const said = (page: Page) => page.getByTestId('chat-composer-note')

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-mac-${name}.png`) })
}

const config = (dir: string): any => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8'))
const sessionNamed = (dir: string, name: string): any => config(dir).workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.name === name)

test('T983 &Mac opens a session there with the task', async () => {
    test.setTimeout(150_000)
    const host = sandbox()
    fs.mkdirSync(path.join(host.home, 'shop'))
    const agentOnHost = (words: string): void => {
        fs.writeFileSync(path.join(host.bin, 'claude'), `#!/bin/sh\nexec ${shQuote(process.execPath)} ${words}\n`, { mode: 0o755 })
    }
    agentOnHost(`${shQuote(MOCK)} --transcript ${shQuote(path.join(host.root, 'there.jsonl'))}`)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't983-'))
    const project = path.join(home, 'shop')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t983', name: 'shop', path: project, sessions: [
            { id: CHAT, name: 'Shop lead', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }
        ] }],
        {
            settings: { showSessionStatus: false, showHomeWorkspace: false, portMonitorEnabled: false },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'), CLIMANAGER_TEST_SSH: path.join(host.bin, 'ssh') },
            config: { remoteHosts: [
                { id: 'h-mini', name: 'Mini', target: 'fakehost', defaultCwd: '~/shop', enabled: true, createdAt: 1 },
                { id: 'h-studio', name: 'Mac Studio', target: 'studio', agent: 'codex', enabled: true, createdAt: 2 },
                { id: 'h-old', name: 'Old Mac', target: 'old', enabled: false, createdAt: 3 }
            ] }
        }
    )
    const { app, page, userDataDir } = ctx
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, CHAT, 'Claude Code (mock)', 20_000)
    await page.locator(`[data-session-item="${CHAT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    await expect(box(page)).toBeVisible()

    // the menu: hosts that are on, with what would start there
    await box(page).click()
    await page.keyboard.type('&')
    if (!BEFORE_ONLY) {
        const rows = page.locator('[data-testid="chat-complete-row"][data-kind="mac"]')
        await expect(rows).toHaveCount(2)
        await expect(page.getByTestId('chat-complete-group')).toHaveText('Macs')
        await expect(rows.first()).toContainText('Claude Code · ~/shop')
        await expect(rows.last()).toContainText('Codex · ~')
        await shot(page, 'menu')
        await page.keyboard.type('mi')
        await expect(rows).toHaveCount(1)
        await page.keyboard.press('Enter')
        await expect(box(page)).toHaveValue('&Mini ')
        await page.keyboard.type('fix the login test')
    } else {
        await page.keyboard.type('Mini fix the login test')
    }
    await shot(page, 'written')
    if (BEFORE_ONLY) {
        await page.keyboard.press('Enter')
        await waitForBufferText(page, CHAT, 'ANSWER[1]', 15_000)
        await expect(page.getByText('ANSWER[1]').last()).toBeVisible({ timeout: 10_000 })
        await shot(page, 'sent')
        return
    }
    await expect(macNote(page)).toContainText('Opens Claude Code on Mini · folder ~/shop')

    // Enter: the new session gets it, this chat and the screen stay as they were
    await page.keyboard.press('Enter')
    await expect(box(page)).toHaveValue('')
    await expect(said(page)).toContainText('Opened «fix the login test» on Mini; the message went in.', { timeout: 60_000 })
    await shot(page, 'sent')
    const made = sessionNamed(userDataDir, 'fix the login test')
    expect(made).toMatchObject({ remote: { host: 'fakehost', cwd: '~/shop', hostId: 'h-mini', command: 'claude' } })
    expect(made.aiControl).toBeUndefined()
    expect(config(userDataDir).sessionRelations).toMatchObject([{ from: CHAT, to: made.id, kind: 'opened' }])
    await expect.poll(() => termText(page, made.id), { timeout: 10_000 }).toContain('ANSWER[1]: fix the login test')
    expect(await termText(page, CHAT)).not.toContain('ANSWER[')
    expect(fs.existsSync(path.join(userDataDir, 'api-inputs.json')) ? fs.readFileSync(path.join(userDataDir, 'api-inputs.json'), 'utf8') : '').not.toContain(made.id)

    // no such Mac, and a Mac that is off: said before it is sent; the words are this chat's
    await box(page).fill('&Mino run it')
    await expect(macNote(page)).toContainText('No Mac is named «Mino» — this goes to this chat.')
    await box(page).fill('&Old Mac run it')
    await expect(macNote(page)).toContainText('Old Mac is turned off')
    // only the name: nothing opens
    await box(page).fill('&Mini')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Enter')
    await expect(said(page).last()).toContainText('Say what to do after &Mini.')
    // «Send here instead» sends it as written
    await box(page).fill('&Mini stays here')
    await macNote(page).getByRole('button', { name: 'Send here instead' }).click()
    await page.keyboard.press('Enter')
    await waitForBufferText(page, CHAT, 'ANSWER[1]: &Mini stays here', 15_000)

    // the host asks a question first: the words wait in the new session's box, they are not lost and not typed
    agentOnHost(`${shQuote(AGENT_MOCK)} --box --claude-trust`)
    await box(page).fill('&mini update the docs')
    await page.keyboard.press('Enter')
    await expect(said(page)).toContainText('the message did not go in', { timeout: 60_000 })
    await shot(page, 'held')
    const asked = sessionNamed(userDataDir, 'update the docs')
    expect(await termText(page, asked.id)).not.toContain('update the docs')
    expect(await page.evaluate((id) => JSON.stringify({ ...localStorage }).includes('update the docs') && id.length > 0, asked.id)).toBe(true)
    await page.getByTestId('chat-composer-show-session').click()
    await expect(page.locator(`[data-session-tab="${asked.id}"]`)).toBeVisible()

    // Settings: another symbol, then off
    await page.locator(`[data-session-item="${CHAT}"]`).first().click()
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-settings', { detail: 'chat' })))
    const setting = page.getByTestId('chat-setting-mac-mention')
    await setting.scrollIntoViewIfNeeded()
    await expect(setting).toBeVisible()
    await shot(page, 'settings')
    await page.getByTestId('chat-setting-mac-symbol').selectOption('^')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => config(userDataDir).settings.macMention).toEqual({ trigger: '^' })
    await box(page).fill('&Mini go')
    await expect(macNote(page)).toHaveCount(0)
    await box(page).fill('^Mini go')
    await expect(macNote(page)).toContainText('on Mini')
})
