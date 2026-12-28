import { test, expect } from '@playwright/test'
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const REPO = path.resolve(__dirname, '../..')
const SPEC = `const { test } = require('@playwright/test')\ntest('runs', () => {})\n`

let dir: string

function repoWith(files: string[], spec = SPEC) {
    const write = (file: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
        fs.writeFileSync(path.join(dir, file), text)
    }
    for (const file of ['scripts/ci-units.cjs', 'playwright.config.ts', 'tests/runTemp.ts']) write(file, fs.readFileSync(path.join(REPO, file), 'utf8'))
    write('tests/ci-units.json', JSON.stringify({ skip: {}, seconds: {} }))
    for (const file of files) write(file, spec)
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    execFileSync('git', ['add', 'tests'], { cwd: dir })
}

function part(...args: (string | number)[]) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(TEST_|PLAYWRIGHT_|PW_)/.test(key)))
    const run = spawnSync(process.execPath, ['scripts/ci-units.cjs', ...args.map(String)], { cwd: dir, encoding: 'utf8', env: { ...env, CI: 'true' } })
    return { status: run.status, text: run.stdout + run.stderr }
}

test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1987-')) })
test.afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

test('T1987 each unit spec runs in exactly one part, whatever its file name', () => {
    const names = ['score.case', 'scoreXcase', 'paren (한국)', 'inner/deep']
    repoWith([...names.map(name => `tests/terminal/${name}-unit.spec.ts`), 'tests/terminal/app.spec.ts'])
    const runs = names.map((_, i) => part(i + 1, names.length))
    for (const run of runs) {
        expect(run.status, run.text).toBe(0)
        expect(run.text).toContain('1 passed')
    }
    const all = runs.map(run => run.text).join('')
    for (const name of names) expect(all.split(`${name}-unit.spec.ts:`).length - 1, name).toBe(1)
    expect(all).not.toContain('app.spec.ts')
})

test('T1987 a part without specs fails instead of running every spec', () => {
    repoWith(['tests/terminal/one-unit.spec.ts', 'tests/terminal/app.spec.ts'])
    const run = part(2, 2)
    expect(run.status, run.text).toBe(2)
    expect(run.text).not.toContain('passed')
})

test('T1987 a test.only left behind fails its part instead of hiding the others', () => {
    repoWith(['tests/terminal/one-unit.spec.ts'], `${SPEC}test.only('alone', () => {})\n`)
    const run = part(1, 1)
    expect(run.status, run.text).not.toBe(0)
    expect(run.text).not.toContain('passed')
})

for (const [what, files] of [
    ['straight under tests', ['tests/root-unit.spec.ts']],
    ['in a folder Playwright does not collect', ['tests/other/outside-unit.spec.ts']],
    ['with the name of another one', ['tests/terminal/a/same-unit.spec.ts', 'tests/terminal/b/same-unit.spec.ts']]
] as const) {
    test(`T1987 a unit spec ${what} stops every part`, () => {
        repoWith(['tests/terminal/one-unit.spec.ts', ...files])
        const run = part(1, 1, '--list')
        expect(run.status, run.text).toBe(2)
        expect(run.text).toContain(files[files.length - 1])
    })
}
