import { test, expect } from '@playwright/test'
import { execFileSync, type ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { builtinCommands, createChatCommandLister, listChatCommands } from '../../src/main/chatCommands'
import { WindowSearches } from '../../src/main/contentSearch'
import { FileHelpers } from '../../src/main/fileHelpers'
import { FolderReads } from '../../src/main/FolderReads'
import { filesNamed } from '../../src/main/fileNames'
import { newFileLines } from '../../src/main/newFileLines'
import type { CommandAgent } from '../../src/shared/conversation'
import { buildFolderHelper } from './fixtures/folder-helper'
import { git, newRepo } from './fixtures/git-shapes'

/** T2081 — the `/` menu's skills, the search by file name and the lines of new files, read in the app's folder helper. */

const HELD = path.join(__dirname, 'fixtures/held-open.cjs')
const LATE_MS = 200
const COMMANDS_MS = 600
const QUICK_MS = 400

let built = ''
let entry = ''
let root = ''
const doors: string[] = []

test.beforeAll(async () => {
    built = fs.mkdtempSync(path.join(os.tmpdir(), 't2081-helper-'))
    entry = await buildFolderHelper(built)
})
test.afterAll(() => fs.rmSync(built, { recursive: true, force: true }))
test.beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2081-')))
})
test.afterEach(async () => {
    for (const door of doors.splice(0)) {
        const end = fs.openSync(door, fs.constants.O_RDWR | fs.constants.O_NONBLOCK)
        fs.unlinkSync(door)
        fs.closeSync(end)
    }
    fs.rmSync(root, { recursive: true, force: true })
})

const at = (...names: string[]): string => path.join(root, ...names)
function write(file: string, text: string | Buffer = 'x\n'): string {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true })
    fs.writeFileSync(at(file), text)
    return at(file)
}
function pipe(file: string): string {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true })
    execFileSync('mkfifo', [at(file)])
    doors.push(at(file))
    return at(file)
}
const reads = (): FolderReads => new FolderReads({ entry, nodeOptions: ['--require', HELD], waitMs: 5000, lateMs: LATE_MS, commandsWaitMs: COMMANDS_MS })
const took = async <T>(work: Promise<T>): Promise<{ ms: number; value: T }> => {
    const from = performance.now()
    const value = await work
    return { ms: performance.now() - from, value }
}

const PLACES = { home: '', config: '', codexHome: '', agyHome: '', xdgConfigHome: '' }
function home(): typeof PLACES {
    const skill = (name: string): string => `---\nname: ${name}\ndescription: ${name} does it\n---\n`
    for (const folder of ['.claude/skills', '.agents/skills', '.codex/skills', '.gemini/config/skills', '.config/opencode/skills']) write(`home/${folder}/mine/SKILL.md`, skill('mine'))
    for (const folder of ['.claude', '.agents', '.opencode']) write(`project/${folder}/skills/ours/SKILL.md`, skill('ours'))
    write('project/.claude/commands/deep/run.md', 'Runs it\n')
    write('home/.claude.json', JSON.stringify({ skillUsage: { mine: { usageCount: 4 } } }))
    fs.mkdirSync(at('project/.git'), { recursive: true })
    return { home: at('home'), config: at('home/.claude'), codexHome: at('home/.codex'), agyHome: at('home/.gemini/antigravity-cli'), xdgConfigHome: at('home/.config') }
}

test('T2081 the helper lists for every agent what the app listed, and one list is made for all who ask meanwhile', async () => {
    const places = home()
    const folders = reads()
    for (const agent of ['claude', 'codex', 'agy', 'opencode'] as CommandAgent[]) {
        const here = listChatCommands({ ...places, agent, cwd: at('project') })
        expect(await folders.commands({ ...places, agent, cwd: at('project') }), agent).toEqual(here)
        expect(here.map(({ name }) => name)).toEqual(expect.arrayContaining(['mine', 'ours']))
        expect(here.filter(({ source }) => source === 'builtin')).toEqual(builtinCommands(agent))
    }
    let made = 0
    const list = createChatCommandLister({ home: places.home, claudeConfigDir: () => places.config, codexHome: () => places.codexHome }, (asked) => {
        made++
        return folders.commands(asked)
    })
    const [one, two] = await Promise.all([list('claude', at('project')), list('claude', at('project'))])
    expect(two).toBe(one)
    expect(made).toBe(1)
})

test('T2081 a command file that does not open: the menu says so and shows what is there without the project\'s', async () => {
    const places = home()
    pipe('project/.claude/commands/slow.held.md')
    const folders = reads()
    const asking = took(folders.commands({ ...places, agent: 'claude', cwd: at('project') }))
    const branch = await took(folders.branch(newRepo(at('repo'))))
    expect(branch).toMatchObject({ value: { branch: 'main' } })
    expect(branch.ms, 'a branch, meanwhile').toBeLessThan(COMMANDS_MS)
    const { ms, value } = await asking
    expect(ms).toBeLessThan(COMMANDS_MS * 2 + QUICK_MS)
    expect(value[0]).toEqual({ name: '', source: 'notice', description: expect.stringContaining('permission window') })
    expect(value.slice(1)).toEqual(listChatCommands({ ...places, agent: 'claude', cwd: undefined }))

    pipe('home/.claude/commands/slow.held.md')
    const none = await folders.commands({ ...places, agent: 'claude', cwd: at('project') })
    expect(none.slice(1), 'nothing opens').toEqual(builtinCommands('claude'))
    await expect.poll(() => folders.helpers, { timeout: 3000 }).toBeLessThanOrEqual(1)
})

test('T2081 files are found by name and path, in the order of the disk, through links and past what cannot be read', async () => {
    for (const file of ['b/Note.md', 'a/other.ts', 'a/deep/NOTE-2.md', 'notes/plain.txt', '.hidden/note.md', '.note-dot', 'node_modules/note.js', 'dist/note.js', 'shut/note.md', 'listed/note.md']) write(`tree/${file}`)
    fs.symlinkSync(at('tree/a'), at('tree/link'))
    fs.symlinkSync(at('tree/gone-note'), at('tree/broken-note'))
    pipe('tree/pipe-note')
    fs.chmodSync(at('tree/shut'), 0)
    fs.chmodSync(at('tree/listed'), 0o400)
    const folders = reads()
    try {
        const found = await folders.filesNamed(at('tree'), 'NoTe')
        expect(found.map(({ relativePath }) => relativePath)).toEqual(['.note-dot', 'a/deep/NOTE-2.md', 'b/Note.md', 'link/deep/NOTE-2.md', 'notes/plain.txt'])
        expect(found[1]).toEqual({ path: at('tree/a/deep/NOTE-2.md'), relativePath: 'a/deep/NOTE-2.md', name: 'NOTE-2.md' })
        expect(found).toEqual(filesNamed({ folder: at('tree'), query: 'NoTe' }))
    } finally {
        fs.chmodSync(at('tree/shut'), 0o755)
        fs.chmodSync(at('tree/listed'), 0o755)
    }
    for (let n = 0; n < 120; n++) write(`many/file-${String(n).padStart(3, '0')}`)
    expect((await folders.filesNamed(at('many'), 'file')).map(({ name }) => name)).toEqual(Array.from({ length: 100 }, (_, n) => `file-${String(n).padStart(3, '0')}`))
    expect(await folders.filesNamed(at('many'), '')).toEqual([])
    expect(await folders.filesNamed(at('none'), 'file')).toEqual([])
})

test('T2081 a folder that is not listed holds up only its own search, and a search that is given up ends', async () => {
    write('fine/note.md')
    pipe('slow.held/door')
    const folders = reads()
    const newer = new AbortController()
    const searching = folders.filesNamed(root, 'zzz', newer.signal).then(() => 'answered', (error: Error) => error.name)
    await new Promise((resolve) => setTimeout(resolve, LATE_MS / 2))
    const other = await took(folders.filesNamed(at('fine'), 'note'))
    expect(other.value).toHaveLength(1)
    expect(other.ms).toBeLessThan(QUICK_MS)
    expect(folders.helpers).toBe(2)
    newer.abort()
    expect(await searching).toBe('AbortError')
    await expect.poll(() => folders.helpers, { timeout: 3000 }).toBe(1)
})

/** What the app counted while it read each new file whole. */
function linesAsBefore(file: string): { additions: number; binary: boolean } {
    try {
        const content = fs.readFileSync(file)
        const binary = content.includes(0)
        return { binary, additions: binary ? 0 : content.toString('utf-8').split('\n').length }
    } catch {
        return { additions: 0, binary: false }
    }
}

test('T2081 the lines of new files are counted as before, whatever is in them', async () => {
    const MB = 1024 * 1024
    const contents: Record<string, string | Buffer> = {
        empty: '', one: 'a', ended: 'a\n', crlf: 'a\r\nb\r\n', korean: '한글\n둘째 줄\n', blank: '\n\n\n', zero: Buffer.from([65, 0, 10]),
        'zero after a megabyte': Buffer.concat([Buffer.alloc(MB + 10, 'a\n'), Buffer.from([0])]), 'no utf-8': Buffer.from([0xe3, 10, 0xff, 10, 0xed, 0xa0, 10]),
        'three megabytes': Buffer.alloc(3 * MB, 'line\n'), 'an end on the edge': Buffer.concat([Buffer.alloc(MB - 1, 'a'), Buffer.from('\n')])
    }
    const files = Object.keys(contents)
    for (const [name, content] of Object.entries(contents)) write(`new/${name}`, content)
    fs.symlinkSync(at('new/korean'), at('new/link'))
    fs.symlinkSync(at('nowhere'), at('new/broken'))
    fs.mkdirSync(at('new/folder'))
    write('new/locked')
    fs.chmodSync(at('new/locked'), 0)
    files.push('link', 'broken', 'folder', 'locked', 'vanished')
    const expected = files.map((file) => linesAsBefore(at('new', file)))
    expect(await reads().newFileLines(at('new'), files)).toEqual(expected)
    expect(expected.map(({ additions }) => additions).slice(0, 6)).toEqual([1, 1, 2, 3, 3, 4])
    expect(expected.filter(({ binary }) => binary)).toHaveLength(2)
    expect(await reads().newFileLines(at('new'), [])).toEqual([])
})

test('T2081 new files that do not open are left at zero, and the others keep their lines', async () => {
    require(HELD)
    const files = ['a', 'b', 'c', 'd', 'e'].map((name) => path.basename(write(`new/${name}`, 'one\ntwo')))
    const held = ['x.held', 'y.held'].map((name) => path.basename(pipe(`new/${name}`)))
    const counted = await took(newFileLines({ folder: at('new'), files: [...held, ...files], stillMs: 300 }))
    expect(counted.value).toEqual([...held.map(() => ({ additions: 0, binary: false })), ...files.map(() => ({ additions: 2, binary: false }))])
    expect(counted.ms).toBeLessThan(1500)
})

test('T2081 a repository inside the folder is one new entry without lines', async () => {
    const outer = newRepo(at('outer'))
    newRepo(at('outer/inner'))
    const untracked = git(outer, 'ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)
    expect(untracked).toEqual(['inner/'])
    expect(await reads().newFileLines(outer, untracked)).toEqual([linesAsBefore(at('outer/inner/'))])
})

test('T2081 what the app ends when it quits: every helper, also one that stands in open(), and none starts after', async () => {
    const places = home()
    pipe('project/.claude/commands/slow.held.md')
    const folders = reads()
    void folders.commands({ ...places, agent: 'claude', cwd: at('project') })
    await folders.branch(newRepo(at('repo')))
    expect(folders.helpers).toBe(2)
    folders.end()
    await expect.poll(() => folders.helpers, { timeout: 2000 }).toBe(0)
    await expect(folders.branch(at('repo'))).rejects.toMatchObject({ code: 'file_not_opened' })
    expect(folders.helpers).toBe(0)
})

test('T2081 a window\'s searches: one takes the place of its namesake only, and nothing is kept of what ended', () => {
    const window = Object.assign(new EventEmitter(), { isDestroyed: () => false })
    const searches = new WindowSearches()
    const [box, a, b] = [searches.start(window), searches.start(window, 'chat-1'), searches.start(window, 'chat-2')]
    const newer = searches.start(window)
    expect([box, a, b, newer].map(({ aborted }) => aborted)).toEqual([true, false, false, false])
    searches.finish(window, box)
    searches.cancel(window, 'chat-1')
    expect([a, b, newer].map(({ aborted }) => aborted)).toEqual([true, false, false])
    searches.finish(window, newer)
    window.emit('destroyed')
    expect(b.aborted).toBe(true)
    expect([searches.size, window.listenerCount('destroyed')]).toEqual([0, 0])
})

test('T2081 a list that leaves something out is not kept: once the files open, the next ask has them all, and asking on piles up no helpers', async () => {
    const places = home()
    const slow = pipe('project/.claude/commands/slow.held.md')
    const folders = reads()
    const list = createChatCommandLister({ home: places.home, claudeConfigDir: () => places.config, codexHome: () => places.codexHome }, (asked) => folders.commands(asked))
    const ask = () => list('claude', at('project'))
    let most = 0
    const looking = setInterval(() => (most = Math.max(most, folders.helpers)), 10)
    for (let round = 0; round < 4; round++) {
        const [one, two] = [ask(), ask()]
        expect(two, 'asked for meanwhile').toBe(one)
        expect((await one)[0].source).toBe('notice')
    }
    clearInterval(looking)
    expect(most, 'the one that waits, and one that is just ending').toBeLessThanOrEqual(2)

    doors.splice(doors.indexOf(slow), 1)
    fs.unlinkSync(slow)
    const whole = await ask()
    expect(whole.map(({ source }) => source)).not.toContain('notice')
    expect(whole).toEqual(listChatCommands({ ...places, agent: 'claude', cwd: at('project') }))
    expect(await ask(), 'and that one is kept').toBe(whole)
})

test('T2081 a folder named from where the app stands is the same one in the helper', async () => {
    const places = home()
    const folders = reads()
    const stood = process.cwd()
    process.chdir(root)
    try {
        const listed = await folders.commands({ ...places, agent: 'claude', cwd: 'project' })
        expect(listed.map(({ name }) => name)).toContain('ours')
        expect(listed).toEqual(listChatCommands({ ...places, agent: 'claude', cwd: 'project' }))
    } finally {
        process.chdir(stood)
    }
})

test('T2081 with every helper taken, the next one goes where the fewest wait, and one that is free is used again', async () => {
    const started: Array<EventEmitter & { asked: number[]; answer: () => void }> = []
    const start = (): ChildProcess => {
        const asked: number[] = []
        const child: any = Object.assign(new EventEmitter(), {
            pid: 1, exitCode: null, signalCode: null, asked, unref: () => undefined,
            send: ({ id }: { id: number }) => asked.push(id),
            answer: () => child.emit('message', { id: asked.shift(), value: 'done' }),
            kill: () => Object.assign(child, { signalCode: 'SIGKILL' }).emit('exit')
        })
        started.push(child)
        return child
    }
    const pool = new FileHelpers({ start, waitMs: 5000, most: 1 })
    const asks = Array.from({ length: 6 }, () => pool.ask('any', {}))
    expect(started.map(({ asked }) => asked.length)).toEqual([1, 1, 2, 2])
    started[1].answer()
    expect(await asks[1]).toBe('done')
    expect(pool.helpers, 'kept: no other has room').toBe(4)
    asks.push(pool.ask('any', {}))
    expect(started.map(({ asked }) => asked.length), 'not behind the others').toEqual([1, 1, 2, 2])
    for (const child of started) while (child.asked.length) child.answer()
    expect(await Promise.all(asks)).toEqual(asks.map(() => 'done'))
    expect(pool.helpers, 'one is enough to rest').toBe(1)
    pool.endAll()
})
