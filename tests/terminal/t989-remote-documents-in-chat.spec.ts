import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, type LaunchResult } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { shQuote } from '../../src/shared/remoteSession'

/**
 * T989 — a document named in the Chat of a session on another machine is copied from there and drawn (65d6475e,
 * decisions 0013 · 0026): `~/review/index.html` by itself, once for the answer however often its card comes and goes; one
 * over 12 MB is not copied until the person asks; one that is not there says so; the host's protected files stay there.
 *
 * Fails on the code before this change: there is no `chat-doc`.
 */

const CONVERSATION = '00000000-0000-4000-8000-000000009890'
const ID = 't989-remote'
let ctx: LaunchResult | undefined
const temps: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
})

test('T989 a host\'s document is copied once and drawn; a large one waits for a press', async () => {
    test.setTimeout(150_000)
    const box: Sandbox = sandbox()
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t989-ws-'))
    temps.push(box.root, folder)
    fs.mkdirSync(path.join(box.home, 'proj'), { recursive: true })
    fs.mkdirSync(path.join(box.home, 'review'), { recursive: true })
    fs.writeFileSync(path.join(box.home, 'review', 'index.html'), '<!doctype html><title>Review</title><p id="word">HOST-REVIEW-989</p>\n')
    fs.writeFileSync(path.join(box.home, 'review', 'large.html'), `<!doctype html><title>Large</title><p id="word">HOST-LARGE-989</p><!--${'x'.repeat(13 * 1024 * 1024)}-->\n`)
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
        [{ id: 'ws-t989', name: 'T989 project', path: folder, sessions: [{ id: ID, name: 'T989 remote', remote: { host: 'fakehost', cwd: '~/proj', command: agent } }] }] as never,
        { settings: { showHomeWorkspace: false, showDocumentsInChat: true }, env: { CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_HOME: path.join(box.root, 'climanager') } } as never
    )
    const { page, userDataDir } = ctx
    await expect.poll(() => fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8').includes(CONVERSATION), { timeout: 25_000 }).toBe(true)
    await page.locator(`[data-session-item="${ID}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const view = page.locator(`[data-testid="chat-view"][data-session-id="${ID}"]:visible`)
    await view.getByTestId('chat-composer').fill('~/review/index.html ~/review/large.html ~/review/gone.html')
    await view.getByTestId('chat-composer').press('Enter')

    const card = (name: string) => view.locator(`[data-testid="chat-doc"][data-path$="/${name}"]`)
    await expect(card('index.html')).toHaveAttribute('data-up', 'true', { timeout: 40_000 })
    await expect(card('index.html').frameLocator('iframe').locator('#word')).toHaveText('HOST-REVIEW-989')
    await expect(card('large.html').getByTestId('chat-doc-draw-large')).toBeVisible({ timeout: 20_000 })
    await expect(card('gone.html').getByTestId('chat-doc-refused')).toContainText('is not on fakehost', { timeout: 20_000 })
    const copies = (): string[] => fs.readdirSync(path.join(userDataDir, 'remote-files', ID), { recursive: true }).map(String).filter((name) => name.endsWith('.html'))
    expect(copies()).toHaveLength(1)

    // away and back: the copy that is here is drawn again
    const asked = (): number => (fs.readFileSync(box.log, 'utf8').match(/review\/index\.html/g) ?? []).length
    const before = asked()
    await page.getByTestId('view-toggle-terminal').click()
    await page.getByTestId('view-toggle-chat').click()
    await expect(card('index.html')).toHaveAttribute('data-up', 'true', { timeout: 20_000 })
    expect(asked()).toBe(before)

    await card('large.html').getByTestId('chat-doc-draw-large').click()
    await expect(card('large.html').frameLocator('iframe').locator('#word')).toHaveText('HOST-LARGE-989', { timeout: 40_000 })
    expect(copies()).toHaveLength(2)
})
