import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/** T1141 — in the app: search, Create PR, the diff and the editor take names and text with shell signs as they are. */

const BRANCH = 'release->main'
const ODD_FILE = 'odd `name` $(x).txt'

let ctx: LaunchResult | undefined
let root: string
let folder: string
let said: string

const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], { cwd: folder, encoding: 'utf8' })
const stub = (file: string): void => fs.writeFileSync(file, `#!${process.execPath}\nrequire('fs').appendFileSync(${JSON.stringify(said)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + '\\n')\nconsole.log('https://example.test/pr/1')\n`, { mode: 0o755 })
const heard = (): Array<{ args: string[]; cwd: string }> => (fs.existsSync(said) ? fs.readFileSync(said, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [])

test.beforeEach(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1141-')))
    folder = path.join(root, `it's "one" $(folder)`)
    said = path.join(root, 'said.jsonl')
    const [home, bin] = [path.join(root, 'home'), path.join(root, 'bin')]
    for (const dir of [home, bin, folder]) fs.mkdirSync(dir, { recursive: true })
    for (const name of ['.zprofile', '.zshrc']) fs.writeFileSync(path.join(home, name), `export PATH=${JSON.stringify(bin)}:$PATH\n`)
    stub(path.join(bin, 'gh'))
    stub(path.join(bin, 'fake-editor'))
    fs.writeFileSync(path.join(folder, 'main'), 'the file called main\n')
    fs.writeFileSync(path.join(folder, 'code.ts'), 'const f = (a) => main\ncatch (e)\ncatch e\n')
    fs.writeFileSync(path.join(folder, ODD_FILE), 'one\n')
    git('init', '-q', '-b', 'trunk')
    git('add', '.')
    git('commit', '-qm', 'first')
    git('branch', BRANCH)
    fs.writeFileSync(path.join(folder, ODD_FILE), 'one\ntwo\n')
    git('commit', '-qam', 'second')
    fs.writeFileSync(path.join(folder, `new ${ODD_FILE}`), 'new\n')
    ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'odd', path: folder, sessions: [] }], {
        noTerminals: true,
        env: { HOME: home, SHELL: '/bin/zsh' },
        config: { workspaces: [{ id: 'w', name: 'odd', path: folder, sessions: [], createdAt: 1, branchName: 'trunk', baseBranch: BRANCH }] },
        settings: { defaultEditor: 'custom', customEditorPath: 'fake-editor' }
    })
})
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    fs.rmSync(root, { recursive: true, force: true })
})

test('T1141 search, Create PR, diff and editor leave the folder as it was', async () => {
    const page = ctx!.page
    const before = fs.readdirSync(folder)

    const found = await page.evaluate((dir) => window.api.searchContent(dir, '=> main'), folder)
    expect(found.results.map((row) => `${path.basename(row.relativePath)}:${row.line}`)).toEqual(['code.ts:1'])
    expect(found.method).toBe('ripgrep (bundled)')

    const piece = await page.evaluate((dir) => window.api.searchContent(dir, 'catch (e)'), folder)
    expect(piece.results.map((row) => row.line)).toEqual([2])

    const body = 'Fixed "a > main"\n`main` $(main)'
    await page.evaluate(([dir, text]) => window.api.ghCreatePR(dir, 'a > main', text), [folder, body])
    expect(heard()).toEqual([{ args: ['pr', 'create', '--title=a > main', `--body=${body}`], cwd: folder }])

    const summary = await page.evaluate(() => window.api.getDiffSummary('w', 'base-branch'))
    expect(summary.data?.files.map((file) => file.path).sort()).toEqual([ODD_FILE, `new ${ODD_FILE}`].sort())
    for (const name of [ODD_FILE, `new ${ODD_FILE}`]) {
        const diff = await page.evaluate((file) => window.api.getFileDiff('w', file, 'base-branch'), name)
        expect(JSON.stringify(diff.data)).toContain(name === ODD_FILE ? 'two' : 'new')
        expect(diff.data?.hunks.length).toBe(1)
    }

    expect((await page.evaluate((dir) => window.api.openInEditor(dir), folder)).success).toBe(true)
    expect(heard().at(-1)).toEqual({ args: ['.'], cwd: folder })

    expect(fs.readFileSync(path.join(folder, 'main'), 'utf8')).toBe('the file called main\n')
    expect(fs.readdirSync(folder)).toEqual(before)
    expect(git('status', '--short').trim().split('\n')).toHaveLength(1)
})
