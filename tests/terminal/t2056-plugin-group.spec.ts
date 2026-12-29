import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { entry, withMacs, type TestMac } from './fixtures/group-macs'
import { REPO_ROOT, resizeMainWindow } from './helpers'

const repo = 'example/hello-todos'
const id = 'hello-todos'
const fixture = path.join(REPO_ROOT, 'tests/fixtures/plugins', id)
const route = '/v1/plugins/install'

async function shot(mac: TestMac, name: string): Promise<void> {
    const shots = process.env.PLUGIN_GROUP_SHOTS
    if (!shots) return
    const { app, page } = mac.ctx
    for (const width of [900, 1200]) {
        await resizeMainWindow(app, width, 800)
        await page.waitForFunction(w => innerWidth === w, width)
        await page.waitForTimeout(250)
        await page.screenshot({ path: path.join(shots, `${name}-${width}.png`), scale: 'css', animations: 'disabled' })
    }
}

async function withPlugin(run: (book: TestMac, studio: TestMac, commit: string, advance: () => void, folder: string) => Promise<void>): Promise<void> {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2056-')))
    const base = path.join(root, 'git.noindex')
    const source = path.join(base, repo)
    const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Tester', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: source, encoding: 'utf8' }).trim()
    try {
        fs.cpSync(fixture, source, { recursive: true })
        git('init', '-q', '-b', 'main')
        git('add', '-A')
        git('commit', '-qm', 'Initial version')
        const commit = git('rev-parse', 'HEAD')
        const advance = () => {
            fs.writeFileSync(path.join(source, 'new-version.txt'), 'Later version')
            git('add', '-A')
            git('commit', '-qm', 'Later version')
            expect(git('rev-parse', 'HEAD')).not.toBe(commit)
        }
        const bin = path.join(root, 'bin.noindex')
        fs.mkdirSync(bin)
        const realGit = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim()
        fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
case "$*" in *" clone "*)
    if [ -f '${source}/hold' ]; then
        touch '${source}/started'
        i=0
        while [ -f '${source}/hold' ] && [ "$i" -lt 200 ]; do i=$((i+1)); sleep 0.1; done
    fi ;;
esac
exec '${realGit}' "$@"
`, { mode: 0o755 })
        const env = { CLIMANAGER_TEST_REMOTE_BRIDGE: 'exit 3', CLIMANAGER_TEST_PTY_DAEMON: '0', CLIMANAGER_TEST_PLUGIN_GIT_BASE: base }
        await withMacs({
            Book: { remoteHosts: [entry('Studio')], env, config: { plugins: { enabled: true, list: [] } } },
            Studio: { remoteHosts: [entry('Book')], env: { ...env, PATH: `${bin}:${process.env.PATH}` }, config: { plugins: { enabled: false, list: [] } } }
        }, ({ Book, Studio }) => run(Book, Studio, commit, advance, source))
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
}

test('T2056 a group change refreshes the choices and later requests wait for Done', async () => {
    await withPlugin(async (book, _studio, commit, advance, folder) => {
        const { app, page } = book.ctx
        const dialog = page.getByTestId('plugin-install-dialog')
        const results = dialog.getByTestId('plugin-install-results')
        const done = dialog.getByTestId('plugin-install-done')
        await app.evaluate(({ ipcMain, BrowserWindow }) => {
            const local = { id: 'book', name: 'Book', local: true, eligible: false, message: '' }
            const studio = { id: 'studio', name: 'Studio', eligible: true, message: '' }
            const desk = { id: 'desk', name: 'Desk', eligible: true, message: '' }
            let rows = [local, studio, desk]
            Object.assign(globalThis, {
                changeGroup: () => {
                    rows = [local, desk]
                    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('plugins-changed')
                }
            })
            ipcMain.removeHandler('plugins-install-macs')
            ipcMain.handle('plugins-install-macs', () => rows)
            const running = { id: 'book', name: 'Book · This Mac', message: 'Installed · Running' }
            ipcMain.removeHandler('plugins-install-check')
            ipcMain.handle('plugins-install-check', (_event, _token, id) => {
                if (id !== local.id) throw Error('Expected a local status read')
                return running
            })
            ipcMain.removeHandler('plugins-approve')
            ipcMain.handle('plugins-approve', (event, token, choices) => new Promise(resolve => {
                const other = { id: 'desk', name: 'Desk', message: 'Installing…' }
                Object.assign(globalThis, {
                    stopHere: () => {
                        running.message = 'Installed · Stopped — server repeatedly exited'
                        event.sender.send('plugins-changed')
                    },
                    submitted: choices.map((choice: { id: string }) => choice.id),
                    progress: () => event.sender.send('plugins-install-progress', { token, results: [running, other] }),
                    finish: () => resolve({ status: 'ok', results: [running, { ...other, message: 'Could not clone — Repository not found' }] })
                })
            }))
        })
        const ask = async (body: object) => expect((await book.call('POST', route, body)).status).toBe(202)
        await ask({ folder })
        await expect(dialog.getByTestId('plugin-install-warnings')).toContainText('Used where it is')
        await ask({ repo })
        await dialog.getByLabel('Choose Macs').check()
        await dialog.getByLabel('Studio', { exact: true }).check()
        const desk = dialog.getByLabel('Desk', { exact: true })
        await desk.check()
        await app.evaluate(() => (globalThis as any).changeGroup())
        await expect(dialog.getByTestId('plugin-install-removed')).toContainText('Studio')
        await expect(desk).toBeChecked()
        await shot(book, 'group-changed')
        await dialog.getByTestId('plugin-install-approve').click()
        await expect.poll(() => app.evaluate(() => (globalThis as any).submitted)).toEqual(['desk'])
        await ask({ folder })
        await app.evaluate(() => (globalThis as any).progress())
        await expect(results).toContainText('Installing…')
        await expect(results).toContainText('Installed · Running')
        await expect(done).toBeEnabled()
        await shot(book, 'installing')
        await app.evaluate(() => (globalThis as any).finish())
        await expect(results).toContainText('Could not clone')
        advance()
        await ask({ repo })
        await shot(book, 'partial-failure')
        await app.evaluate(() => (globalThis as any).stopHere())
        await expect(results).toContainText('Installed · Stopped — server repeatedly exited')
        await expect(results).toContainText('Could not clone')
        await done.click()
        await expect(dialog.getByLabel('This Mac only')).toBeChecked()
        await expect(dialog).not.toContainText(commit.slice(0, 12))
        await expect(dialog.getByTestId('plugin-install-files')).toContainText('new-version.txt')
        await dialog.getByTestId('plugin-install-cancel').click()
    })
})

test('T2056 only the person in the install window chooses Macs', async () => {
    await withPlugin(async (book, studio) => {
        const dialog = book.ctx.page.getByTestId('plugin-install-dialog')
        const args = { repo, macs: ['Studio'] }
        expect((await book.call('POST', route, args)).status).toBe(400)
        expect((await book.call('POST', route + '?macs=group', { repo })).status).toBe(400)
        const mcp = await book.call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'plugin_install', arguments: args } })
        expect(mcp.status).toBe(200)
        expect(mcp.json.result.isError).toBe(true)
        await expect(dialog).toHaveCount(0)
        const client = await book.call('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
            name: 'plugin_install', arguments: { repo, wait_for_previous: true, wait_for_previous_tools: false, _meta: {} }
        } })
        expect(client.status).toBe(200)
        await expect(dialog).toBeVisible()
        await dialog.getByTestId('plugin-install-cancel').click()
        for (const mac of [book, studio]) expect(mac.config().plugins.list).toEqual([])
    })
})

test('T2056 two Macs install a GitHub plugin, then one uses the same pin again', async () => {
    test.setTimeout(90_000)
    await withPlugin(async (book, studio, commit, advance, folder) => {
        const { page, userDataDir } = book.ctx
        const dialog = page.getByTestId('plugin-install-dialog')
        const approve = dialog.getByTestId('plugin-install-approve')
        const cancel = async () => {
            await dialog.getByTestId('plugin-install-cancel').click()
            await expect(dialog).toBeHidden()
        }
        const local = dialog.getByLabel('This Mac only')
        const choose = dialog.getByLabel('Choose Macs')
        const all = dialog.getByLabel('All Macs in group')
        const remote = dialog.getByRole('checkbox', { name: 'Studio', exact: true })
        const enable = dialog.getByRole('checkbox', { name: /Turn on plugins on Studio too/ })
        const results = dialog.getByTestId('plugin-install-results')
        const row = page.locator('[data-plugin-row="hello-todos"]')
        const other = row.getByTestId('plugin-other-macs')
        const reconnect = async () => {
            studio.unreachable(false)
            await expect.poll(() => page.evaluate(async () => (await window.api.retryHostCatalog()).hosts.find(host => host.name === 'Studio')?.unreachable), { timeout: 15_000 }).toBe(false)
        }
        const preview = async () => {
            await page.getByTestId('plugin-github-spec').fill(repo)
            await page.getByTestId('plugin-install-github').click()
            await expect(dialog).toContainText(commit.slice(0, 12))
        }
        await page.keyboard.press('Meta+,')
        await page.getByTestId('settings-category-plugins').click()
        await preview()
        await expect(dialog).not.toContainText('On which Macs')
        await expect(approve).toHaveText('Install')
        await shot(book, 'no-group')
        await cancel()

        await page.getByRole('button', { name: 'Remote hosts' }).click()
        await page.getByTestId('mac-group-confirm').click({ timeout: 15_000 })
        await expect.poll(async () => (await studio.call('GET', '/v1/group')).json.group?.rows.length, { timeout: 15_000 }).toBe(2)
        await page.getByTestId('settings-category-plugins').click()
        expect((await book.call('POST', route, { repo })).status).toBe(202)
        await expect(dialog.getByTestId('plugin-install-asked-by-agent')).toBeVisible()
        await expect(local).toBeChecked()
        await cancel()
        expect((await book.call('POST', route, { folder })).status).toBe(202)
        await expect(dialog).toContainText('A plugin used from a folder cannot be installed on other Macs')
        await expect(choose).toHaveCount(0)
        await shot(book, 'folder')
        await cancel()

        studio.unreachable(true)
        await preview()
        await all.check()
        await expect(remote).toBeDisabled()
        await expect(dialog).toContainText('Not answering — not installed')
        await expect(approve).toHaveText('Install on 1 Mac')
        await shot(book, 'all')
        await cancel()
        await reconnect()

        await preview()
        await expect(local).toBeChecked()
        await shot(book, 'this-mac')
        await all.check()
        await expect(approve).toHaveText('Install on 2 Macs')
        const blocked = path.join(userDataDir, 'plugins', id)
        fs.mkdirSync(path.dirname(blocked), { recursive: true })
        fs.writeFileSync(blocked, '')
        await approve.click()
        await expect(dialog).toContainText('Could not copy')
        await cancel()
        fs.unlinkSync(blocked)
        for (const mac of [book, studio]) expect(mac.config().plugins.list).toEqual([])

        await preview()
        await choose.check()
        await remote.check()
        await expect(enable).not.toBeChecked()
        await expect(approve).toHaveText('Install on 2 Macs')
        await shot(book, 'choose')
        await approve.click()
        await expect(results).toContainText('Installed · Plugins are off there', { timeout: 15_000 })
        await expect(results).toContainText('Installed · Running')
        await shot(book, 'results')
        const pin = { id, source: { kind: 'github', repo, commit } }
        for (const mac of [book, studio]) expect(mac.config().plugins.list).toMatchObject([pin])
        expect(studio.config().plugins.enabled).toBe(false)
        await dialog.getByTestId('plugin-install-done').click()
        await expect(row).toHaveAttribute('data-state', 'running')
        await other.scrollIntoViewIfNeeded()
        await shot(book, 'installed')
        await other.click()
        await expect(dialog).toContainText('Already installed')
        await expect(approve).toBeDisabled()
        await cancel()

        expect(await studio.ctx.page.evaluate(id => window.api.removePlugin(id), id)).toEqual({ status: 'ok' })
        const localData = path.join(userDataDir, 'plugin-data', id, 'local.txt')
        fs.writeFileSync(localData, 'Only here')
        advance()
        studio.unreachable(true)
        await other.click()
        await expect(dialog).toContainText('Not answering — not installed')
        await expect(remote).toBeDisabled()
        await expect(approve).toBeDisabled()
        await shot(book, 'offline')
        await cancel()
        await reconnect()
        expect(studio.config().plugins.list).toEqual([])

        await other.click()
        await remote.check()
        await expect(enable).not.toBeChecked()
        await enable.check()
        await shot(book, 'other-macs')
        const hold = path.join(folder, 'hold')
        fs.writeFileSync(hold, '')
        try {
            await approve.click()
            await expect.poll(() => fs.existsSync(path.join(folder, 'started')), { timeout: 15_000 }).toBe(true)
            await expect(results).toContainText('Installing…')
            await shot(book, 'can-close')
            await dialog.getByTestId('plugin-install-done').click()
            await expect(dialog).toBeHidden()
            await other.click()
            await expect(dialog).toContainText('Installing…')
            await expect(approve).toBeDisabled()
            await cancel()
            book.unreachable(true)
            await expect.poll(() => studio.ctx.page.evaluate(async () => (await window.api.retryHostCatalog()).hosts.find(host => host.name === 'Book')?.unreachable), { timeout: 15_000 }).toBe(true)
        } finally {
            fs.unlinkSync(hold)
        }
        await expect.poll(() => studio.config().plugins.list.length, { timeout: 15_000 }).toBe(1)
        expect(studio.config().plugins).toMatchObject({ enabled: true, list: [pin] })
        expect(book.config().plugins.list).toMatchObject([pin])
        const received = path.join(studio.ctx.userDataDir, 'plugins', id, commit)
        expect(fs.existsSync(path.join(received, 'server.js'))).toBe(true)
        expect(fs.existsSync(path.join(received, 'new-version.txt'))).toBe(false)
        expect(fs.existsSync(path.join(studio.ctx.userDataDir, 'plugin-data', id, 'local.txt'))).toBe(false)
        await expect.poll(async () => (await studio.call('GET', '/v1/plugins/hello-todos/log')).json.lines).toContain('hello-todos server started')
        await page.evaluate(async () => { await window.api.setControlApi({ enabled: false, port: 0, aiFolderName: 'AI Work' }) })
        await other.click()
        await expect(dialog).toContainText('Turn on the Control API on this Mac')
        await expect(dialog).not.toContainText('Not answering')
        await shot(book, 'api-off')
        await cancel()
    })
})
