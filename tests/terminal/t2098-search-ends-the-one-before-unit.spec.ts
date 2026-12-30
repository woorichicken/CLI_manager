import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import ts from 'typescript'
import { ripgrepJson } from '../../src/main/textCommands'
import { CANCELLED_SEARCH, WindowSearches } from '../../src/main/contentSearch'

/**
 * T2098 — a content search ends the ripgrep of the one before it in the same window. The handler run here is the one in
 * src/main/index.ts, on a stand-in for ripgrep that never answers.
 */

interface RecordedRun {
    pid: number
    args: string[]
}

const MATCH_LINE = (text: string): string => JSON.stringify({
    type: 'match',
    data: { path: { text: 'a.ts' }, lines: { text: `${text}\n` }, line_number: 1, submatches: [] }
})

const FAKE_RG_SCRIPT = `#!${process.execPath}
const fs = require('fs')
const path = require('path')
const args = process.argv.slice(2)
const query = args[args.indexOf('-e') + 1] || ''
const runsFile = path.join(process.cwd(), 'runs.jsonl')
fs.appendFileSync(runsFile, JSON.stringify({ pid: process.pid, args }) + '\\n')

const isSmall = args.includes('--max-filesize=1M')
const isFixed = args.includes('--fixed-strings')
const isPattern = args.includes('--smart-case') && !isSmall

const waitForever = () => {
    setInterval(() => {}, 10_000)
}

const matchLine = (text) => JSON.stringify({
    type: 'match',
    data: { path: { text: 'a.ts' }, lines: { text: text + '\\n' }, line_number: 1, submatches: [] }
}) + '\\n'

if (query.startsWith('wait-first')) {
    waitForever()
} else if (query === 'wait-later') {
    if (isPattern) process.exit(1)
    waitForever()
} else if (query === 'wait-small') {
    if (isPattern) {
        process.stdout.write(matchLine('x'.repeat(1_200_000)), () => process.exit(0))
    } else {
        waitForever()
    }
} else if (query === 'wait-cut[0]') {
    if (isPattern) {
        const chunk = matchLine('a'.repeat(5_000))
        const writeMore = () => {
            while (process.stdout.write(chunk)) {}
            process.stdout.once('drain', writeMore)
        }
        writeMore()
    } else if (isFixed) {
        waitForever()
    }
} else {
    process.stdout.write(matchLine('found ' + query), () => process.exit(0))
}
`

class FakeSender extends EventEmitter {
    destroyed = false
    isDestroyed(): boolean {
        return this.destroyed
    }
    destroy(): void {
        this.destroyed = true
        this.emit('destroyed')
    }
}

let folder: string
let fakeRg: string

const readRuns = (dir: string): RecordedRun[] => {
    const file = path.join(dir, 'runs.jsonl')
    if (!fs.existsSync(file)) return []
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

const isAlive = (pid: number): boolean => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

const stopRecordedPids = (dir: string): void => {
    for (const run of readRuns(dir)) {
        if (isAlive(run.pid)) {
            try { process.kill(run.pid, 'SIGTERM') } catch {}
        }
    }
}

interface Answer {
    success: boolean
    cancelled?: boolean
    method?: string
    results: { text: string }[]
}

/** The lines of src/main/index.ts that answer the search box. */
function handlerLines(): string {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
    const end = source.indexOf("    ipcMain.handle('check-tools'")
    const from = source.lastIndexOf("ipcMain.handle('search-content'", end)
    const before = '\n    })\n'
    return ts.transpile(source.slice(source.lastIndexOf(before, from) + before.length, end), { target: ts.ScriptTarget.ES2022 })
}

function searchBox({ bundledFails = false } = {}) {
    const calls = { system: 0, fallback: 0, errors: [] as unknown[] }
    const handlers: Record<string, (event: { sender: FakeSender }, ...rest: string[]) => unknown> = {}
    const listen = (name: string, handler: (typeof handlers)[string]): void => { handlers[name] = handler }
    const given = {
        ipcMain: { handle: listen, on: listen },
        WindowSearches, CANCELLED_SEARCH, ripgrepJson, path,
        getRipgrepPath: () => bundledFails ? path.join(folder, 'no-rg') : fakeRg,
        execAsync: async () => { calls.system++; return { stdout: `${fakeRg}\n` } },
        existsSync: fs.existsSync, readFileSync: fs.readFileSync, statSync: fs.statSync,
        readdirSync: (dir: string) => { calls.fallback++; return fs.readdirSync(dir) },
        console: { log: () => {}, error: (...words: unknown[]) => calls.errors.push(words) }
    }
    new Function(...Object.keys(given), handlerLines())(...Object.values(given))
    return {
        calls,
        search: (sender: FakeSender, query: string) => handlers['search-content']({ sender }, folder, query) as Promise<Answer>,
        cancel: (sender: FakeSender) => handlers['cancel-content-search']({ sender })
    }
}

const found = (answer: Answer): string[] => answer.results.map(({ text }) => text.trim())

test.beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 't2098-'))
    fakeRg = path.join(folder, 'fake-rg')
    fs.writeFileSync(fakeRg, FAKE_RG_SCRIPT)
    fs.chmodSync(fakeRg, 0o755)
})

test.afterEach(() => {
    stopRecordedPids(folder)
    fs.rmSync(folder, { recursive: true, force: true })
})

test('T2098 aborting ripgrepJson while its first step runs ends the process and starts no later step', async () => {
    const controller = new AbortController()
    const pending = ripgrepJson(fakeRg, folder, 'wait-first', [], controller.signal)
    pending.catch(() => {})

    await expect.poll(() => readRuns(folder).length).toBe(1)
    const [{ pid }] = readRuns(folder)
    expect(isAlive(pid)).toBe(true)

    controller.abort()

    await expect.poll(() => isAlive(pid), { timeout: 2_000 }).toBe(false)
    await expect(pending).rejects.toThrow()
    expect(readRuns(folder).length).toBe(1)
})

test('T2098 aborting ripgrepJson while a later step runs (AS_LETTERS_EVERYWHERE) ends it and starts no further program', async () => {
    const controller = new AbortController()
    const pending = ripgrepJson(fakeRg, folder, 'wait-later', [], controller.signal)
    pending.catch(() => {})

    await expect.poll(() => readRuns(folder).length).toBe(2)
    const runs = readRuns(folder)
    expect(runs[1].args).toContain('--fixed-strings')
    expect(isAlive(runs[1].pid)).toBe(true)

    controller.abort()

    await expect.poll(() => isAlive(runs[1].pid), { timeout: 2_000 }).toBe(false)
    await expect(pending).rejects.toThrow()
    expect(readRuns(folder).length).toBe(2)
})

test('T2098 aborting ripgrepJson while SMALL_FILES retry runs ends it and starts no further program', async () => {
    const controller = new AbortController()
    const pending = ripgrepJson(fakeRg, folder, 'wait-small', [], controller.signal)
    pending.catch(() => {})

    await expect.poll(() => readRuns(folder).length).toBe(2)
    const runs = readRuns(folder)
    expect(runs[1].args).toContain('--max-filesize=1M')
    expect(isAlive(runs[1].pid)).toBe(true)

    controller.abort()

    await expect.poll(() => isAlive(runs[1].pid), { timeout: 2_000 }).toBe(false)
    await expect(pending).rejects.toThrow()
    expect(readRuns(folder).length).toBe(2)
})

test('T2098 aborting ripgrepJson while AS_LETTERS runs after a cut pattern answer ends it and starts no further program', async () => {
    const controller = new AbortController()
    const pending = ripgrepJson(fakeRg, folder, 'wait-cut[0]', [], controller.signal)
    pending.catch(() => {})

    await expect.poll(() => readRuns(folder).length).toBe(2)
    const runs = readRuns(folder)
    expect(runs[1].args).toContain('--fixed-strings')
    expect(isAlive(runs[1].pid)).toBe(true)

    controller.abort()

    await expect.poll(() => isAlive(runs[1].pid), { timeout: 2_000 }).toBe(false)
    await expect(pending).rejects.toThrow()
    expect(readRuns(folder).length).toBe(2)
})

test('T2098 an already-aborted signal starts no program at all', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(ripgrepJson(fakeRg, folder, 'fast-noop', [], controller.signal)).rejects.toThrow()
    expect(readRuns(folder).length).toBe(0)
})

test('T2098 without a signal ripgrepJson works as before', async () => {
    const json = await ripgrepJson(fakeRg, folder, 'fast-ok', [])
    expect(json.trim()).toBe(MATCH_LINE('found fast-ok'))
})

for (const [step, query, runs] of [['first', 'wait-first', 1], ['later', 'wait-later', 2]] as const) {
    test(`T2098 a second search from the same window ends the first in its ${step} step and gives its full answer`, async () => {
        const box = searchBox()
        const win = new FakeSender()
        const first = box.search(win, query)
        await expect.poll(() => readRuns(folder).length).toBe(runs)
        const { pid } = readRuns(folder)[runs - 1]
        expect(isAlive(pid)).toBe(true)

        const second = await box.search(win, 'fast-second')

        await expect.poll(() => isAlive(pid), { timeout: 2_000 }).toBe(false)
        expect(await first).toEqual(CANCELLED_SEARCH)
        expect(second).toMatchObject({ success: true, method: 'ripgrep (bundled)' })
        expect(found(second)).toEqual(['found fast-second'])
        expect(box.calls).toEqual({ system: 0, fallback: 0, errors: [] })
        expect(readRuns(folder).length).toBe(runs + 1)
        expect(win.listenerCount('destroyed')).toBe(0)
    })
}

test('T2098 words taken back end the system ripgrep too, and the files are not read one by one instead', async () => {
    const box = searchBox({ bundledFails: true })
    const win = new FakeSender()
    const first = box.search(win, 'wait-first')
    await expect.poll(() => readRuns(folder).length).toBe(1)
    const [{ pid }] = readRuns(folder)

    box.cancel(win)

    await expect.poll(() => isAlive(pid), { timeout: 2_000 }).toBe(false)
    expect(await first).toEqual(CANCELLED_SEARCH)
    expect(box.calls).toEqual({ system: 1, fallback: 0, errors: [] })
})

test('T2098 two windows do not end each other', async () => {
    const box = searchBox()
    const [one, other] = [new FakeSender(), new FakeSender()]
    const waiting = box.search(one, 'wait-first-a')
    await expect.poll(() => readRuns(folder).length).toBe(1)
    const [{ pid }] = readRuns(folder)

    expect(found(await box.search(other, 'fast-b'))).toEqual(['found fast-b'])
    box.cancel(other)
    expect(isAlive(pid)).toBe(true)

    box.cancel(one)
    await expect.poll(() => isAlive(pid), { timeout: 2_000 }).toBe(false)
    expect(await waiting).toEqual(CANCELLED_SEARCH)
})

test('T2098 a window that goes away ends its search', async () => {
    const box = searchBox()
    const win = new FakeSender()
    const waiting = box.search(win, 'wait-first')
    await expect.poll(() => readRuns(folder).length).toBe(1)
    const [{ pid }] = readRuns(folder)

    win.destroy()

    await expect.poll(() => isAlive(pid), { timeout: 2_000 }).toBe(false)
    expect(await waiting).toEqual(CANCELLED_SEARCH)
    expect(await box.search(win, 'fast-gone')).toEqual(CANCELLED_SEARCH)
    expect(readRuns(folder).length).toBe(1)
    expect(win.listenerCount('destroyed')).toBe(0)
})

test('T2098 without any ripgrep the files are still read one by one', async () => {
    fs.writeFileSync(path.join(folder, 'note.txt'), 'the plan\n')
    fs.rmSync(fakeRg)
    const box = searchBox({ bundledFails: true })
    const win = new FakeSender()
    const answer = await box.search(win, 'plan')
    expect(answer).toMatchObject({ success: true, method: 'nodejs' })
    expect(found(answer)).toEqual(['the plan'])
    expect(win.listenerCount('destroyed')).toBe(0)
})
