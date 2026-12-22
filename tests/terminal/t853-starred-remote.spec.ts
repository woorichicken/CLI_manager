import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { CHAT_MOCK, resize, rows, showChat, starOf, storedStars, turnWith } from './fixtures/starred'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { shQuote } from '../../src/shared/remoteSession'

/**
 * T853 — a message starred in a session that runs on another Mac (a fake ssh host): found while the session is open;
 * once it is closed the star shows the kept text and where it ran, and opens nothing on this Mac.
 */

const REMOTE = 's-t853-remote'
const LOCAL = 's-t853-copy'
const CONVERSATION = '4f75e0a1-2b3c-4d5e-8f90-a1b2c3d4e853'

const mine = (page: Page) => turnWith(page, 'said on the mini').and(page.locator('[data-role="user"]'))

let result: LaunchResult | null = null
const temps: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
})

test('T853: another Mac\'s message is starred, found, and kept after its session closes', async () => {
    test.setTimeout(120_000)
    const box: Sandbox = sandbox()
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t853-'))
    temps.push(box.root, folder)
    fs.mkdirSync(path.join(box.home, 'proj'), { recursive: true })
    const agent = path.join(box.home, 'agent.sh')
    fs.writeFileSync(agent, [
        '#!/bin/sh',
        `ID=${CONVERSATION}`,
        'P="$HOME/.claude/projects/-h-proj"; mkdir -p "$P" "$HOME/.claude/sessions"',
        'printf \'{"pid":%s,"sessionId":"%s"}\' $$ "$ID" > "$HOME/.claude/sessions/$$.json"',
        `exec ${shQuote(process.execPath)} ${shQuote(CHAT_MOCK)} --transcript "$P/$ID.jsonl" --work-ms 200`,
        ''
    ].join('\n'), { mode: 0o755 })
    const claudeDir = path.join(folder, 'claude')
    // as real ssh: this Mac's own folders are not the host's
    const ssh = path.join(folder, 'ssh')
    fs.writeFileSync(ssh, `#!/bin/sh\nunset CLAUDE_CONFIG_DIR CODEX_HOME\nexec ${shQuote(path.join(box.bin, 'ssh'))} "$@"\n`, { mode: 0o755 })
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t853', name: 'T853 project', path: folder, sessions: [{ id: REMOTE, name: 'On the mini', remote: { host: 'fakehost', cwd: '~/proj', command: agent } }, { id: LOCAL, name: 'Copied here' }] }],
        { settings: { showHomeWorkspace: false }, env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(folder, 'codex'), CLIMANAGER_TEST_SSH: ssh, CLIMANAGER_HOME: path.join(box.root, 'climanager') } }
    )
    const { app, page, userDataDir } = result
    await resize(app, 1200, 800)
    const stored = (): any => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.id === REMOTE)
    await expect.poll(() => stored()?.remote?.conversation?.id, { timeout: 25_000 }).toBe(CONVERSATION)
    await expect.poll(() => page.evaluate(async (id) => (await (window as any).api.sendChatMessage(id, 'said on the mini')).status, REMOTE), { timeout: 25_000 }).toBe('sent')
    await showChat(page, REMOTE)
    await expect(turnWith(page, 'Echo: said on the mini')).toHaveCount(1, { timeout: 25_000 })
    await mine(page).getByTestId('chat-star').click()
    await expect.poll(() => storedStars(result!).map((star) => [star.remoteHost, star.conversationId, star.text])).toEqual([['fakehost', CONVERSATION, 'said on the mini']])
    expect(storedStars(result)[0].cwd).toBeUndefined()

    await page.getByTestId('sidebar-starred-toggle').click()
    await rows(page).click()
    await expect(mine(page)).toHaveClass(/chat-turn-found/)

    // the same record copied to a session of this Mac is another conversation (review 3)
    const here = path.join(claudeDir, 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(here, { recursive: true })
    fs.copyFileSync(path.join(box.home, '.claude/projects/-h-proj', `${CONVERSATION}.jsonl`), path.join(here, `${CONVERSATION}.jsonl`))
    expect(await page.evaluate(([id, conversation]) => (window as any).api.updateSessionCliInfo('w-t853', id, conversation, 'claude'), [LOCAL, CONVERSATION])).toBe(true)
    const copied = await page.evaluate((id) => (window as any).api.getConversation(id), LOCAL)
    expect(copied.turns.length).toBeGreaterThan(0)

    await page.evaluate((id) => (window as any).api.removeSession('w-t853', id), REMOTE)
    await page.reload()
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(page.locator('[data-closed]')).toHaveCount(1)
    await rows(page).click()
    const shown = page.getByTestId('star-window')
    await expect(shown).toHaveAttribute('data-why', 'remote')
    await expect(shown).toContainText('It ran on fakehost')
    await expect(shown.getByTestId('star-window-text')).toHaveText('said on the mini')
    await expect(shown.getByTestId('star-window-open')).toHaveCount(0)
})
