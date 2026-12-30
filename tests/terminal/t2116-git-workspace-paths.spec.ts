import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeFolder } from './fixtures/remove-folder'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

let temp: string
let repo: string
let app: LaunchResult | undefined

const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], { cwd: repo, encoding: 'utf8' })
const staged = () => git('diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean).sort()
const write = (name: string, text: string) => {
    const file = path.join(repo, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text + '\n')
}

test.beforeEach(() => {
    temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2116-')))
    repo = path.join(temp, 'project')
    fs.mkdirSync(repo)
    git('init', '-q', '-b', 'main')
    git('config', 'core.quotePath', 'true')
    write('report.txt', 'before')
    write('apps/web/report.txt', 'before')
})

test.afterEach(async () => {
    if (app) await closeApp(app)
    app = undefined
    await removeFolder(temp)
})

async function open(folder: string) {
    const editor = path.join(temp, 'editor')
    fs.writeFileSync(editor, '#!/bin/sh\nprintf "%s" "$2" > "$0.path"\n', { mode: 0o755 })
    app = await launchAppWithWorkspaces([{ id: 'w', name: 'T2116', path: folder, sessions: [{ id: 's', name: 'shell' }] }], {
        settings: { defaultEditor: 'custom', customEditorPath: editor },
        env: { HOME: temp, CODEX_HOME: path.join(temp, 'codex'), CLIMANAGER_HOME: path.join(temp, 'clim') }
    })
    const { page } = app
    return { page, editor }
}

for (const nested of [true, false]) {
    test(`T2116 a row picks the same file from the ${nested ? 'subfolder' : 'repository root'}`, async () => {
        const folder = nested ? path.join(repo, 'apps/web') : repo
        const top = 'report.txt'
        const local = 'apps/web/report.txt'
        git('add', '.')
        git('commit', '-qm', 'base')
        write(top, 'root change')
        write(local, 'workspace change')
        const { page, editor } = await open(folder)
        const status = await page.evaluate(dir => window.api.getGitStatus(dir), folder)
        expect(status.modified.sort()).toEqual([top, local].sort())

        await page.evaluate(([dir, file]) => window.api.gitStage(dir, file), [folder, top])
        expect.soft(staged()).toEqual([top])
        await page.evaluate(([dir, file]) => window.api.gitUnstage(dir, file), [folder, top])
        expect(staged()).toEqual([])

        await page.locator('[data-session-item="s"]').click()
        await page.getByTitle('Source Control', { exact: true }).click()
        const row = page.getByText(top, { exact: true })
        await row.click({ button: 'right', timeout: 5000 })
        await page.getByText('Open in Editor', { exact: true }).click()
        await expect.poll(() => fs.existsSync(editor + '.path')).toBe(true)
        expect.soft(fs.readFileSync(editor + '.path', 'utf8')).toBe(path.join(repo, top))

        await page.evaluate(({ dir, files }) => window.api.gitStageFiles(dir, files), { dir: folder, files: status.modified })
        expect(staged()).toEqual(status.modified)
        await page.evaluate(([dir, file]) => window.api.gitUnstage(dir, file), [folder, local])
        expect(staged()).toEqual([top])
        await page.evaluate(dir => window.api.gitUnstageAll(dir), folder)
        expect(staged()).toEqual([])
        await page.evaluate(dir => window.api.gitStageAll(dir), folder)
        expect(staged()).toEqual(nested ? [local] : status.modified)
    })
}

for (const nested of [true, false]) {
    test(`T2116 the X of a renamed file takes back the new name only, opened at the ${nested ? 'subfolder' : 'repository root'}`, async () => {
        git('add', '.')
        git('commit', '-qm', 'base')
        git('mv', 'report.txt', 'apps/web/renamed.txt')
        const { page } = await open(nested ? path.join(repo, 'apps/web') : repo)
        await page.locator('[data-session-item="s"]').click()
        await page.getByTitle('Source Control', { exact: true }).click()
        const row = page.getByText('report.txt → apps/web/renamed.txt', { exact: true })
        await row.hover()
        await row.locator('xpath=../../button').click()
        await expect(row).toHaveCount(0)
        expect(staged(), 'what is staged at the first name is not this row\'s').toEqual(['report.txt'])
    })
}

test('T2116 paths from Git stay literal across status and index changes', async () => {
    const folder = path.join(repo, 'apps/web')
    const names = ['한 글.txt', '*match', 'another-match', ':literal', 'literal', '-file']
    for (const file of names) write(file, 'base')
    write('removed', 'gone')
    write('old name', 'moved')
    git('init', '-q', '-b', 'main', 'module')
    write('module/item', 'first')
    git('-C', 'module', 'add', '.')
    git('-C', 'module', 'commit', '-qm', 'first')
    git('submodule', 'add', '-q', './module', 'module')
    git('add', '.')
    git('commit', '-qm', 'base')
    for (const file of names) write(file, 'changed ' + file)
    write('module/item', 'second')
    git('-C', 'module', 'commit', '-qam', 'second')
    git('mv', 'old name', 'apps/web/new name')
    fs.unlinkSync(path.join(repo, 'removed'))
    write('new dir/a', 'outside')
    write('apps/web/new dir/a', 'inside')
    const { page } = await open(folder)
    const status = await page.evaluate(dir => window.api.getGitStatus(dir), folder)
    expect(status.renamed).toEqual([{ from: 'old name', to: 'apps/web/new name' }])
    expect(status.deleted).toContain('removed')
    expect(status.modified).toEqual(expect.arrayContaining([...names, 'module']))
    expect(status.untracked.sort()).toEqual(['apps/web/new dir/a', 'new dir/a'])

    await page.evaluate(dir => window.api.gitUnstage(dir, 'apps/web/new name'), folder)
    expect(staged()).toEqual(['old name'])
    await page.evaluate(dir => window.api.gitUnstage(dir, 'old name'), folder)
    expect(staged()).toEqual([])
    for (const file of [...names, 'removed', 'module', 'apps/web/new name']) {
        await page.evaluate(args => window.api.gitStage(args.folder, args.file), { folder, file })
        expect(staged()).toEqual([file])
        await page.evaluate(args => window.api.gitUnstage(args.folder, args.file), { folder, file })
        expect(staged()).toEqual([])
    }
    await page.evaluate(({ dir, files }) => window.api.gitStageFiles(dir, files), { dir: folder, files: status.untracked })
    expect(staged()).toEqual(['apps/web/new dir/a', 'new dir/a'])
})
