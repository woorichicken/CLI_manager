import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T1449 — In the app, a search finds what was typed also when it reads as a pattern that matches nothing or nearly every
 * line, when it differs in capitals, when it is only in a file git ignores, UTF-8 or not, and beside files with very long
 * lines. Asked of the app and not of one function: which of its searches answers may change, what is found may not.
 */

/** Each line matches the patterns `i++` and `[i]`: more than is read of ripgrep's answer. */
const PAGES = 1_200
const PRICES = Buffer.concat([Buffer.from([0xb1, 0xe8, 0xc4, 0xa1]), Buffer.from(',discount\n')]) // «김치» in EUC-KR
const NOTE = '// 표의 둘째 칸 col[1] 입니다'

let ctx: LaunchResult | undefined
let folder: string
const others: string[] = []

const newFolder = (): string => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1449-')))
const writeIn = (dir: string) => (name: string, text: string | Buffer): void => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
}
const otherFolder = (): string => {
    others.push(newFolder())
    return others.at(-1)!
}
const rowsOf = async (dir: string, query: string): Promise<string[]> => {
    const answer = await ctx!.page.evaluate(([where, word]) => window.api.searchContent(where, word), [dir, query] as const)
    expect(answer.success).toBe(true)
    return answer.results.map((row) => `${path.basename(row.relativePath)}:${row.line}`)
}

test.beforeAll(async () => {
    folder = newFolder()
    const write = writeIn(folder)
    for (let n = 0; n < PAGES; n++) write(`pages/${n}.txt`, `a line in a list ${'x'.repeat(300)}\n`.repeat(5))
    write('.gitignore', 'local.txt\nprices.csv\n')
    write('prices.csv', PRICES)
    write('code.ts', 'const first = row[0]\nreturn user?.name\nsee the readme\nfor (;;) i++\n/** a note */\nconst name = names[i]\n')
    write('note.ts', `${NOTE}\n`)
    write('local.txt', 'only on this machine\n')
    write('node_modules/left-out.ts', 'const first = row[0]\n')
    execFileSync('git', ['init', '-q', '-b', 'trunk'], { cwd: folder })
    ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'code', path: folder, sessions: [] }], { noTerminals: true })
})
test.afterAll(async () => {
    if (ctx) await closeApp(ctx)
    for (const dir of [folder, ...others]) fs.rmSync(dir, { recursive: true, force: true })
})

for (const [typed, found] of [
    ['row[0]', ['code.ts:1 const first = row[0]']],
    ['user?.name', ['code.ts:2 return user?.name']],
    ['Readme', ['code.ts:3 see the readme']],
    ['machine', ['local.txt:1 only on this machine']],
    ['i++', ['code.ts:4 for (;;) i++']],
    ['/**', ['code.ts:5 /** a note */']],
    ['[i]', ['code.ts:6 const name = names[i]']],
    ['nowhere', []]
] as const) test(`T1449 ${typed}`, async () => {
    const answer = await ctx!.page.evaluate(([dir, query]) => window.api.searchContent(dir, query), [folder, typed] as const)
    expect(answer.success).toBe(true)
    expect(answer.results.map((row) => `${path.basename(row.relativePath)}:${row.line} ${row.text.trim()}`)).toEqual(found)
})

for (const [what, typed, line] of [
    ['a line that is not UTF-8', 'discount', PRICES.toString('utf8').trim()],
    ['a line in Korean', 'col[1]', NOTE]
] as const) test(`T1449 what was found is marked in ${what}`, async () => {
    const answer = await ctx!.page.evaluate(([dir, query]) => window.api.searchContent(dir, query), [folder, typed] as const)
    const [row] = answer.results
    expect(row.text.trim()).toBe(line)
    expect(row.matches.map(({ start, end }) => row.text.slice(start, end))).toEqual([typed])
})

test('T1449 a bundle with one long line does not take lines of other files away', async () => {
    const dir = otherFolder()
    const write = writeIn(dir)
    for (let n = 0; n < 3_000; n++) write(`small-${n}.ts`, n < 120 ? 'needle\n' : 'nothing here\n')
    write('bundle.js', `needle ${'x'.repeat(2 * 1024 * 1024)}\n`)
    const all = Array.from({ length: 120 }, (_, n) => `small-${n}.ts:1`).sort()
    for (let again = 0; again < 4; again++) expect((await rowsOf(dir, 'needle')).sort(), `search ${again + 1}`).toEqual(all)
})

test('T1449 long lines in small files do not take lines of other files away', async () => {
    const dir = otherFolder()
    const write = writeIn(dir)
    for (let n = 0; n < 150; n++) write(`small-${n}.ts`, 'needle\n')
    for (let n = 0; n < 40; n++) write(`log-${n}.jsonl`, `{"needle":"${'x'.repeat(100_000)}"}\n`)
    for (let again = 0; again < 4; again++) expect(new Set(await rowsOf(dir, 'needle')).size, `search ${again + 1}`).toBe(190)
})

test('T1449 a word that is only in a linked folder', async () => {
    const dir = otherFolder()
    writeIn(dir)('elsewhere/far.ts', 'needle\n')
    fs.mkdirSync(path.join(dir, 'work'))
    fs.symlinkSync('../elsewhere', path.join(dir, 'work', 'linked'))
    expect(await rowsOf(path.join(dir, 'work'), 'needle')).toEqual(['far.ts:1'])
})

for (const [what, target] of [['leads nowhere', 'gone'], ['leads back to its own folder', '.']]) {
    test(`T1449 a word in other capitals, beside a link that ${what}`, async () => {
        const dir = otherFolder()
        writeIn(dir)('code.ts', 'see the readme\n')
        fs.symlinkSync(target, path.join(dir, 'link'))
        // a link back to its own folder shows the same file more than once, as before
        expect([...new Set(await rowsOf(dir, 'Readme'))]).toEqual(['code.ts:1'])
    })
}

test('T1449 a word with signs in a large folder, beside a folder that may not be read', async () => {
    const dir = otherFolder()
    const write = writeIn(dir)
    for (let n = 0; n < PAGES; n++) write(`page-${n}.txt`, `a line in a list ${'x'.repeat(300)}\n`.repeat(5))
    write('code.ts', 'const name = names[i]\n')
    const closed = path.join(dir, 'closed')
    fs.mkdirSync(closed)
    fs.chmodSync(closed, 0o000)
    try {
        expect(await rowsOf(dir, '[i]')).toEqual(['code.ts:1'])
    } finally {
        fs.chmodSync(closed, 0o700)
    }
})

test('T1449 a word with a capital, beside a bundle with one long line that holds it', async () => {
    const dir = otherFolder()
    const write = writeIn(dir)
    write('a.md', 'Readme first\n')
    write('b.ts', 'see the readme\n')
    write('bundle.js', `Readme ${'x'.repeat(2 * 1024 * 1024)}\n`)
    for (let again = 0; again < 4; again++) expect((await rowsOf(dir, 'Readme')).sort(), `search ${again + 1}`).toEqual(['a.md:1', 'b.ts:1'])
})
