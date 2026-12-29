import { expect, test, type Locator } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { PluginRecord } from '../../src/shared/plugins'
import { entry, withMacs, type TestMac } from './fixtures/group-macs'
import { resizeMainWindow } from './helpers'

const repo = 'example/desk-tools'
const branch = 'feature/tools'
const manifest = 'climanager-plugin.json'
const calendar = 'plugins/calendar'
const notes = 'plugins/notes'
const link = (ref: string, folder: string) => `https://github.com/${repo}/tree/${ref}/${folder}`
const sourceOf = (mac: TestMac) => (mac.config().plugins.list as PluginRecord[]).map(({ id, source }) => ({ id, source }))

function makeRepository(base: string) {
    const cwd = path.join(base, repo)
    const git = (...args: string[]) => execFileSync('git', [
        '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Tester', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args
    ], { cwd, encoding: 'utf8' }).trim()
    const write = (file: string, text: string) => fs.writeFileSync(path.join(cwd, file), text)
    const commit = (message: string) => {
        git('add', '-A')
        git('commit', '-qm', message)
        return git('rev-parse', 'HEAD')
    }
    const pin = (folder: string, revision: string) => ({
        id: path.basename(folder),
        source: { kind: 'github', repo, commit: revision, subdir: folder, tree: git('rev-parse', `${revision}:${folder}`) }
    })
    for (const folder of [calendar, notes]) fs.mkdirSync(path.join(cwd, folder), { recursive: true })
    git('init', '-q', '-b', 'main')
    write(manifest, JSON.stringify({ id: 'collection', name: 'Collection', version: '1.0.0', network: ['https://example.invalid'] }))
    write('plugins/common.cjs', 'module.exports = {}\n')
    const calendarManifest = JSON.stringify({ id: 'calendar', name: 'Calendar', version: '1.0.0', server: 'calendar.cjs' })
    const calendarServer = "console.error('Calendar started')\nprocess.stdin.resume()\n"
    write(`${calendar}/${manifest}`, calendarManifest)
    write(`${calendar}/calendar.cjs`, calendarServer)
    write(`${notes}/${manifest}`, JSON.stringify({ id: 'notes', name: 'Notes', version: '1.0.0', server: 'notes.cjs' }))
    write(`${notes}/notes.cjs`, `try {
    require('../common.cjs')
} catch (error) {
    console.error(error.code)
    process.exit(1)
}
process.stdin.resume()
`)
    const first = commit('Add Calendar and Notes')
    git('branch', branch)
    const advance = () => {
        write('README.md', 'Collection changes')
        write(`${notes}/notes.cjs`, "console.error('Notes started')\nprocess.stdin.resume()\n")
        const next = commit('Keep Notes self-contained')
        git('branch', '-f', branch, next)
        return next
    }
    return { first, advance, pin, bytes: Buffer.byteLength(calendarManifest + calendarServer) }
}

async function shot(mac: TestMac, name: string, focus?: Locator): Promise<void> {
    const shots = process.env.PLUGIN_SUBFOLDER_SHOTS
    if (!shots) return
    const { app, page } = mac.ctx
    await expect(page.getByTestId('plugin-settings')).toBeVisible()
    for (const width of [900, 1200]) {
        await resizeMainWindow(app, width, 800)
        await page.waitForFunction(w => innerWidth === w, width)
        if (focus) await focus.evaluate(el => el.scrollIntoView({ block: 'center' }))
        await page.waitForTimeout(250)
        await page.screenshot({ path: path.join(shots, `${name}-${width}.png`), scale: 'css', animations: 'disabled' })
    }
}

test('T2057 two Macs install one folder at the approved commit and manage a sibling separately', async () => {
    test.setTimeout(90_000)
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2057-')))
    try {
        const base = path.join(root, 'git.noindex')
        const { first, advance, pin, bytes } = makeRepository(base)
        const env = { CLIMANAGER_TEST_PLUGIN_GIT_BASE: base, CLIMANAGER_TEST_PTY_DAEMON: '0', CLIMANAGER_TEST_REMOTE_BRIDGE: 'exit 3' }
        const config = { plugins: { enabled: true, list: [] } }
        await withMacs({
            Book: { remoteHosts: [entry('Studio')], env, config },
            Studio: { remoteHosts: [entry('Book')], env, config }
        }, async ({ Book, Studio }) => {
            const { page } = Book.ctx
            const dialog = page.getByTestId('plugin-install-dialog')
            const approve = dialog.getByTestId('plugin-install-approve')
            const input = page.getByTestId('plugin-github-spec')
            const fromGithub = page.getByTestId('plugin-install-github')
            const calendarRow = page.locator('[data-plugin-row="calendar"]')
            const notesRow = page.locator('[data-plugin-row="notes"]')
            await page.keyboard.press('Meta+,')
            await page.getByRole('button', { name: 'Remote hosts' }).click()
            await page.getByTestId('mac-group-confirm').click({ timeout: 15_000 })
            await expect.poll(async () => (await Studio.call('GET', '/v1/group')).json.group?.rows.length, { timeout: 15_000 }).toBe(2)
            await page.getByTestId('settings-category-plugins').click()
            await input.fill(link(branch, calendar))
            await expect(page.getByTestId('plugin-github-preview')).toContainText(`${branch}/${calendar}`)
            await shot(Book, 'link')
            await fromGithub.click()
            await expect(dialog.or(page.getByTestId('plugin-install-message'))).toContainText('Install Calendar')
            await expect(dialog).toContainText(calendar)
            await expect(dialog).toContainText(first.slice(0, 12))
            await expect(dialog).toContainText(`2 files · ${bytes} B`)
            const files = dialog.getByTestId('plugin-install-files')
            await expect(files).toContainText('calendar.cjs')
            await expect(files).toContainText(manifest)
            const warnings = dialog.getByTestId('plugin-install-warnings')
            await expect(warnings).toContainText('Runs calendar.cjs')
            await expect(warnings).not.toContainText('example.invalid')
            await dialog.getByLabel('All Macs in group').check()
            await expect(approve).toHaveText('Install on 2 Macs')
            await shot(Book, 'approve')
            for (const mac of [Book, Studio]) expect(sourceOf(mac)).toEqual([])
            const next = advance()
            await approve.click()
            const results = dialog.getByTestId('plugin-install-results')
            await expect(results.getByText('Installed · Running', { exact: true })).toHaveCount(2, { timeout: 15_000 })
            await shot(Book, 'results')
            await dialog.getByTestId('plugin-install-done').click()

            const original = pin(calendar, first)
            for (const mac of [Book, Studio]) {
                expect(sourceOf(mac)).toEqual([original])
                const dir = path.join(mac.ctx.userDataDir, 'plugins', original.id, first)
                expect(fs.readdirSync(dir).sort()).toEqual(['calendar.cjs', manifest])
                await expect.poll(async () => (await mac.call('GET', '/v1/plugins/calendar/log')).json.lines).toContain('Calendar started')
            }
            await expect(calendarRow).toContainText(calendar)
            await expect(calendarRow).toContainText(first.slice(0, 12))
            await calendarRow.getByTestId('plugin-other-macs').click()
            await expect(dialog).toContainText(calendar)
            await expect(dialog).toContainText('Already installed')
            await expect(approve).toBeDisabled()
            await dialog.getByTestId('plugin-install-cancel').click()

            await input.fill(link(first, notes))
            await fromGithub.click()
            await expect(dialog).toContainText('Install Notes')
            await expect(dialog.getByLabel('This Mac only')).toBeChecked()
            await approve.click()
            await expect(dialog).toBeHidden()
            await expect(notesRow.getByTestId('plugin-state')).toHaveText('Stopped', { timeout: 15_000 })
            await expect(notesRow.getByTestId('plugin-log')).toContainText('MODULE_NOT_FOUND')
            await expect(notesRow.getByTestId('plugin-reason')).toContainText('stopped 4 times within a minute')
            expect(sourceOf(Book)).toEqual([original, pin(notes, first)])
            expect(sourceOf(Studio)).toEqual([original])
            await shot(Book, 'stopped', notesRow)

            await calendarRow.getByTestId('plugin-check-update').click()
            await expect(calendarRow).toContainText('Up to date')
            await expect(dialog).toBeHidden()
            await notesRow.getByTestId('plugin-check-update').click()
            await expect(dialog).toContainText('Update Notes')
            await expect(dialog).toContainText(notes)
            await expect(dialog).toContainText(next.slice(0, 12))
            const diff = dialog.getByTestId('plugin-install-diff')
            await expect(diff).toContainText('Notes started')
            await expect(diff).not.toContainText('README.md')
            await shot(Book, 'update')
            await approve.click()
            await expect(dialog).toBeHidden()
            await expect(notesRow).toHaveAttribute('data-state', 'off')
            await notesRow.getByTestId('plugin-toggle').click()
            await expect.poll(async () => (await Book.call('GET', '/v1/plugins/notes/log')).json.lines).toContain('Notes started')
            await expect(notesRow).toContainText(notes)
            await expect(notesRow).toContainText(next.slice(0, 12))
            expect(sourceOf(Book)).toEqual([original, pin(notes, next)])
            await shot(Book, 'installed', notesRow)
            const remove = notesRow.getByTestId('plugin-remove')
            await remove.click()
            await expect(remove).toHaveAttribute('data-state', 'confirm')
            await remove.click()
            await expect(notesRow).toHaveCount(0)
            await expect(calendarRow).toHaveAttribute('data-state', 'running')
            for (const mac of [Book, Studio]) expect(sourceOf(mac)).toEqual([original])
            expect(fs.existsSync(path.join(Book.ctx.userDataDir, 'plugins', 'notes'))).toBe(false)
        })
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})
