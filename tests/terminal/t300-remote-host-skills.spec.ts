import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, type LaunchResult, REPO_ROOT } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { shQuote } from '../../src/shared/remoteSession'

/**
 * T300 — the `/` menu of a remote session's Chat lists the host's skills (decision 0018, 2026-12-04). A session
 * on the fake ssh host runs a Claude-shaped agent; the host's ~/.claude has a skill and a command file, this Mac's
 * ~/.claude has another skill. Typing `/` shows the host's, never this Mac's; with the host's connection
 * down the menu keeps the built-ins and says the host's skills are unavailable. `T300_SHOTS=<dir>` keeps captures.
 */

const SHOTS = process.env.T300_SHOTS
const CONVERSATION = '2a9e7ae0-1e7a-4f54-b912-4050c488d292'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

let ctx: LaunchResult | undefined
const temps: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
})

test('T300 remote Chat: `/` lists the host\'s skills and commands, not this Mac\'s; a dropped host leaves the built-ins and a notice', async () => {
    test.setTimeout(150_000)
    const box: Sandbox = sandbox()
    temps.push(box.root)
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t300-ws-'))
    temps.push(folder)
    // this Mac's own skill (its HOME's ~/.claude): must not be offered for a session on the host. Not through
    // CLAUDE_CONFIG_DIR — the fake ssh passes the app's environment on, a real one does not
    const macHome = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t300-home-'))
    temps.push(macHome)
    const macClaude = path.join(macHome, '.claude')
    fs.mkdirSync(path.join(macClaude, 'skills', 'mac-only-t300'), { recursive: true })
    fs.writeFileSync(path.join(macClaude, 'skills', 'mac-only-t300', 'SKILL.md'), '---\nname: mac-only-t300\ndescription: on this Mac only\n---\n')
    // the host's
    const hostSkills = path.join(box.home, '.claude', 'skills', 'host-only-t300')
    fs.mkdirSync(hostSkills, { recursive: true })
    fs.writeFileSync(path.join(hostSkills, 'SKILL.md'), '---\nname: host-only-t300\ndescription: Lives on the host\n---\n')
    fs.mkdirSync(path.join(box.home, '.claude', 'commands'), { recursive: true })
    fs.writeFileSync(path.join(box.home, '.claude', 'commands', 'host-cmd-t300.md'), '---\ndescription: A host command\n---\n')
    const agent = path.join(box.home, 'agent.sh')
    fs.writeFileSync(agent, [
        '#!/bin/sh',
        `ID=${CONVERSATION}`,
        'P="$HOME/.claude/projects/-h-proj"; mkdir -p "$P" "$HOME/.claude/sessions"',
        'printf \'{"pid":%s,"sessionId":"%s"}\' $$ "$ID" > "$HOME/.claude/sessions/$$.json"',
        `exec ${shQuote(process.execPath)} ${shQuote(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/$ID.jsonl"`,
        ''
    ].join('\n'), { mode: 0o755 })

    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t300', name: 'T300 project', path: folder, sessions: [{ id: 's-t300-remote', name: 'T300 remote', remote: { host: 'fakehost', command: agent } }] }],
        { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), HOME: macHome, CLIMANAGER_HOME: path.join(box.root, 'climanager') } }
    )
    const { page, userDataDir } = ctx
    const stored = (): any => (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces as Array<{ sessions: any[] }>)
        .flatMap((w) => w.sessions).find((s) => s.id === 's-t300-remote')
    await expect.poll(() => stored()?.remote?.conversation?.id, { timeout: 25_000 }).toBe(CONVERSATION)
    const sshCalls = (): number => (fs.readFileSync(box.log, 'utf8').match(/__CLIM_CMDS_/g) ?? []).length

    await page.locator('[data-session-item="s-t300-remote"]').first().click()
    await expect(page.getByTestId('view-toggle')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('view-toggle-chat').click()
    const view = page.locator('[data-testid="chat-view"][data-session-id="s-t300-remote"]:visible')
    await expect(view).toBeVisible()
    const composer = view.getByTestId('chat-composer')
    await composer.fill('/')
    const menu = view.getByTestId('chat-complete')
    await expect(menu.locator('[data-testid="chat-complete-row"]', { hasText: '/host-only-t300' })).toBeVisible({ timeout: 15_000 })
    await expect(menu.locator('[data-testid="chat-complete-row"]', { hasText: '/host-cmd-t300' })).toBeVisible()
    await expect(menu.locator('[data-testid="chat-complete-row"]', { hasText: 'Lives on the host' })).toBeVisible()
    await expect(menu.locator('[data-testid="chat-complete-row"]', { hasText: '/clear' })).toBeVisible()
    await expect(menu.locator('[data-testid="chat-complete-row"]', { hasText: 'mac-only-t300' })).toHaveCount(0)
    await expect(menu.getByTestId('chat-complete-notice')).toHaveCount(0)
    await shot(page, 'host-skills-menu')
    // choosing it types it for the host's Claude to run
    await composer.fill('/host-only')
    await menu.locator('[data-testid="chat-complete-row"]', { hasText: '/host-only-t300' }).click()
    await expect(composer).toHaveValue(/^\/host-only-t300 ?$/)

    // the same list, asked again (another view, the phone's route): no second ssh within 10 minutes
    const before = sshCalls()
    const again = await page.evaluate(() => window.api.listChatCommands('s-t300-remote'))
    expect(again.map((c) => c.name)).toContain('host-only-t300')
    expect(again.map((c) => c.name)).not.toContain('mac-only-t300')
    expect(sshCalls()).toBe(before)

    // The host's connection is down: the menu, opened anew, keeps the built-ins and says why. The state comes from
    // the launcher's marker on the terminal (T237 drops a real connection); here it is written to the pane's tty, so
    // nothing is killed — the fake host runs the agent in ssh's own child, and killing ssh ended the agent with it,
    // the session then forgot its conversation and the menu was empty (no agent) instead of the notice.
    fs.writeFileSync(path.join(box.root, 'ssh-hold'), '')
    const pane = fs.readFileSync(path.join(box.home, '.fake-tmux', 'climanager', 'clim-st300rem'), 'utf8').trim()
    const tty = execFileSync('ps', ['-o', 'tty=', '-p', pane], { encoding: 'utf8' }).trim()
    expect(tty).toMatch(/^ttys\d+$/)
    fs.writeFileSync(`/dev/${tty}`, '\x1b]6973;climanager-remote;waiting\x07')
    await expect(page.locator('[data-session-item="s-t300-remote"] [data-session-host]').first()).toHaveAttribute('data-remote-state', 'waiting', { timeout: 15_000 })
    expect(stored()?.remote?.conversation?.id).toBe(CONVERSATION)
    const down = await page.evaluate(() => window.api.listChatCommands('s-t300-remote'))
    expect(down[0]).toEqual({ name: '', description: 'Host skills unavailable: not connected to fakehost.', source: 'notice' })
    expect(down.map((c) => c.name)).toContain('clear')
    expect(down.map((c) => c.name)).not.toContain('mac-only-t300')
    // a fresh view (the renderer reloads) shows the line above the built-ins
    await page.reload()
    await page.locator('[data-session-item="s-t300-remote"]').first().click()
    await page.getByTestId('view-toggle-chat').click()
    const fresh = page.locator('[data-testid="chat-view"][data-session-id="s-t300-remote"]:visible')
    await fresh.getByTestId('chat-composer').fill('/')
    await expect(fresh.getByTestId('chat-complete-notice')).toHaveText('Host skills unavailable: not connected to fakehost.', { timeout: 15_000 })
    await expect(fresh.locator('[data-testid="chat-complete-row"]', { hasText: '/clear' })).toBeVisible()
    await expect(fresh.locator('[data-testid="chat-complete-row"]').first()).not.toHaveText(/Host skills unavailable/)
    await shot(page, 'host-skills-unavailable')
    // back on line: the menu, still open, asks again on its own and shows the host's list (kept from the first read)
    fs.writeFileSync(`/dev/${tty}`, '\x1b]6973;climanager-remote;connected\x07')
    await expect(fresh.locator('[data-testid="chat-complete-row"]', { hasText: '/host-only-t300' })).toBeVisible({ timeout: 10_000 })
    await expect(fresh.getByTestId('chat-complete-notice')).toHaveCount(0)
    fs.rmSync(path.join(box.root, 'ssh-hold'), { force: true })
})

test('T300 remote Codex Chat: `$` lists host Codex skills and picking inserts `$name ` without sending', async () => {
    test.setTimeout(150_000)
    const codexConversation = '3b9e7ae0-1e7a-4f54-b912-4050c488d293'
    const box: Sandbox = sandbox()
    temps.push(box.root)
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t300-codex-ws-'))
    temps.push(folder)
    const macHome = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t300-codex-home-'))
    temps.push(macHome)
    fs.mkdirSync(path.join(macHome, '.codex', 'skills', 'mac-only-codex-t300'), { recursive: true })
    fs.writeFileSync(path.join(macHome, '.codex', 'skills', 'mac-only-codex-t300', 'SKILL.md'), '---\nname: mac-only-codex-t300\ndescription: On this Mac only\n---\n')

    const hostProject = path.join(box.home, 'proj')
    fs.mkdirSync(path.join(hostProject, '.git'), { recursive: true })
    fs.mkdirSync(path.join(hostProject, '.agents', 'skills', 'host-proj-codex-t300'), { recursive: true })
    fs.writeFileSync(path.join(hostProject, '.agents', 'skills', 'host-proj-codex-t300', 'SKILL.md'), '---\nname: host-proj-codex-t300\ndescription: Host project Codex skill\n---\n')
    fs.mkdirSync(path.join(box.home, '.codex', 'skills', 'host-codex-t300'), { recursive: true })
    fs.writeFileSync(path.join(box.home, '.codex', 'skills', 'host-codex-t300', 'SKILL.md'), '---\nname: host-codex-t300\ndescription: Lives on the host Codex\n---\n')
    fs.mkdirSync(path.join(box.home, '.claude', 'skills', 'host-claude-t300'), { recursive: true })
    fs.writeFileSync(path.join(box.home, '.claude', 'skills', 'host-claude-t300', 'SKILL.md'), '---\nname: host-claude-t300\ndescription: Host Claude only\n---\n')

    const timestamp = new Date().toISOString()
    const rolloutDir = path.join(box.home, '.codex', 'sessions', ...timestamp.slice(0, 10).split('-'))
    const rolloutFile = path.join(rolloutDir, `rollout-${timestamp.slice(0, 19).replace(/:/g, '-')}-${codexConversation}.jsonl`)
    fs.mkdirSync(rolloutDir, { recursive: true })
    fs.writeFileSync(rolloutFile, JSON.stringify({
        timestamp,
        type: 'session_meta',
        payload: { id: codexConversation, timestamp, cwd: fs.realpathSync(hostProject), source: 'cli', originator: 'codex-tui' }
    }) + '\n')
    if (fs.existsSync('/usr/sbin/lsof')) fs.symlinkSync('/usr/sbin/lsof', path.join(box.bin, 'lsof'))
    const codexBin = path.join(box.bin, 'codex')
    fs.writeFileSync(codexBin, [
        '#!' + process.execPath,
        `require('fs').openSync(${JSON.stringify(rolloutFile)}, 'a')`,
        `process.argv.push('--agent', 'codex', '--transcript', ${JSON.stringify(rolloutFile)})`,
        `require(${JSON.stringify(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))})`
    ].join('\n'), { mode: 0o755 })

    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t300-codex', name: 'T300 Codex', path: folder, sessions: [{ id: 's-t300-codex', name: 'T300 Codex remote', remote: { host: 'fakehost', command: codexBin } }] }],
        { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), HOME: macHome, CODEX_HOME: '', CLIMANAGER_HOME: path.join(box.root, 'climanager') } }
    )
    const { page, userDataDir } = ctx
    const stored = (): any => (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces as Array<{ sessions: any[] }>)
        .flatMap((w) => w.sessions).find((s) => s.id === 's-t300-codex')
    await expect.poll(() => stored()?.remote?.conversation, { timeout: 25_000 }).toEqual({ agent: 'codex', id: codexConversation })

    await page.locator('[data-session-item="s-t300-codex"]').first().click()
    await expect(page.getByTestId('view-toggle')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('view-toggle-chat').click()
    const view = page.locator('[data-testid="chat-view"][data-session-id="s-t300-codex"]:visible')
    await expect(view).toBeVisible()
    const composer = view.getByTestId('chat-composer')
    await composer.fill('$')
    const menu = view.getByTestId('chat-complete')
    await expect(menu.locator('[data-testid="chat-complete-row"]', { hasText: '$host-codex-t300' })).toBeVisible({ timeout: 15_000 })
    await expect(menu.locator('[data-testid="chat-complete-row"]', { hasText: 'Lives on the host Codex' })).toBeVisible()
    await expect(menu.locator('[data-testid="chat-complete-row"]', { hasText: '$host-proj-codex-t300' })).toBeVisible()
    await expect(menu.locator('[data-testid="chat-complete-row"]', { hasText: 'mac-only-codex-t300' })).toHaveCount(0)
    await expect(menu.locator('[data-testid="chat-complete-row"]', { hasText: 'host-claude-t300' })).toHaveCount(0)
    await expect(menu.getByTestId('chat-complete-notice')).toHaveCount(0)
    await shot(page, 'host-codex-skills-menu')

    await composer.fill('$host-codex')
    await menu.locator('[data-testid="chat-complete-row"]', { hasText: '$host-codex-t300' }).click()
    await expect(composer).toHaveValue('$host-codex-t300 ')
    await expect(view.getByTestId('chat-answer')).toHaveCount(0)
    expect(fs.readFileSync(rolloutFile, 'utf8').trim().split('\n')).toHaveLength(1)
})

test('T1985 remote Codex Chat: the open `$` menu follows the conversation, its folder and its CODEX_HOME, and says when the host is gone', async () => {
    test.setTimeout(150_000)
    const box: Sandbox = sandbox()
    temps.push(box.root)
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1985-ws-'))
    const macHome = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1985-home-'))
    temps.push(folder, macHome)
    const home = fs.realpathSync(box.home)
    const skill = (root: string, name: string): void => {
        fs.mkdirSync(path.join(root, 'skills', name), { recursive: true })
        fs.writeFileSync(path.join(root, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n`)
    }
    for (const project of ['a', 'b', 'c']) skill(path.join(home, project, '.agents'), `project-${project}`)
    const usual = path.join(home, '.codex')
    const own = path.join(home, '.codex-work')
    skill(usual, 'usual-home')
    skill(own, 'own-home')
    const FIRST = '5b9e7ae0-1e7a-4f54-b912-4050c488d295'
    const SECOND = '6b9e7ae0-1e7a-4f54-b912-4050c488d296'
    const logOf = (codexHome: string, id: string): string => path.join(codexHome, 'sessions', '2026', '12', '29', `rollout-2026-12-29T00-00-00-${id}.jsonl`)
    const writeLog = (file: string, id: string, cwd: string): void => {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        const timestamp = '2026-12-29T00:00:00.000Z'
        // under a new inode each time, as a log put in another one's place is
        fs.writeFileSync(`${file}.new`, `${JSON.stringify({ timestamp, type: 'session_meta', payload: { id, timestamp, cwd, source: 'cli', originator: 'codex-tui' } })}\n`)
        fs.renameSync(`${file}.new`, file)
    }
    writeLog(logOf(usual, FIRST), FIRST, path.join(home, 'a'))
    const holds = path.join(box.root, 'holds')
    fs.writeFileSync(holds, logOf(usual, FIRST))
    if (fs.existsSync('/usr/sbin/lsof')) fs.symlinkSync('/usr/sbin/lsof', path.join(box.bin, 'lsof'))
    const codexBin = path.join(box.bin, 'codex')
    fs.writeFileSync(codexBin, [
        '#!' + process.execPath,
        "const fs = require('fs')",
        'let fd, seen',
        'const hold = () => {',
        `    const file = fs.readFileSync(${JSON.stringify(holds)}, 'utf8')`,
        '    const id = file && fs.statSync(file).ino',
        '    if (!file || id === seen) return',
        '    if (fd !== undefined) fs.closeSync(fd)',
        "    fd = fs.openSync(file, 'a'); seen = id",
        '}',
        'hold(); setInterval(hold, 100)',
        `process.argv.push('--agent', 'codex', '--transcript', ${JSON.stringify(path.join(box.root, 'mock.jsonl'))})`,
        `require(${JSON.stringify(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))})`
    ].join('\n'), { mode: 0o755 })

    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t1985', name: 'T1985', path: folder, sessions: [{ id: 's-t1985', name: 'T1985 remote', remote: { host: 'fakehost', command: codexBin } }] }],
        { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), HOME: macHome, CODEX_HOME: '', CLIMANAGER_HOME: path.join(box.root, 'climanager') } }
    )
    const { page } = ctx
    const show = async () => {
        await page.locator('[data-session-item="s-t1985"]').first().click()
        await expect(page.getByTestId('view-toggle')).toBeVisible({ timeout: 25_000 })
        await page.getByTestId('view-toggle-chat').click()
        const view = page.locator('[data-testid="chat-view"][data-session-id="s-t1985"]:visible')
        // the draft of before a reload is back in the box: the same words filled in again type nothing
        await view.getByTestId('chat-composer').fill('')
        await view.getByTestId('chat-composer').fill('$')
        return view
    }
    const view = await show()
    const lists = async (expected: string[], why: string): Promise<void> => {
        const asked = (): Promise<string[]> => page.evaluate(async () => (await window.api.listChatCommands('s-t1985')).filter((c) => c.trigger === '$').map((c) => `$${c.name}`).sort())
        let listed = await asked()
        for (const until = Date.now() + 12_000; Date.now() < until && listed.join() !== expected.join(); listed = await asked()) await page.waitForTimeout(250)
        expect.soft(listed, `main: ${why}`).toEqual(expected)
        await expect.soft(view.locator('[data-testid="chat-complete-row"] .chat-complete-name'), `menu: ${why}`).toHaveText(expected, { timeout: 12_000 })
    }
    await lists(['$project-a', '$usual-home'], 'the first conversation')
    await shot(page, 't1985-first')

    writeLog(logOf(own, SECOND), SECOND, path.join(home, 'b'))
    fs.writeFileSync(holds, logOf(own, SECOND))
    await lists(['$own-home', '$project-b'], 'another conversation, under a CODEX_HOME of its own')
    await shot(page, 't1985-second')

    writeLog(logOf(own, SECOND), SECOND, path.join(home, 'c'))
    await lists(['$own-home', '$project-c'], 'the same conversation, its log replaced')

    // T300 above: the launcher's marker on the terminal says the connection is down
    const pane = fs.readFileSync(path.join(box.home, '.fake-tmux', 'climanager', 'clim-st1985'), 'utf8').trim()
    const tty = execFileSync('ps', ['-o', 'tty=', '-p', pane], { encoding: 'utf8' }).trim()
    fs.writeFileSync(path.join(box.root, 'ssh-hold'), '')
    fs.writeFileSync(`/dev/${tty}`, '\x1b]6973;climanager-remote;waiting\x07')
    await expect(page.locator('[data-session-item="s-t1985"] [data-session-host]').first()).toHaveAttribute('data-remote-state', 'waiting', { timeout: 15_000 })
    await page.reload()
    const fresh = await show()
    await expect(fresh.getByTestId('chat-complete-notice')).toHaveText('Host skills unavailable: not connected to fakehost.', { timeout: 15_000 })
    await expect(fresh.getByTestId('chat-complete-row')).toHaveCount(0)
    await shot(page, 't1985-notice')
    // Escape puts the line away, and stops nothing
    await fresh.getByTestId('chat-composer').press('Escape')
    await expect(fresh.getByTestId('chat-complete-notice')).toHaveCount(0)
    await expect(fresh.getByTestId('chat-composer')).toHaveValue('$')
    await fresh.getByTestId('chat-composer').fill('$p')
    await expect(fresh.getByTestId('chat-complete-notice')).toBeVisible()
    fs.rmSync(path.join(box.root, 'ssh-hold'))
    fs.writeFileSync(`/dev/${tty}`, '\x1b]6973;climanager-remote;connected\x07')
    await expect(fresh.locator('[data-testid="chat-complete-row"]', { hasText: '$project-c' })).toBeVisible({ timeout: 12_000 })
    await expect(fresh.getByTestId('chat-complete-notice')).toHaveCount(0)
})
