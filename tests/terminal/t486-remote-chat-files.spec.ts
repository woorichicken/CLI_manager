import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, type LaunchResult, REPO_ROOT } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { shQuote } from '../../src/shared/remoteSession'
import { RemoteFiles, remoteChatPath, tidyHostPath } from '../../src/main/RemoteFiles'

/**
 * T486 — a remote session's Chat opens the files its conversation names (decision 0026, 0018's backlog). The fake ssh
 * host runs a Claude-shaped agent in ~/proj; a message names notes/report.md and docs/key.md (a link to ~/.ssh/id_rsa).
 * The first is copied to userData/remote-files (0600) and shown in the preview; the key stays on the host; a path the
 * conversation never named is refused without asking the host. `T486_SHOTS=<dir>` keeps captures.
 */

const SHOTS = process.env.T486_SHOTS
const CONVERSATION = '4f75e0a1-2b3c-4d5e-8f90-a1b2c3d4e475'

test.describe('T486 unit', () => {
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

test.describe('T486 attaching in a remote chat', () => {
    test('an attached picture is written on the host, 0600 under ~/.climanager/chat-attachments, and its host path answered', async () => {
        const box: Sandbox = sandbox()
        const local = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t486-up-'))
        try {
            const files = new RemoteFiles({
                dir: path.join(local, 'remote-files'),
                controlDir: path.join(local, 'ctl'),
                sshBinary: path.join(box.bin, 'ssh'),
                session: (id) => (id === 'remote-1' ? { host: 'june', cwd: '~/proj' } : null),
                mentioned: async () => new Set()
            })
            const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 255])
            const result = await files.upload('remote-1', '스크린샷 2026-12-21 오전 11.40.06.png'.normalize('NFD'), bytes)
            expect(result.status).toBe('attached')
            const hostPath = result.status === 'attached' ? result.path : ''
            expect(hostPath.startsWith(path.join(box.home, '.climanager', 'chat-attachments') + '/')).toBe(true)
            expect(path.basename(hostPath)).toMatch(/^\d+-[0-9a-f]{8}\.png$/)
            expect([...fs.readFileSync(hostPath)]).toEqual([...bytes])
            expect(fs.statSync(hostPath).mode & 0o777).toBe(0o600)
            expect(fs.statSync(path.dirname(hostPath)).mode & 0o777).toBe(0o700)

            expect((await files.upload('local-1', 'a.png', bytes)).status).toBe('rejected')
            const loginShell = path.join(box.bin, 'fakeshell')
            const honestShell = fs.readFileSync(loginShell, 'utf-8')
            fs.writeFileSync(loginShell, honestShell.replace('shift; exec', 'shift; dd bs=1 count=1 of=/dev/null 2>/dev/null; exec'))
            const eaten = await files.upload('remote-1', 'b.png', bytes)
            expect(eaten).toMatchObject({ status: 'rejected', reason: 'unreadable' })
            expect(fs.readdirSync(path.dirname(hostPath))).toEqual([path.basename(hostPath)])
            fs.writeFileSync(loginShell, honestShell)
            fs.writeFileSync(path.join(box.root, 'fail-hosts'), 'june\n')
            const unreachable = await files.upload('remote-1', 'a.png', bytes)
            expect(unreachable).toMatchObject({ status: 'rejected', reason: 'unreadable' })
        } finally {
            fs.rmSync(local, { recursive: true, force: true })
            fs.rmSync(box.root, { recursive: true, force: true })
        }
    })
})

test.describe('T486 in the app', () => {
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
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t486-ws-'))
        temps.push(folder)
        const proj = path.join(box.home, 'proj')
        fs.mkdirSync(path.join(proj, 'notes'), { recursive: true })
        fs.mkdirSync(path.join(proj, 'docs'), { recursive: true })
        fs.mkdirSync(path.join(box.home, '.ssh'), { recursive: true })
        fs.writeFileSync(path.join(proj, 'notes', 'report.md'), '# Host report\n\nREMOTE-NOTE-475 lives on the host.\n')
        fs.writeFileSync(path.join(proj, 'notes', 'unnamed.md'), 'never named\n')
        fs.writeFileSync(path.join(box.home, '.ssh', 'id_rsa'), 'FAKE-KEY-475\n')
        fs.mkdirSync(path.join(box.home, 'secrets'), { recursive: true })
        fs.writeFileSync(path.join(box.home, 'secrets', 'server.pem'), 'FAKE-KEY-475\n')
        fs.symlinkSync(path.join(box.home, '.ssh', 'id_rsa'), path.join(proj, 'docs', 'key.md'))
        fs.writeFileSync(path.join(proj, 'docs', 'swap.md'), 'SWAP-PLAIN-475\n')
        fs.mkdirSync(path.join(box.home, 'review'), { recursive: true })
        fs.writeFileSync(path.join(box.home, 'review', 'index.html'), '<!doctype html><title>Host review</title><p>REMOTE-HTML-703</p>\n')
        fs.symlinkSync(path.join(box.home, '.ssh', 'id_rsa'), path.join(proj, 'docs', 'key2.md'))
        // the host's realpath/readlink, logged; `swap-after-check` turns docs/swap.md into a link to the key right after
        // the probe checked it (its last realpath is $HOME's); `no-resolve` makes both fail for docs/key2.md
        const swapTrigger = path.join(box.root, 'swap-after-check')
        const noResolve = path.join(box.root, 'no-resolve')
        for (const [tool, real] of [['realpath', '/bin/realpath'], ['readlink', '/usr/bin/readlink']]) {
            fs.writeFileSync(path.join(box.bin, tool), [
                '#!/bin/sh',
                `printf '${tool} %s\\n' "$*" >> ${shQuote(box.log)}`,
                `case "$*" in *key2.md) [ -f ${shQuote(noResolve)} ] && exit 1 ;; esac`,
                `${real} "$@"; code=$?`,
                `if [ ${tool} = realpath ] && [ -f ${shQuote(swapTrigger)} ] && [ "$2" = "$HOME" ]; then`,
                `  rm -f ${shQuote(swapTrigger)} ${shQuote(path.join(proj, 'docs', 'swap.md'))}`,
                `  ln -s ${shQuote(path.join(box.home, '.ssh', 'id_rsa'))} ${shQuote(path.join(proj, 'docs', 'swap.md'))}`,
                'fi',
                'exit $code',
                ''
            ].join('\n'), { mode: 0o755 })
        }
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
            [{ id: 'ws-t486', name: 'T486 project', path: folder, sessions: [{ id: 's-t486-remote', name: 'T486 remote', remote: { host: 'fakehost', cwd: '~/proj', command: agent } }] }],
            { settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_HOME: path.join(box.root, 'climanager') } }
        )
        const { page, userDataDir } = ctx
        const stored = (): any => (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces as Array<{ sessions: any[] }>)
            .flatMap((w) => w.sessions).find((s) => s.id === 's-t486-remote')
        await expect.poll(() => stored()?.remote?.conversation?.id, { timeout: 25_000 }).toBe(CONVERSATION)

        await page.locator('[data-session-item="s-t486-remote"]').first().click()
        await expect(page.getByTestId('view-toggle')).toBeVisible({ timeout: 15_000 })
        await page.getByTestId('view-toggle-chat').click()
        const view = page.locator('[data-testid="chat-view"][data-session-id="s-t486-remote"]:visible')
        await expect(view).toBeVisible()
        await view.getByTestId('chat-composer').fill('please read notes/report.md, docs/key.md, docs/swap.md, docs/key2.md, ~/review/index.html and ~/secrets/server.pem')
        await view.getByTestId('chat-composer').press('Enter')
        const report = view.locator('.chat-file-link', { hasText: 'notes/report.md' }).first()
        await expect(report).toBeVisible({ timeout: 20_000 })

        const unnamed = await page.evaluate(() => window.api.fetchRemoteChatFile('s-t486-remote', 'notes/unnamed.md'))
        expect(unnamed).toMatchObject({ status: 'refused', reason: 'not_mentioned' })
        expect(fs.readFileSync(box.log, 'utf8')).not.toContain('unnamed.md')

        await report.click()
        const preview = page.getByTestId('chat-file-preview')
        await expect(preview).toContainText('REMOTE-NOTE-475', { timeout: 20_000 })
        const shown = await preview.getAttribute('data-path')
        expect(shown?.startsWith(path.join(userDataDir, 'remote-files', 's-t486-remote'))).toBe(true)
        expect(fs.statSync(shown!).mode & 0o777).toBe(0o600)
        expect(fs.statSync(path.dirname(shown!)).mode & 0o777).toBe(0o700)
        if (SHOTS) {
            fs.mkdirSync(SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(SHOTS, 't486-remote-file.png') })
        }
        // a comment on words in it names the host's file, not the copy here
        await page.evaluate(() => window.getSelection()!.selectAllChildren(document.querySelector('[data-testid="file-preview-document"] p')!))
        await preview.getByTestId('file-preview-comment').click()
        await expect(preview).toHaveCount(0)
        await expect(view.getByTestId('chat-comment-card')).toContainText('report.md · Host report')
        expect(await page.evaluate(() => JSON.parse(localStorage.getItem('chat-drafts') ?? '{}')['s-t486-remote'])).toBe('[Comment] On this part of "notes/report.md" (under "Host report"):\n> REMOTE-NOTE-475 lives on the host.\n\n')
        await view.getByTestId('chat-comment-remove').click()

        // a `~/…` path the chat names opens too (T703: the named list dropped every `~/…` link)
        await view.locator('.chat-file-link', { hasText: '~/review/index.html' }).first().click()
        await expect(preview).toHaveAttribute('data-path', /index\.html$/, { timeout: 20_000 })
        await expect(preview.getByTestId('html-doc-frame')).toBeVisible()
        await expect(page.frameLocator('[data-testid="html-doc-frame"]').locator('p')).toHaveText('REMOTE-HTML-703', { timeout: 15_000 })
        await preview.getByRole('button', { name: /^Zoom in/ }).click()
        await expect(preview.getByTestId('html-doc-frame')).toHaveAttribute('data-zoom', '1.1')
        await preview.getByTestId('html-doc-zoom').click()
        await expect(preview.getByTestId('html-doc-frame')).toHaveAttribute('data-zoom', '1')
        const html = await preview.getAttribute('data-path')
        expect(html?.startsWith(path.join(userDataDir, 'remote-files', 's-t486-remote'))).toBe(true)
        expect(html?.endsWith('index.html')).toBe(true)
        expect(fs.readFileSync(html!, 'utf8')).toContain('REMOTE-HTML-703')
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 't486-remote-html.png') })
        await preview.locator('button').filter({ has: page.locator('svg.lucide-x') }).first().click()
        await expect(preview).toHaveCount(0)

        await view.locator('.chat-file-link', { hasText: 'docs/key.md' }).first().click()
        await expect(view.locator('[data-remote-file-notice]')).toContainText('protected list', { timeout: 15_000 })
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 't486-protected.png') })
        await expect(preview).toHaveCount(0)
        const copied = fs.readdirSync(path.join(userDataDir, 'remote-files', 's-t486-remote'), { recursive: true }).map(String)
        expect(copied.some((name) => name.includes('id_rsa') || name.includes('key.md'))).toBe(false)
        const noKeyCopied = (): void => {
            for (const file of fs.readdirSync(path.join(userDataDir, 'remote-files', 's-t486-remote'), { recursive: true }).map(String)) {
                const full = path.join(userDataDir, 'remote-files', 's-t486-remote', file)
                if (fs.statSync(full).isFile()) expect(fs.readFileSync(full, 'utf8')).not.toContain('FAKE-KEY-475')
            }
        }
        noKeyCopied()

        // a key named straight as `~/…` reaches the protected list now that `~/…` paths count as named
        const directKey = await page.evaluate(() => window.api.fetchRemoteChatFile('s-t486-remote', '~/secrets/server.pem'))
        expect(directKey).toMatchObject({ status: 'refused', reason: 'protected' })
        noKeyCopied()

        // a file swapped for a link to the key between the check and the copy is not copied
        fs.writeFileSync(swapTrigger, '')
        const swapped = await page.evaluate(() => window.api.fetchRemoteChatFile('s-t486-remote', 'docs/swap.md'))
        expect(fs.existsSync(swapTrigger)).toBe(false)
        expect(swapped).toMatchObject({ status: 'refused' })
        noKeyCopied()

        // a host that cannot resolve the link does not get its name checked in place of the target
        fs.writeFileSync(noResolve, '')
        const unresolved = await page.evaluate(() => window.api.fetchRemoteChatFile('s-t486-remote', 'docs/key2.md'))
        expect(unresolved).toMatchObject({ status: 'refused', reason: 'unreachable' })
        expect((unresolved as { message: string }).message).toContain('cannot tell where docs/key2.md really points')
        noKeyCopied()

        // the copies go when the session closes
        const discovery = JSON.parse(fs.readFileSync(path.join(box.root, 'climanager', 'control-api.json'), 'utf-8')) as { url: string; token: string }
        const closed = await fetch(`${discovery.url}/v1/sessions/s-t486-remote`, { method: 'DELETE', headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't486' } })
        expect(closed.status).toBe(200)
        await expect.poll(() => fs.existsSync(path.join(userDataDir, 'remote-files', 's-t486-remote')), { timeout: 10_000 }).toBe(false)
    })
})
