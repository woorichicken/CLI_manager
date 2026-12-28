import { _electron as electron, expect, test } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { APP_ROOT, closeApp, launchAppWithWorkspaces, termText } from './helpers'
import { git, newRepo, newRoot } from './fixtures/git-shapes'

const isolated = (root: string) => ({
    HOME: root, ZDOTDIR: root, CLIMANAGER_HOME: path.join(root, 'manager'), CODEX_HOME: path.join(root, 'codex'),
    CLAUDE_CONFIG_DIR: path.join(root, 'claude'), PATH: `${root}:${process.env.PATH}:/usr/local/bin`,
    CLIMANAGER_TEST_FOLDER_TIMEOUT_MS: '4000', CLIMANAGER_TEST_FOLDER_KILL_MS: '4500', CLIMANAGER_TEST_FOLDER_RETRY_MS: '3000'
})

function blockingGit(root: string, blocked: string, command: string) {
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    const log = path.join(root, 'blocked')
    const release = path.join(root, 'release')
    fs.writeFileSync(log, '')
    fs.writeFileSync(path.join(root, 'git'), `#!/bin/sh
dir="$PWD"
cmd="$1"
if [ "$1" = "-C" ]; then dir="$2"; cmd="$3"; fi
if [ "$dir" = "${blocked}" ] && [ "$cmd" = "${command}" ]; then
    echo $$ >> "${log}"
    if [ ! -e "${release}" ]; then
        if [ "$cmd" = worktree ]; then echo "worktree $dir"; fi
        exec "${process.execPath}" -e 'setInterval(() => { if (process.ppid === 1) process.exit() }, 250)'
    fi
fi
exec "${real}" "$@"
`, { mode: 0o755 })
    return {
        starts: () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(Number),
        release: () => fs.writeFileSync(release, '')
    }
}

function alive(pid: number): boolean {
    try { process.kill(pid, 0); return true } catch { return false }
}

for (const command of ['rev-parse', 'worktree']) {
    test(`the same shell takes API input while git ${command} is stuck, and the scan recovers`, async () => {
        const root = newRoot()
        const slow = newRepo(path.join(root, 'slow'))
        const fast = newRepo(path.join(root, 'fast'))
        const env = isolated(root)
        const saved = path.join(root, 'saved')
        git(slow, 'worktree', 'add', '-q', '-b', 'saved', saved)
        const first = await launchAppWithWorkspaces([
            { id: 'slow', name: 'Slow project', path: slow, sessions: [] },
            { id: 'saved', name: 'Stored tree', path: saved, parentWorkspaceId: 'slow', branchName: 'saved', sessions: [] },
            { id: 'fast', name: 'Fast project', path: fast, sessions: [{ id: 'shell', name: 'Live', initialCommand: 'echo ORIGINAL-$$' }] }
        ], { settings: { showHomeWorkspace: false, showWorktrees: true, keepSessionsAcrossRestarts: true, controlApi: { enabled: true, port: 0 } }, env })
        const userData = first.userDataDir
        const list = () => JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8')).workspaces.map((w: { name: string }) => w.name)
        try {
            await expect.poll(() => termText(first.page, 'shell')).toMatch(/ORIGINAL-\d+/)
            const pid = (await termText(first.page, 'shell')).match(/ORIGINAL-(\d+)/)![1]
            const child = first.app.process()
            const gone = new Promise(resolve => child.once('exit', resolve))
            child.kill('SIGKILL')
            await gone
            git(slow, 'worktree', 'remove', saved)
            git(fast, 'worktree', 'add', '-q', '-b', 'found', path.join(root, 'found'))
            const blocked = blockingGit(root, slow, command)
            const app = await electron.launch({
                args: [path.join(APP_ROOT, 'out/main/index.js')],
                env: { ...process.env, ...env, CLIMANGER_TEST_USERDATA: userData, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1' }
            })
            try {
                const page = await app.firstWindow()
                await expect.poll(blocked.starts).toHaveLength(1)
                await expect(page.locator('[data-session-item="shell"]')).toBeVisible({ timeout: 3000 })
                await expect(page.locator('[data-busy-overlay]')).toHaveCount(0)
                await expect.poll(() => termText(page, 'shell')).toContain(`ORIGINAL-${pid}`)
                const discovery = JSON.parse(fs.readFileSync(path.join(env.CLIMANAGER_HOME, 'control-api.json'), 'utf8'))
                expect(discovery.pid).toBe(app.process().pid)
                const sent = await fetch(discovery.url + '/v1/sessions/shell/input', {
                    method: 'POST', headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ text: 'echo REATTACHED-$$' })
                })
                expect(sent.status).toBe(200)
                await expect.poll(() => termText(page, 'shell')).toContain(`REATTACHED-${pid}`)
                expect(alive(blocked.starts()[0])).toBe(true)
                await expect(page.getByRole('status').filter({ hasText: /slow/i }).first()).toBeVisible({ timeout: 6500 })
                if (process.env.T1780_SHOTS) await page.screenshot({ path: path.join(process.env.T1780_SHOTS, `${command}.png`) })
                await expect.poll(() => alive(blocked.starts()[0])).toBe(false)
                expect(list()).not.toContain('found')
                expect(list()).toContain('Stored tree')
                const reloads = await Promise.all(Array.from({ length: 4 }, () => page.evaluate(() => window.api.syncWorktreeWorkspaces())))
                expect(reloads.every(result => !result.success)).toBe(true)
                expect(list()).toContain('found')
                await expect(page.getByText('found', { exact: true }).first()).toBeVisible()
                expect(blocked.starts()).toHaveLength(1)
                blocked.release()
                await expect.poll(list, { timeout: 8000 }).not.toContain('Stored tree')
                await expect(page.getByText('Stored tree', { exact: true })).toHaveCount(0)
                expect(blocked.starts()).toHaveLength(2)
                expect((await termText(page, 'shell')).match(/ORIGINAL-\d+/g)).toHaveLength(1)
            } finally {
                await app.close()
            }
        } finally {
            await closeApp(first)
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
        }
    })
}

test('a blocked branch keeps its name while the other folder updates, then retries without a click', async () => {
    const root = newRoot()
    const slow = newRepo(path.join(root, 'slow'))
    const fast = newRepo(path.join(root, 'fast'))
    const blocked = blockingGit(root, slow, 'branch')
    const ctx = await launchAppWithWorkspaces([
        { id: 'slow', name: 'Slow project', path: slow, sessions: [] },
        { id: 'fast', name: 'Fast project', path: fast, sessions: [] }
    ], { noTerminals: true, settings: { showWorktrees: false, showHomeWorkspace: false }, env: isolated(root) })
    try {
        const branch = (id: string) => ctx.page.locator(`[data-workspace-item="${id}"] .lucide-git-branch + span`).first()
        await expect(branch('slow')).toHaveText('main')
        git(slow, 'tag', 'release')
        git(slow, 'checkout', '-q', '--detach', 'release')
        git(fast, 'switch', '-qc', 'next')
        const trigger = () => ctx.app.evaluate(({ BrowserWindow }, cwd) => {
            BrowserWindow.getAllWindows()[0].webContents.send('control-api-session', {
                type: 'updated', workspaceId: 'fast', session: { id: 'changed', name: 'Change', cwd, type: 'regular' }
            })
        }, fast)
        await trigger()
        await expect.poll(blocked.starts).toHaveLength(1)
        await expect(branch('fast')).toHaveText('next', { timeout: 6500 })
        await expect(branch('slow')).toHaveText('main')
        await expect.poll(() => alive(blocked.starts()[0])).toBe(false)
        for (let i = 0; i < 4; i++) await trigger()
        expect(blocked.starts()).toHaveLength(1)
        blocked.release()
        await expect(branch('slow')).toHaveText('release', { timeout: 8000 })
        expect(blocked.starts()).toHaveLength(2)
    } finally {
        await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
})

test('the sidebar resolves linked bot workspaces and checks a missing custom home after loading', async () => {
    const root = newRoot()
    const env = isolated(root)
    const bot = path.join(env.CLIMANAGER_HOME, 'bots', 'keeper')
    const link = path.join(root, 'alias')
    fs.mkdirSync(bot, { recursive: true })
    fs.writeFileSync(path.join(bot, 'SOUL.md'), 'Keeper\n')
    fs.symlinkSync(bot, link, 'dir')
    const ctx = await launchAppWithWorkspaces([
        { id: 'ordinary', name: 'Ordinary', path: root, sessions: [] },
        { id: 'linked', name: 'Linked', path: link, sessions: [] }
    ], { noTerminals: true, settings: { showWorktrees: false, showHomeWorkspace: true, homeWorkspacePath: path.join(root, 'missing') }, env })
    try {
        const paths = await ctx.page.evaluate(async () => (await window.api.listBots()).bots[0].homeWorkspacePaths)
        expect(paths).toEqual([link])
        await expect.poll(() => ctx.page.evaluate(async () => (await window.api.getWorkspaces(true)).find(w => w.isHome)?.path)).toBe(root)
    } finally {
        await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
})
