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

const SHELLS = ['/bin/zsh', '/bin/bash', '/opt/homebrew/bin/fish', '/usr/local/bin/fish'].filter((shell) => fs.existsSync(shell))

for (const shell of SHELLS) test(`T1140 a pull request’s title and body reach gh letter for letter, with what the login shell sets (${shell})`, async () => {
    const [home, bin, said] = [path.join(root, 'home'), path.join(root, 'bin'), path.join(root, 'said.json')]
    fs.mkdirSync(path.join(home, '.config', 'fish'), { recursive: true })
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(said)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), token: process.env.GH_TOKEN }))\nconsole.log('https://example.test/pr/1')\n`, { mode: 0o755 })
    // only the login shell knows where gh is, and wraps it to say who asks
    const setPath = `export PATH="${bin}:$PATH"\n`
    for (const file of ['.zprofile', '.bash_profile']) fs.writeFileSync(path.join(home, file), `${setPath}gh() { GH_TOKEN=of-the-login-shell command gh "$@"; }\n`)
    fs.writeFileSync(path.join(home, '.config', 'fish', 'config.fish'), `${setPath}function gh; GH_TOKEN=of-the-login-shell command gh $argv; end\n`)
    const kept = { HOME: process.env.HOME, GH_TOKEN: process.env.GH_TOKEN, ZDOTDIR: process.env.ZDOTDIR }
    delete process.env.GH_TOKEN
    delete process.env.ZDOTDIR
    process.env.HOME = home
    try {
        const before = contents()
        const heard = (): { args: string[]; cwd: string; token?: string } => JSON.parse(fs.readFileSync(said, 'utf8'))
        for (const typed of TYPED) {
            const body = `${typed}\nsecond line: ${typed}`
            expect(await createPullRequest(folder, { title: typed, body }, shell)).toBe('https://example.test/pr/1')
            expect(heard()).toEqual({ args: ['pr', 'create', `--title=${typed}`, `--body=${body}`], cwd: fs.realpathSync(folder), token: 'of-the-login-shell' })
        }
        await createPullRequest(folder, { title: 't', body: '', head: 'release->main' }, shell)
        expect(heard().args).toEqual(['pr', 'create', '--title=t', '--body=', '--head=release->main'])
        expect(contents()).toEqual(before)
    } finally {
        for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]
        else process.env[name] = value
    }
})
