import { expect, test } from '@playwright/test'
import { execFileSync } from 'child_process'
import { randomUUID } from 'crypto'
import { endChoice, endSessionPrompt } from '../../src/renderer/src/utils/endSessionPrompt'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, REPO_ROOT, type LaunchResult } from './helpers'
import { sentProjectHost } from './fixtures/sent-project-host'
import { sandbox } from './fixtures/fake-ssh-host'
import { controlApi } from './fixtures/control-api'
import { openComponentPage } from './fixtures/component-page'
import { shQuote } from '../../src/shared/remoteSession'

test('T2055 New session sends only the selected commit to the folder shown for a new ssh session', async () => {
    const box = sandbox()
    let ctx: LaunchResult | undefined
    try {
        const project = join(box.root, 'Project')
        const plain = join(box.root, 'Notes')
        const home = join(box.root, 'local')
        for (const folder of [project, plain, home]) mkdirSync(folder)
        const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } }).trim()
        git('init', '-q')
        writeFileSync(join(project, 'readme'), 'first')
        writeFileSync(join(project, '.env'), 'never show this content')
        git('add', '-f', 'readme', '.env')
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'First')
        const commit = git('rev-parse', 'HEAD')
        writeFileSync(join(project, 'readme'), 'second')
        writeFileSync(join(project, 'draft'), 'local')
        const oversized = join(box.root, 'Large')
        mkdirSync(oversized)
        const largeGit = (...args: string[]) => execFileSync('git', args, { cwd: oversized, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } }).trim()
        largeGit('init', '-q')
        writeFileSync(join(oversized, 'large'), Buffer.alloc(1024 * 1024))
        const oid = largeGit('hash-object', '-w', 'large')
        largeGit('update-index', '--add', ...Array.from({ length: 129 }, (_, i) => ['--cacheinfo', '100644', oid, String(i)]).flat())
        largeGit('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Large tree')
        const tmux = join(box.home, '.fake-tmux', 'default')
        mkdirSync(tmux, { recursive: true })
        writeFileSync(join(tmux, 'existing'), String(process.pid))
        const ssh = join(box.bin, 'ssh')
        const command = 'echo success'
        ctx = await launchAppWithWorkspaces([
            { id: 'project', name: 'Project', path: project, sessions: [] },
            { id: 'large', name: 'Large', path: oversized, sessions: [] },
            { id: 'notes', name: 'Notes', path: plain, sessions: [] }
        ], {
            noTerminals: true,
            settings: { showHomeWorkspace: false },
            env: { HOME: home, CLIMANAGER_HOME: join(home, '.climanager'), CLIMANAGER_TEST_SSH: ssh, CLIMANAGER_TEST_REMOTE_BRIDGE: 'exit 1' },
            customTemplates: [{ id: 'tests', name: 'Unit tests', icon: 'terminal', description: '', command }],
            config: { remoteHosts: [
                { id: 'linux', name: 'Linux', target: 'test-linux', enabled: true, createdAt: 1, defaultCwd: '~/src' },
                { id: 'other', name: 'Other', target: 'test-other', enabled: true, createdAt: 2 },
                { id: 'daemon', name: 'Mac', target: 'test-mac', runsCliManager: true, enabled: true, createdAt: 3 }
            ] }
        })
        const { page, userDataDir } = ctx
        await chooseSidebarView(page, 'list')
        await page.getByTestId('all-sessions-new-session').click()
        const dialog = page.getByRole('dialog', { name: 'New session' })
        const host = dialog.locator('[data-new-session-host]')
        const session = dialog.locator('[data-new-session-attach]')
        const cwd = dialog.locator('[data-new-session-remote-cwd]')
        const send = dialog.getByRole('switch', { name: "Send this project's code" })
        const pick = async (id: string) => {
            await dialog.locator('[data-related-new-workspace]').click()
            await dialog.locator(`[data-project-option="${id}"]`).click()
        }
        const shots = process.env.T2055_SHOTS
        const capture = async (label: string) => {
            if (!shots) return
            mkdirSync(shots, { recursive: true })
            for (const width of [1200, 900]) {
                await page.setViewportSize({ width, height: 800 })
                await page.screenshot({ path: join(shots, `${label}-dialog-${width}.png`) })
            }
        }
        await pick('project')
        await expect(send).toHaveCount(0)
        await host.selectOption('linux')
        await expect(session).toHaveAttribute('data-state', 'ready')
        await dialog.locator('[data-related-new-template]').selectOption('tests')
        if (process.env.T2055_LABEL === 'before') await capture('before')
        await expect(send).not.toBeChecked()
        await expect(dialog).toContainText(`Commit ${commit.slice(0, 7)} · 2 uncommitted files excluded`)
        await expect(dialog).toContainText('Only committed files are sent.')
        await expect(dialog).toContainText('Excluded: .env')
        await expect(dialog).not.toContainText('never show this content')
        await send.click()
        await expect(cwd).toHaveAttribute('readonly', '')
        await expect(dialog).toContainText('No Git history is sent. The folder stays on Linux after the session ends.')
        await capture('after')
        await send.click()
        await expect(cwd).toHaveValue('~/src')
        await expect(cwd).toBeEditable()
        await send.click()
        await session.selectOption('default:existing')
        await expect(send).toHaveCount(0)
        await session.selectOption('')
        await expect(send).not.toBeChecked()
        await send.click()
        await host.selectOption('other')
        await expect(send).not.toBeChecked()
        await send.click()
        await host.selectOption('daemon')
        await expect(session).toHaveAttribute('data-state', 'ready')
        await expect(send).toHaveCount(0)
        await host.selectOption('linux')
        await send.click()
        await pick('large')
        await expect(send).toBeDisabled()
        await expect(dialog).toContainText(/129 MiB.*128 MiB/)
        await capture('limit')
        await pick('notes')
        await expect(send).toHaveCount(0)
        await expect(cwd).toBeEditable()
        await pick('project')
        await expect(send).not.toBeChecked()
        await send.click()
        const folder = await cwd.inputValue()
        expect(folder).toMatch(/^~\/\.climanager\/work\/[0-9a-f-]{36}\/project$/)
        git('add', 'readme')
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Second')
        const create = dialog.locator('[data-related-new-create]')
        await create.click()
        await expect(dialog.locator('[data-new-session-error]')).toContainText('The project commit changed.')
        expect(existsSync(join(box.home, folder.slice(2)))).toBe(false)
        const head = git('rev-parse', 'HEAD')
        await expect(send).not.toBeChecked()
        await expect(dialog).toContainText('Commit changed to ' + head.slice(0, 7))
        await expect(cwd).toHaveValue('~/src')
        const checkLocked = async () => {
            await expect(create).toHaveText('Create')
            await expect(create).toBeDisabled()
            await create.evaluate(button => (button as HTMLButtonElement).click())
            await cwd.press('Enter')
            await dialog.getByLabel('Name', { exact: true }).press('Enter')
            await expect(dialog).toBeVisible()
            await expect(create).toBeDisabled()
        }
        await capture('changed')
        await checkLocked()
        await send.click()
        await expect(create).toBeEnabled()
        await send.click()
        await expect(create).toBeEnabled()

        // The transfer failed after validation. The old folder and the change both matter.
        await send.click()
        const original = readFileSync(ssh, 'utf8')
        const interrupted = await cwd.inputValue()
        writeFileSync(ssh, original.replace('log=', `case "$*" in *gzip.GzipFile*) git -C ${shQuote(project)} update-ref HEAD ${commit}; exit 1 ;; esac\nlog=`))
        await create.click()
        await expect(dialog.getByRole('alert')).toContainText(interrupted)
        await expect(dialog).toContainText('Commit changed to ' + commit.slice(0, 7))
        await checkLocked()
        await capture('interrupted')
        writeFileSync(ssh, original)
        await host.selectOption('other')
        await expect(create).toBeEnabled()

        await send.click()
        git('fetch', '-q', oversized, 'HEAD')
        git('update-ref', 'HEAD', 'FETCH_HEAD')
        await create.click()
        await expect(dialog).toContainText(/129 MiB.*128 MiB/)
        await expect(send).toBeDisabled()
        await checkLocked()
        await capture('oversize')
        await pick('notes')
        await expect(create).toBeEnabled()
        git('update-ref', 'HEAD', head)
        await pick('project')
        await host.selectOption('linux')
        await send.click()
        renameSync(join(project, '.git'), join(box.root, 'git-dir'))
        await create.click()
        const reload = dialog.getByRole('button', { name: 'Reload preview' })
        await expect(reload).toBeVisible()
        await expect(send).toHaveCount(0)
        await checkLocked()
        await capture('unavailable')
        renameSync(join(box.root, 'git-dir'), join(project, '.git'))
        await reload.click()
        await expect(send).not.toBeChecked()
        await checkLocked()
        await send.click()
        await expect(create).toBeEnabled()
        const held = join(box.root, 'upload-pid')
        writeFileSync(ssh, original.replace('log=', `case "$*" in *gzip.GzipFile*) echo $$ > ${shQuote(held)}; exec sleep 30 ;; esac\nlog=`))
        await create.click()
        await expect.poll(() => existsSync(held)).toBe(true)
        const pid = Number(readFileSync(held, 'utf8'))
        const cancel = dialog.getByRole('button', { name: 'Cancel' })
        await expect(cancel).toBeEnabled()
        await cancel.click()
        await expect(dialog).toHaveCount(0)
        await expect.poll(() => {
            try { process.kill(pid, 0); return true } catch { return false }
        }).toBe(false)
        expect(JSON.parse(readFileSync(join(userDataDir, 'config.json'), 'utf8')).workspaces
            .find((w: { id: string }) => w.id === 'project').sessions).toEqual([])
        expect(readFileSync(box.log, 'utf8')).not.toContain('tmux-arg new-session')
        writeFileSync(ssh, original)
        await page.getByTestId('all-sessions-new-session').click()
        await pick('project')
        await host.selectOption('linux')
        await dialog.locator('[data-related-new-template]').selectOption('tests')
        await send.click()
        // Leave a partial upload in place. Create must retry in a fresh folder without a toggle.
        const failed = await cwd.inputValue()
        const partial = join(box.home, failed.slice(2))
        mkdirSync(partial, { recursive: true })
        writeFileSync(join(partial, 'readme'), 'partial')
        await create.click()
        await expect(dialog.locator('[data-new-session-error]')).toContainText(failed)
        await expect(cwd).not.toHaveValue(failed)
        await expect(send).toBeChecked()
        await expect(dialog).toContainText('Commit ' + head.slice(0, 7))
        const updated = await cwd.inputValue()
        await create.click()
        await expect(dialog).toHaveCount(0)
        const stored = JSON.parse(readFileSync(join(userDataDir, 'config.json'), 'utf8')).workspaces
        const created = stored.find((w: { id: string }) => w.id === 'project').sessions[0]
        expect(created.remote).toMatchObject({ command, cwd: updated, code: { commit: head, excluded: ['.env'] } })
        expect(readFileSync(join(box.home, updated.slice(2), 'readme'), 'utf8')).toBe('second')
        expect(readFileSync(join(partial, 'readme'), 'utf8')).toBe('partial')
        expect(ctx.pageErrors).toEqual([])
    } finally {
        if (ctx) await closeApp(ctx)
        rmSync(box.root, { recursive: true, force: true })
    }
})

async function openCodePreview() {
    return openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import { NewSessionDialog } from '@r/components/NewSessionDialog'
        window.api = {
            agentCliStatus: async () => ({}),
            listRemoteHosts: async () => [{ id: 'host', name: 'Host', target: 'test-host', enabled: true }],
            onRemoteHostsChanged: () => () => {},
            listRemoteTmuxSessions: async () => ({ sessions: [] }),
            remoteCodePreview: async () => ({
                id: 'preview', commit: 'a'.repeat(40), changes: 0,
                excluded: Array.from({ length: 30 }, (_, i) => 'certificate-' + i + '.pem')
            })
        }
        createRoot(document.getElementById('root')).render(
            <NewSessionDialog defaultWorkspaceId="project" source="all-sessions" overlay="window" allowRemote
                workspaces={[{ id: 'project', name: 'Project', path: '/project' }]}
                templates={[{ id: 'tests', name: 'Tests', command: 'echo success' }]}
                onCancel={() => {}} onCreate={async () => false} note="" />
        )
    `, { appStyles: true })
}

test('T2055 keyboard users can scroll to the last excluded file before sending', async () => {
    const { page, close } = await openCodePreview()
    try {
        await page.getByLabel('Where').selectOption('host')
        const files = page.getByRole('region', { name: 'Excluded files' })
        await expect(files).toHaveText('Excluded: ' + Array.from({ length: 30 }, (_, i) => `certificate-${i}.pem`).join(', '))
        await page.getByRole('switch').press('Shift+Tab')
        await expect(files).toBeFocused()
        await page.keyboard.press('End')
        await expect.poll(() => files.evaluate(el => el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1)).toBe(true)
    } finally {
        await close()
    }
})

test('T2055 only a Run command promises a log, Plain Terminal does not', async () => {
    const { page, close } = await openCodePreview()
    try {
        await page.getByLabel('Where').selectOption('host')
        const more = page.locator('[data-setting-more]')
        await expect(more).toHaveAttribute('title', 'Review the commit before sending.')
        await page.getByLabel('Run', { exact: true }).selectOption('tests')
        await expect(more).toHaveAttribute('title', /private log/)
        await page.getByLabel('Run', { exact: true }).selectOption('plain')
        await expect(more).not.toHaveAttribute('aria-label', /log/)
    } finally {
        await close()
    }
})

test('T2055 closing with the keyboard or ending a group shows the folders that stay and only logs for commands', () => {
    const code = { commit: 'a'.repeat(40), owner: randomUUID(), id: randomUUID(), excluded: [] }
    const child = { name: 'Tests', remote: { host: 'worker', code, command: 'echo success' } }
    const prompt = endSessionPrompt(child.name, [], false, 0, [child])
    expect(prompt?.detail).toContain('stays on the host')
    expect(prompt?.detail).toContain(`~/.climanager/work/${code.id}/project`)
    expect(prompt?.detail).toContain(`~/.climanager/work/${code.id}/run.log`)
    expect(endChoice(prompt!, 0)).toBe('cancel')
    expect(endChoice(prompt!, 1)).toBe('this')

    const shell = { name: 'Shell', remote: { host: 'host', code: { ...code, id: randomUUID() } } }
    const all = endSessionPrompt(shell.name, [child.name], true, 0, [shell, child])
    expect(all?.detail).toContain(`~/.climanager/work/${shell.remote.code.id}/project`)
    expect(all?.detail).not.toContain(`${shell.remote.code.id}/run.log`)
    expect(all?.detail).toContain(`~/.climanager/work/${code.id}/run.log`)
    expect(endChoice(all!, 2)).toBe('all')
})

test('T2055 Run a mock Claude in the sent project, read its reply in Chat and see Finished on exit', async () => {
    test.setTimeout(90_000)
    const box = sentProjectHost()
    let ctx: LaunchResult | undefined
    try {
        const project = join(box.root, 'Project')
        const home = join(box.root, 'local')
        mkdirSync(project)
        mkdirSync(home)
        const git = (...args: string[]) => execFileSync('git', args, { cwd: project, env: { PATH: process.env.PATH, HOME: home } })
        git('init', '-q')
        writeFileSync(join(project, 'readme'), 'committed')
        git('add', 'readme')
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Project')

        // Register a host conversation like T237. Measure the tty from the command itself.
        const conversation = randomUUID()
        const agent = join(box.bin, 'mock-claude')
        writeFileSync(agent, [
            '#!/bin/sh',
            'test "$(cat readme)" = committed || exit 2',
            'stty size > "$HOME/size"',
            `ID=${conversation}`,
            'P="$HOME/.claude/projects/-h-proj"; mkdir -p "$P" "$HOME/.claude/sessions"',
            'printf \'{"pid":%s,"sessionId":"%s"}\' $$ "$ID" > "$HOME/.claude/sessions/$$.json"',
            `exec ${shQuote(process.execPath)} ${shQuote(join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/$ID.jsonl"`,
            ''
        ].join('\n'), { mode: 0o755 })
        ctx = await launchAppWithWorkspaces([{ id: 'project', name: 'Project', path: project, sessions: [] }], {
            noTerminals: true,
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { HOME: home, CLIMANAGER_HOME: home, CLIMANAGER_TEST_SSH: join(box.bin, 'ssh') },
            customTemplates: [{ id: 'mock', name: 'Mock Claude', icon: 'terminal', description: '', command: shQuote(agent) }],
            config: { remoteHosts: [{ id: 'linux', name: 'Linux', target: 'test-linux', enabled: true, createdAt: 1 }] }
        })
        const { page, userDataDir } = ctx
        const api = await controlApi(home)
        await chooseSidebarView(page, 'list')
        await page.getByTestId('all-sessions-new-session').click()
        const dialog = page.getByRole('dialog', { name: 'New session' })
        await dialog.locator('[data-related-new-workspace]').click()
        await dialog.locator('[data-project-option="project"]').click()
        await dialog.locator('[data-new-session-host]').selectOption('linux')
        await dialog.locator('[data-related-new-template]').selectOption('mock')
        await dialog.getByRole('switch', { name: "Send this project's code" }).click()
        await dialog.locator('[data-related-new-create]').click()
        await expect(dialog).toHaveCount(0)

        const session = () => JSON.parse(readFileSync(join(userDataDir, 'config.json'), 'utf8')).workspaces
            .find((w: { id: string }) => w.id === 'project').sessions[0]
        const id: string = session().id
        const output = async () => (await api('GET', `/v1/sessions/${id}/output?mode=tail`)).json.lines.join('\n')
        await expect.poll(output, { timeout: 15_000 }).toContain('Claude Code (mock)')
        expect(readFileSync(join(box.home, 'size'), 'utf8').trim()).toMatch(/^[1-9]\d*\s+[1-9]\d*$/)
        await expect.poll(() => session().remote.conversation, { timeout: 20_000 }).toEqual({ agent: 'claude', id: conversation })
        await page.getByTestId('view-toggle-chat').click()
        const view = page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:visible`)
        const composer = view.getByTestId('chat-composer')
        await composer.fill('hello remote')
        await composer.press('Enter')
        await expect.poll(output, { timeout: 15_000 }).toContain('ANSWER[1]: hello remote')
        await expect(view.getByTestId('chat-answer').filter({ hasText: 'Echo: hello remote' })).toBeVisible({ timeout: 20_000 })

        await page.evaluate(id => window.api.writeTerminal(id, '\x03'), id)
        await expect.poll(output, { timeout: 12_000 }).toMatch(/^Finished · exit 0/m)
        await api('DELETE', `/v1/sessions/${id}`)
        expect(ctx.pageErrors).toEqual([])
    } finally {
        if (ctx) await closeApp(ctx)
        box.stop()
        rmSync(box.root, { recursive: true, force: true })
    }
})
