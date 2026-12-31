import { test, expect } from '@playwright/test'
import { spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { FileNotOpenedError, NamedFiles } from '../../src/main/namedFiles'
import { TextHooks } from '../../src/main/TextHooks'

/** T2080 — opening named files in a helper takes time: what is answered and saved stays what it was when it took none. */

let root: string
test.beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2080-before-')))
})
test.afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
})

const PERSON = { via: 'app' as const }
const write = (name: string, text: string): void => fs.writeFileSync(path.join(root, name), text)

/** Hooks whose files answer only when let go, for the names in `slow`. */
function hooksWith(slow: string[] = [], kept = new Map<string, unknown>()) {
    const named = new NamedFiles()
    const waiting: Array<() => void> = []
    const realpath = named.realpath.bind(named)
    named.realpath = async (file) => {
        if (slow.includes(path.basename(file))) await new Promise<void>((resolve) => waiting.push(resolve))
        return realpath(file)
    }
    const hooks = new TextHooks({
        store: { get: (key) => structuredClone(kept.get(key)), set: (key, value) => void kept.set(key, structuredClone(value)) },
        group: { me: () => 'a', group: () => ({ id: 'g', members: ['a', 'b'] }) },
        root: path.join(root, '.climanager'), home: root, ownFolders: () => [], sessions: () => [], install: () => ({}), onChange: () => undefined, files: named
    })
    const change = (request: Omit<Parameters<TextHooks['change']>[0], 'input'> & { input?: Record<string, unknown> }) => hooks.changeWithFiles({ input: {}, ...request }, PERSON)
    const add = async (name: string, text: string, more: Record<string, unknown> = {}): Promise<string> => {
        const made = await change({ change: 'create', input: { name, text, for: { all: true }, ...more } })
        if (!made.ok) throw new Error(made.message)
        return made.id
    }
    const waits = (count = 1) => expect.poll(() => waiting.length).toBeGreaterThanOrEqual(count)
    return { kept, hooks, change, add, waits, letGo: () => waiting.splice(0).forEach((go) => go()), hook: (id: string) => hooks.state().hooks.find((one) => one.id === id)! }
}

test('T2080 an edit that waited for its file does not write over one saved meanwhile, and says so', async () => {
    write('slow.md', 'slow')
    const { add, change, waits, letGo, hook } = hooksWith(['slow.md'])
    const id = await add('Note', 'first')
    const early = change({ change: 'update', id, input: { text: '@~/slow.md' } })
    await waits()
    expect(await change({ change: 'update', id, input: { text: 'newer' } })).toMatchObject({ ok: true })
    letGo()
    expect(await early).toMatchObject({ ok: false, status: 409 })
    expect(hook(id).text).toBe('newer')
})

test('T2080 an edit that waited for its file keeps what others changed beside it', async () => {
    write('slow.md', 'slow')
    const { add, change, waits, letGo, hook } = hooksWith(['slow.md'])
    const id = await add('Note', 'first')
    const early = change({ change: 'update', id, input: { text: '@~/slow.md' } })
    await waits()
    expect(await change({ change: 'update', id, input: { enabled: false } })).toMatchObject({ ok: true })
    letGo()
    expect(await early).toMatchObject({ ok: true })
    expect(hook(id)).toMatchObject({ text: '@~/slow.md', enabled: false })
})

test('T2080 a hook removed while an edit waited for its file stays removed', async () => {
    write('slow.md', 'slow')
    const { add, change, waits, letGo, hook } = hooksWith(['slow.md'])
    const id = await add('Note', 'first')
    const early = change({ change: 'update', id, input: { text: '@~/slow.md' } })
    await waits()
    await change({ change: 'remove', id })
    letGo()
    expect(await early).toMatchObject({ ok: false })
    expect(hook(id).change.what).toBe('removed')
})

test('T2080 the same hook asked for twice by an agent while its file waits is added once', async () => {
    write('slow.md', 'slow')
    const { hooks, waits, letGo } = hooksWith(['slow.md'])
    const ask = () => hooks.changeWithFiles({ change: 'create', input: { name: 'Note', text: '@~/slow.md', for: { all: true } } }, { via: 'api', by: 'agent' })
    const both = [ask(), ask()]
    await waits(2)
    letGo()
    const [one, two] = await Promise.all(both)
    expect([one.ok, two.ok]).toEqual([true, true])
    expect((one as { id: string }).id).toBe((two as { id: string }).id)
    expect(hooks.state().hooks).toHaveLength(1)
})

test('T2080 the files checked are those of the text as it is when the hook is saved', async () => {
    write('slow.md', 'slow')
    write('other.md', 'other')
    const { add, change, waits, letGo, hook } = hooksWith(['slow.md'])
    const making = add('Note', '@~/slow.md')
    await waits()
    letGo()
    const id = await making
    const widened = change({ change: 'update', id, input: { macs: 'group' } })
    await waits()
    expect(await change({ change: 'update', id, input: { text: '@~/other.md' } })).toMatchObject({ ok: true })
    letGo()
    expect(await widened).toMatchObject({ ok: true })
    expect(hook(id)).toMatchObject({ text: '@~/other.md', macs: 'group' })
})

test('T2080 the answer to an edit tells of its own files, also when the hook was changed again before it came', async () => {
    write('good.md', 'four')
    write('held.md', 'held')
    const before = hooksWith()
    const id = await before.add('Note', '@~/good.md')
    await before.add('Other', '@~/held.md')
    const { hooks, change, waits, letGo } = hooksWith(['held.md'], before.kept)
    const saved = await change({ change: 'update', id, input: { enabled: false } })
    const answer = hooks.resultWithFiles(saved)
    await waits()
    expect(await change({ change: 'update', id, input: { enabled: true } })).toMatchObject({ ok: true })
    letGo()
    const result = await answer
    expect(result).toMatchObject({ ok: true, hook: { enabled: false, files: [{ path: '~/good.md', characters: 4 }] } })
    expect(JSON.stringify(result)).not.toContain('not been read')
})

test('T2080 a folder that may not be read is told apart from a file, and a file too large to add before it is opened', async () => {
    test.skip(process.getuid?.() === 0, 'root reads everything')
    fs.mkdirSync(path.join(root, 'locked'), { mode: 0o000 })
    try {
        write('sealed.md', 'x'.repeat(50_000))
        fs.chmodSync(path.join(root, 'sealed.md'), 0o000)
        const { change } = hooksWith()
        const refused = async (text: string) => (await change({ change: 'create', input: { name: 'n', for: { all: true }, text } })) as { message?: string }
        expect((await refused('@~/locked')).message).toBe('~/locked is not a file.')
        expect((await refused('@~/sealed.md')).message).toBe('~/sealed.md is larger than 40 KB.')
        const named = new NamedFiles()
        expect(await named.read({ path: path.join(root, 'locked'), most: 12, links: false, headOnly: true })).toEqual({ kind: 'other' })
    } finally {
        fs.chmodSync(path.join(root, 'locked'), 0o700)
    }
})

test('T2080 what this app was started with does not reach the helper', async () => {
    write('note.md', 'words')
    const before = process.env.NODE_OPTIONS
    process.env.NODE_OPTIONS = `--require ${JSON.stringify(path.join(root, 'nowhere.cjs'))}`
    try {
        const read = await new NamedFiles({ waitMs: 3000 }).read({ path: path.join(root, 'note.md'), most: 100, links: false }).catch((error: Error) => error.message)
        expect(read).toMatchObject({ kind: 'file', size: 5 })
    } finally {
        if (before === undefined) delete process.env.NODE_OPTIONS
        else process.env.NODE_OPTIONS = before
    }
})

/** The app does nothing else for this long: no timer runs and no answer is taken. */
const busyFor = (ms: number): void => {
    const until = performance.now() + ms
    while (performance.now() < until);
}

for (const [size, bytes] of [['small', 5], ['8 MB', 8 * 1024 * 1024]] as const) {
    test(`T2080 the app is busy for longer than the wait: a ${size} file that was read meanwhile is not refused`, async () => {
        write('note.md', 'x'.repeat(bytes))
        const named = new NamedFiles({ waitMs: 1000 })
        const read = () => named.read({ path: path.join(root, 'note.md'), most: bytes, links: false })
        await read()
        const at = [read(), new Promise((resolve) => setTimeout(resolve, 5)).then(read)]
        busyFor(1500)
        expect((await Promise.all(at)).map((file) => file.kind)).toEqual(['file', 'file'])
        const late = read()
        await new Promise((resolve) => setImmediate(resolve))
        busyFor(1500)
        expect(await late).toMatchObject({ kind: 'file', size: bytes })
    })
}

for (const block of [0, 260, 1000]) {
    test(`T2080 a file that never opens is refused while the app is busy for ${block} ms at a time`, async () => {
        const silent = () => spawn(process.execPath, ['-e', 'process.on("message", () => {})'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' })
        const named = new NamedFiles({ waitMs: 1000, start: silent })
        const from = performance.now()
        const busy = block ? setInterval(() => busyFor(block), 5) : undefined
        try {
            const answer = await Promise.race([named.realpath('/note.md').catch((error) => error), new Promise((resolve) => setTimeout(resolve, 6000, 'no answer'))])
            const took = performance.now() - from
            console.log(`[t2080] busy ${block} ms at a time: ${Math.round(took)} ms`)
            expect(answer).toBeInstanceOf(FileNotOpenedError)
            // twice the wait, and the two blocks that the last looks may come after
            expect(took).toBeLessThan(2000 + 2 * block + 500)
        } finally {
            clearInterval(busy)
        }
    })
}
