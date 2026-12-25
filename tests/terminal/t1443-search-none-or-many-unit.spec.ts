import { test, expect } from '@playwright/test'
import { rgPath } from '@vscode/ripgrep'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ripgrepJson } from '../../src/main/textCommands'

/**
 * T1443 — A search that finds nothing, or a great deal, has ripgrep's answer. When the answer is refused, the search is done
 * again by one that reads every file in the main process, holds the terminals meanwhile, and does not know patterns.
 */

const MANY_FILES = 1_200
const CUT = '{"type":"cut"}'
const PAGE = `const value = 1 // ${'x'.repeat(300)}\n`.repeat(5)

let folder: string
test.beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 't1443-')) })
test.afterEach(() => fs.rmSync(folder, { recursive: true, force: true }))

const write = (name: string, text: string): void => fs.writeFileSync(path.join(folder, name), text)
const found = (json: string): string[] => json.split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((line) => line.type === 'match').map((line) => line.data.lines.text)

test('T1443 no line holds the word: an answer without a match', async () => {
    write('a.txt', 'one\n')
    expect(found(await ripgrepJson(rgPath, folder, 'nowhere', []))).toEqual([])
})

for (const query of ['const', 'const|let', '\\d+', 'con.+', '[a-d]onst', '^const']) test(`T1443 a word on every page of a project is found, and the answer says that there is more: ${query}`, async () => {
    for (let n = 0; n < MANY_FILES; n++) write(`page-${n}.ts`, PAGE)
    const json = await ripgrepJson(rgPath, folder, query, [])
    expect(found(json).length, 'more lines than the window shows').toBeGreaterThan(200)
    expect(json.trimEnd().split('\n').at(-1)).toBe(CUT)
})

test('T1443 a word on every page: each search shows the same 200 lines, the first by name', async () => {
    for (let n = 0; n < MANY_FILES; n++) write(`page-${String(n).padStart(4, '0')}.ts`, `const value = ${n} // ${'x'.repeat(300)}\n`.repeat(5))
    const shown = async (): Promise<string[]> => (await ripgrepJson(rgPath, folder, 'const', [])).split('\n').filter((line) => line.startsWith('{"type":"match"')).slice(0, 200)
        .map((line) => JSON.parse(line).data).map(({ path: file, line_number, lines }) => `${file.text}:${line_number} ${lines.text}`)
    const first = await shown()
    expect(first.map((line) => line.split(' ')[0])).toEqual(Array.from({ length: 200 }, (_, n) => `./page-${String(Math.floor(n / 5)).padStart(4, '0')}.ts:${n % 5 + 1}`))
    for (let again = 1; again < 6; again++) expect(await shown(), `search ${again + 1}`).toEqual(first)
})

test('T1443 an answer that was read whole does not say that there is more', async () => {
    write('a.txt', 'one needle\n')
    const json = await ripgrepJson(rgPath, folder, 'needle', [])
    expect(found(json)).toEqual(['one needle\n'])
    expect(json).not.toContain(CUT)
})

test('T1443 a pattern ripgrep cannot read is a failure, not «nothing found»', async () => {
    write('a.txt', '[a\n')
    await expect(ripgrepJson(rgPath, folder, '[a', [])).rejects.toMatchObject({ code: 2 })
})

test('T1443 no ripgrep there is a failure, not «nothing found»', async () => {
    await expect(ripgrepJson(path.join(folder, 'no-rg'), folder, 'needle', [])).rejects.toMatchObject({ code: 'ENOENT' })
})

/** One line, longer than all that is read of an answer. */
const bundleWith = (words: string): string => `${words} ${'x'.repeat(2 * 1024 * 1024)}\n`

test('T1443 a word that is only in a file over 1 MB with one long line is not found, as in the slower search', async () => {
    write('bundle.js', bundleWith('needle'))
    expect(found(await ripgrepJson(rgPath, folder, 'needle', []))).toEqual([])
})

test('T1443 a bundle among small files does not take lines away: each search finds them all', async () => {
    const lines = Array.from({ length: 120 }, (_, n) => `needle ${n}\n`)
    for (let n = 0; n < 3_000; n++) write(`small-${n}.ts`, lines[n] ?? 'nothing here\n')
    write('bundle.js', bundleWith('needle'))
    for (let again = 0; again < 8; again++) {
        const json = await ripgrepJson(rgPath, folder, 'needle', [])
        expect(found(json).sort(), `search ${again + 1}`).toEqual([...lines].sort())
        expect(json.trimEnd().split('\n').at(-1), 'the bundle holds more').toBe(CUT)
    }
})

test('T1443 a word with signs is found where it stands also when only a bundle made the answer too long', async () => {
    for (let n = 0; n < 100; n++) write(`page-${n}.ts`, 'a line in a list\n'.repeat(5))
    write('code.ts', 'const name = names[i]\n')
    write('bundle.js', bundleWith('this is it'))
    for (let again = 0; again < 8; again++) expect(found(await ripgrepJson(rgPath, folder, '[i]', [])), `search ${again + 1}`).toEqual(['const name = names[i]\n'])
})

test('T1443 a word with a capital is found small too when only a bundle made the answer too long', async () => {
    write('a.md', 'Readme first\n')
    write('b.ts', 'see the readme\n')
    write('bundle.js', bundleWith('Readme'))
    for (let again = 0; again < 8; again++) expect(found(await ripgrepJson(rgPath, folder, 'Readme', [])).sort(), `search ${again + 1}`).toEqual(['Readme first\n', 'see the readme\n'])
})

test('T1443 lines in a file git ignores and in a linked folder are found too when only a bundle made the answer too long', async () => {
    for (const name of ['work', 'work/.git', 'work/.cache', 'elsewhere']) fs.mkdirSync(path.join(folder, name))
    write('elsewhere/far.ts', 'needle far away\n')
    fs.symlinkSync('../elsewhere', path.join(folder, 'work', 'linked'))
    write('work/.gitignore', 'notes.local\n')
    write('work/notes.local', 'needle on this machine\n')
    write('work/code.ts', 'needle here\n')
    write('work/.cache/kept.ts', 'needle in a dot folder\n')
    write('work/bundle.js', bundleWith('needle'))
    for (let again = 0; again < 8; again++) expect(found(await ripgrepJson(rgPath, path.join(folder, 'work'), 'needle', [])).sort(), `search ${again + 1}`).toEqual(['needle far away\n', 'needle here\n', 'needle on this machine\n'])
})

test('T1443 long lines in small files: an answer cut before it has the lines to show is a failure', async () => {
    for (let n = 0; n < 150; n++) write(`small-${n}.ts`, 'needle\n')
    for (let n = 0; n < 40; n++) write(`log-${n}.jsonl`, `{"needle":"${'x'.repeat(100_000)}"}\n`)
    for (let again = 0; again < 8; again++) await expect(ripgrepJson(rgPath, folder, 'needle', []), `search ${again + 1}`).rejects.toMatchObject({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
})

test('T1443 a search that has said enough is ended', async () => {
    const said = path.join(folder, 'pid')
    const line = JSON.stringify({ type: 'match', data: { path: { text: 'a' }, lines: { text: 'x'.repeat(1000) }, line_number: 1, submatches: [] } })
    write('endless-rg', `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(said)}, String(process.pid))\nconst more = () => { while (process.stdout.write(${JSON.stringify(line + '\n')})); process.stdout.once('drain', more) }\nmore()\n`)
    fs.chmodSync(path.join(folder, 'endless-rg'), 0o755)
    expect(found(await ripgrepJson(path.join(folder, 'endless-rg'), folder, 'x', [])).length).toBeGreaterThan(200)
    const pid = Number(fs.readFileSync(said, 'utf8'))
    expect(() => process.kill(pid, 0), 'it is gone').toThrow()
})

for (const [typed, line] of [['row[0]', 'const first = row[0]'], ['user?.name', 'return user?.name'], ['Readme', 'see the readme']]) {
    test(`T1443 a word that finds nothing as a pattern is found as it was typed: ${typed}`, async () => {
        write('code.ts', `${line}\nanother line\n`)
        expect(found(await ripgrepJson(rgPath, folder, typed, []))).toEqual([`${line}\n`])
    })
}

test('T1443 a word that is only in a file git ignores is found, one in a folder left out is not', async () => {
    fs.mkdirSync(path.join(folder, '.git'))
    fs.mkdirSync(path.join(folder, 'node_modules'))
    write('.gitignore', 'local.txt\n')
    write('local.txt', 'needle here\n')
    write('node_modules/left-out.txt', 'needle there\n')
    expect(found(await ripgrepJson(rgPath, folder, 'needle', ['node_modules']))).toEqual(['needle here\n'])
})

test('T1443 a word that is only in a linked folder is found, one in a linked folder that is left out is not', async () => {
    for (const name of ['work', 'elsewhere']) fs.mkdirSync(path.join(folder, name))
    write('elsewhere/far.ts', 'needle far away\n')
    write('work/near.ts', 'nothing here\n')
    fs.symlinkSync('../elsewhere', path.join(folder, 'work', 'linked'))
    expect(found(await ripgrepJson(rgPath, path.join(folder, 'work'), 'needle', []))).toEqual(['needle far away\n'])
    expect(found(await ripgrepJson(rgPath, path.join(folder, 'work'), 'needle', ['linked']))).toEqual([])
})

for (const [what, target] of [['leads nowhere', 'gone'], ['leads back to its own folder', '.']]) {
    test(`T1443 a link that ${what}: a word that is nowhere else is a failure, not «nothing found»`, async () => {
        write('code.ts', 'needle here\n')
        fs.symlinkSync(target, path.join(folder, 'link'))
        await expect(ripgrepJson(rgPath, folder, 'nowhere', [])).rejects.toMatchObject({ code: 2 })
        expect(found(await ripgrepJson(rgPath, folder, 'needle', [])), 'links are not followed for a word that is found').toEqual(['needle here\n'])
    })
}

test('T1443 letters that are on every page too: each line holds them, and the answer says that there is more', async () => {
    for (let n = 0; n < MANY_FILES; n++) write(`page-${n}.ts`, `const name = names[i] // ${'x'.repeat(300)}\nit is in this line too ${'y'.repeat(300)}\n`.repeat(5))
    const json = await ripgrepJson(rgPath, folder, '[i]', [])
    expect(found(json).length).toBeGreaterThan(200)
    expect(found(json).filter((line) => !line.includes('[i]'))).toEqual([])
    expect(json.trimEnd().split('\n').at(-1)).toBe(CUT)
})

test('T1443 what a pattern finds is not mixed with what the letters would find', async () => {
    write('code.ts', 'row0\nrow[0]\n')
    expect(found(await ripgrepJson(rgPath, folder, 'row[0]', []))).toEqual(['row0\n'])
})

/** Some are meant as patterns more often than others. Where the letters are written, they are what is found, as before. */
const WIDE = ['i++', 'c++', '||', '/**', '...', '.id', '[i]', 'user?', 'string|', 'string|null', '[data-testid]', 'const|let', '\\d+', 'con.+', '[a-d]onst']
for (const typed of WIDE) test(`T1443 a word that as a pattern is in every line is found where it stands: ${typed}`, async () => {
    for (let n = 0; n < MANY_FILES; n++) write(`page-${n}.ts`, `a line of code in a list that we use for a wide string const 1 // ${'x'.repeat(300)}\n`.repeat(5))
    write('code.ts', `here ${typed} is\n`)
    expect(found(await ripgrepJson(rgPath, folder, typed, []))).toEqual([`here ${typed} is\n`])
})

test('T1443 a word that as a pattern is between all letters, and is written nowhere: a failure, not «nothing found»', async () => {
    for (let n = 0; n < MANY_FILES; n++) write(`page-${n}.ts`, PAGE)
    await expect(ripgrepJson(rgPath, folder, '||', [])).rejects.toMatchObject({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
})

test('T1443 the letters could not be looked for in every folder: a failure, not the lines the pattern found', async () => {
    for (let n = 0; n < MANY_FILES; n++) write(`page-${n}.ts`, `a line in a list ${'x'.repeat(300)}\n`.repeat(5))
    write('code.ts', 'const name = names[i]\n')
    const closed = path.join(folder, 'closed')
    fs.mkdirSync(closed)
    fs.chmodSync(closed, 0o000)
    try {
        await expect(ripgrepJson(rgPath, folder, '[i]', [])).rejects.toMatchObject({ code: 2 })
    } finally {
        fs.chmodSync(closed, 0o700)
    }
})

for (const [pattern, lines] of [['apple|pear', ['an apple\n', 'a pear\n']], ['\\d+', ['room 12\n']], ['log...error', ['log - error\n', 'logs: error\n']]] as const) {
    test(`T1443 a word that is a pattern is still read as one: ${pattern}`, async () => {
        write('list.txt', 'an apple\na pear\nroom 12\nlog - error\nlogs: error\nlogerror\n')
        expect(found(await ripgrepJson(rgPath, folder, pattern, []))).toEqual(lines)
    })
}

test('T1443 a line that is not UTF-8 is text like the others, and what was found is marked in it', async () => {
    const line = Buffer.concat([Buffer.from([0xb1, 0xe8, 0xc4, 0xa1]), Buffer.from(',needle,needle\n')]) // «김치» in EUC-KR
    fs.writeFileSync(path.join(folder, 'prices.csv'), line)
    const [match] = (await ripgrepJson(rgPath, folder, 'needle', [])).split('\n').filter((text) => text.startsWith('{"type":"match"')).map((text) => JSON.parse(text).data)
    expect(match.lines).toEqual({ text: line.toString('utf8') })
    expect(match.submatches.map((part: { start: number; end: number }) => match.lines.text.slice(part.start, part.end))).toEqual(['needle', 'needle'])
})

for (const [what, line] of [
    ['Korean before it', '한글 설명 뒤의 needle 입니다\n'],
    ['a long line', `${'가나다 라마 '.repeat(40)}needle, ${'바사 '.repeat(40)}needle\n`],
    ['Korean between two of them', 'needle 한글 needle, needle\n'],
    ['Korean only after it', 'a needle 한글\n'],
    ['an emoji before it', '\u{1F680}\u{1F680} needle\n']
] as const) test(`T1443 what was found is marked where it stands: ${what}`, async () => {
    write('notes.md', line)
    const [match] = (await ripgrepJson(rgPath, folder, 'needle', [])).split('\n').filter((text) => text.startsWith('{"type":"match"')).map((text) => JSON.parse(text).data)
    expect(match.lines).toEqual({ text: line })
    const marked = match.submatches.map((part: { start: number; end: number }) => line.slice(part.start, part.end))
    expect(marked).toEqual(line.match(/needle/g))
})
