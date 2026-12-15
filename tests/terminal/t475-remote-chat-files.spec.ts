import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, type LaunchResult, REPO_ROOT } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { shQuote } from '../../src/shared/remoteSession'
import { remoteChatPath, tidyHostPath } from '../../src/main/RemoteFiles'

/**
 * T475 — a remote session's Chat opens the files its conversation names (decision 0026, 0018's backlog). The fake ssh
 * host runs a Claude-shaped agent in ~/proj; a message names notes/report.md and docs/key.md (a link to ~/.ssh/id_rsa).
 * The first is copied to userData/remote-files (0600) and shown in the preview; the key stays on the host; a path the
 * conversation never named is refused without asking the host. `T475_SHOTS=<dir>` keeps captures.
 */

const SHOTS = process.env.T475_SHOTS
const CONVERSATION = '4f75e0a1-2b3c-4d5e-8f90-a1b2c3d4e475'

test.describe('T475 unit', () => {
    test('a path is written against the host folder with ~ kept', () => {
        expect(remoteChatPath('notes/report.md', '~/proj')).toBe('~/proj/notes/report.md')
        expect(remoteChatPath('../x.md', '~/proj')).toBe('~/x.md')
        expect(remoteChatPath('~/a.md', '/srv/app')).toBe('~/a.md')
        expect(remoteChatPath('/etc/hosts', '~/proj')).toBe('/etc/hosts')
        expect(remoteChatPath('a.md', '/srv/app')).toBe('/srv/app/a.md')
        expect(tidyHostPath('/~/p/a')).toBe('~/p/a')
        expect(tidyHostPath('/home/~x')).toBe('/home/~x')
    })
})

test.describe('T475 in the app', () => {
    let ctx: LaunchResult | undefined
    const temps: string[] = []
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('a named host file opens here; the protected one and an unnamed one do not', async () => {
        test.setTimeout(150_000)
        const box: Sandbox = sandbox()
        temps.push(box.root)
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t475-ws-'))
        temps.push(folder)
        const proj = path.join(box.home, 'proj')
        fs.mkdirSync(path.join(proj, 'notes'), { recursive: true })
        fs.mkdirSync(path.join(proj, 'docs'), { recursive: true })
        fs.mkdirSync(path.join(box.home, '.ssh'), { recursive: true })
        fs.writeFileSync(path.join(proj, 'notes', 'report.md'), '# Host report\n\nREMOTE-NOTE-475 lives on the host.\n')
        fs.writeFileSync(path.join(proj, 'notes', 'unnamed.md'), 'never named\n')
        fs.writeFileSync(path.join(box.home, '.ssh', 'id_rsa'), 'FAKE-KEY-475\n')
        fs.symlinkSync(path.join(box.home, '.ssh', 'id_rsa'), path.join(proj, 'docs', 'key.md'))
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
            [{ id: 'ws-t475', name: 'T475 project', path: folder, sessions: [{ id: 's-t475-remote', name: 'T475 remote', remote: { host: 'fakehost', cwd: '~/proj', command: agent } }] }],
            { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_HOME: path.join(box.root, 'climanager') } }
        )
        const { page, userDataDir } = ctx
        const stored = (): any => (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces as Array<{ sessions: any[] }>)
            .flatMap((w) => w.sessions).find((s) => s.id === 's-t475-remote')
        await expect.poll(() => stored()?.remote?.conversation?.id, { timeout: 25_000 }).toBe(CONVERSATION)

        await page.locator('[data-session-item="s-t475-remote"]').first().click()
        await expect(page.getByTestId('view-toggle')).toBeVisible({ timeout: 15_000 })
        await page.getByTestId('view-toggle-chat').click()
        const view = page.locator('[data-testid="chat-view"][data-session-id="s-t475-remote"]:visible')
        await expect(view).toBeVisible()
        await view.getByTestId('chat-composer').fill('please read notes/report.md and docs/key.md')
        await view.getByTestId('chat-composer').press('Enter')
        const report = view.locator('.chat-file-link', { hasText: 'notes/report.md' }).first()
        await expect(report).toBeVisible({ timeout: 20_000 })

        const sshBefore = fs.readFileSync(box.log, 'utf8').split('\n').length
        const unnamed = await page.evaluate(() => window.api.fetchRemoteChatFile('s-t475-remote', 'notes/unnamed.md'))
        expect(unnamed).toMatchObject({ status: 'refused', reason: 'not_mentioned' })
        expect(fs.readFileSync(box.log, 'utf8').split('\n').length).toBe(sshBefore)

        await report.click()
        const preview = page.getByTestId('chat-file-preview')
        await expect(preview).toContainText('REMOTE-NOTE-475', { timeout: 20_000 })
        const shown = await preview.getAttribute('data-path')
        expect(shown?.startsWith(path.join(userDataDir, 'remote-files', 's-t475-remote'))).toBe(true)
        expect(fs.statSync(shown!).mode & 0o777).toBe(0o600)
        expect(fs.statSync(path.dirname(shown!)).mode & 0o777).toBe(0o700)
        if (SHOTS) {
            fs.mkdirSync(SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(SHOTS, 't475-remote-file.png') })
        }
        await preview.locator('button').filter({ has: page.locator('svg.lucide-x') }).first().click()
        await expect(preview).toHaveCount(0)

        await view.locator('.chat-file-link', { hasText: 'docs/key.md' }).first().click()
        await expect(view.locator('[data-remote-file-notice]')).toContainText('protected list', { timeout: 15_000 })
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 't475-protected.png') })
        await expect(preview).toHaveCount(0)
        const copied = fs.readdirSync(path.join(userDataDir, 'remote-files', 's-t475-remote'), { recursive: true }).map(String)
        expect(copied.some((name) => name.includes('id_rsa') || name.includes('key.md'))).toBe(false)
        for (const file of copied) {
            const full = path.join(userDataDir, 'remote-files', 's-t475-remote', file)
            if (fs.statSync(full).isFile()) expect(fs.readFileSync(full, 'utf8')).not.toContain('FAKE-KEY-475')
        }
    })
})
