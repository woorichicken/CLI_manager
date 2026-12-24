import { test, expect } from '@playwright/test'
import { rgPath } from '@vscode/ripgrep'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createPullRequest, ripgrepJson } from '../../src/main/textCommands'

/** T1140 — what a person types reaches rg and gh as it was typed, and the folder stays as it was. Real rg, a stand-in gh. */

const TYPED = ['=> b', 'size > notes.md', 'a; b', '`b`', '$(b)', '"quoted" \'words\'', '-v', '--files', 'two  spaces', '$HOME *', 'back\\slash']

let root: string
let folder: string
test.beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't1140-'))
    folder = path.join(root, 'project')
    fs.mkdirSync(path.join(folder, 'node_modules'), { recursive: true })
    fs.writeFileSync(path.join(folder, 'notes.md'), 'size > notes.md\n')
    fs.writeFileSync(path.join(folder, 'code.ts'), 'const f = (a) => b\n-v\n')
    fs.writeFileSync(path.join(folder, 'node_modules', 'left-out.ts'), 'const f = (a) => b\n')
})
test.afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const contents = (): Record<string, string> => Object.fromEntries(
    fs.readdirSync(folder).filter((name) => name !== 'node_modules').map((name) => [name, fs.readFileSync(path.join(folder, name), 'utf8')])
)
const matches = (json: string): string[] => json.trim().split('\n').map((line) => JSON.parse(line)).filter((line) => line.type === 'match').map((line) => `${line.data.path.text}:${line.data.line_number}`)

test('T1140 a search is one argument: it finds its line and writes nothing', async () => {
    const before = contents()
    expect(matches(await ripgrepJson(rgPath, folder, '=> b', ['node_modules']))).toEqual(['./code.ts:1'])
    expect(matches(await ripgrepJson(rgPath, folder, 'size > notes.md', ['node_modules']))).toEqual(['./notes.md:1'])
    expect(matches(await ripgrepJson(rgPath, folder, '-v', ['node_modules']))).toEqual(['./code.ts:2'])
    for (const typed of TYPED) await ripgrepJson(rgPath, folder, typed, ['node_modules']).catch(() => '')
    expect(contents()).toEqual(before)
})

test('T1140 a pull request’s title and body reach gh letter for letter', async () => {
    const said = path.join(root, 'said.json')
    const gh = path.join(root, 'gh')
    fs.writeFileSync(gh, `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(said)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }))\nconsole.log('https://example.test/pr/1')\n`, { mode: 0o755 })
    const before = contents()
    for (const typed of TYPED) {
        const body = `${typed}\nsecond line: ${typed}`
        expect(await createPullRequest(folder, { title: typed, body }, gh)).toBe('https://example.test/pr/1')
        expect(JSON.parse(fs.readFileSync(said, 'utf8'))).toEqual({ args: ['pr', 'create', `--title=${typed}`, `--body=${body}`], cwd: fs.realpathSync(folder) })
    }
    await createPullRequest(folder, { title: 't', body: '', head: 'release->main' }, gh)
    expect(JSON.parse(fs.readFileSync(said, 'utf8')).args).toEqual(['pr', 'create', '--title=t', '--body=', '--head=release->main'])
    expect(contents()).toEqual(before)
})
