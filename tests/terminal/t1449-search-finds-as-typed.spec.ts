import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T1449 — In the app, a search finds what was typed also when it reads as a pattern that matches nothing or nearly every
 * line, when it differs in capitals, and when it is only in a file git ignores, UTF-8 or not. Asked of the app and not of
 * one function: which of its searches answers may change, what is found may not.
 */

/** Each line matches the patterns `i++` and `[i]`: more than is read of ripgrep's answer. */
const PAGES = 1_200
const PRICES = Buffer.concat([Buffer.from([0xb1, 0xe8, 0xc4, 0xa1]), Buffer.from(',discount\n')]) // «김치» in EUC-KR
const NOTE = '// 표의 둘째 칸 col[1] 입니다'

let ctx: LaunchResult | undefined
let folder: string

test.beforeAll(async () => {
    folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1449-')))
    const write = (name: string, text: string | Buffer): void => {
        fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
        fs.writeFileSync(path.join(folder, name), text)
    }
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
    fs.rmSync(folder, { recursive: true, force: true })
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
