import { test, expect } from '@playwright/test'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { BotService, type BotServiceDeps } from '../../src/main/BotService'
import { createBotHome } from '../../src/main/botHomes'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService } from '../../src/main/ControlApiService'
import { FILE_OPEN_WAIT_MS, NamedFiles, startHelper } from '../../src/main/namedFiles'
import { REMOTE_API_TIMEOUT_MS } from '../../src/main/RemoteControlApi'
import { TextHooks } from '../../src/main/TextHooks'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'

/** T2080 — a named file whose open() does not come back holds up nothing but its own request. */

const HELD = path.join(__dirname, 'fixtures/held-open.cjs')
const WAIT_MS = 1500
const QUICK_MS = 700
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

let root: string
const helpers: ChildProcess[] = []

test.beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2080-')))
})
test.afterEach(() => {
    for (const helper of helpers.splice(0)) helper.kill('SIGKILL')
    fs.rmSync(root, { recursive: true, force: true })
})

const held = (name = 'face'): string => {
    const file = path.join(root, `${name}.held`)
    execFileSync('mkfifo', [file])
    return file
}
const files = (waitMs = WAIT_MS): NamedFiles => new NamedFiles({ waitMs, start: () => startHelper(['--require', HELD]) })
const took = async <T>(work: Promise<T>): Promise<{ ms: number; value: T }> => {
    const from = performance.now()
    const value = await work
    return { ms: performance.now() - from, value }
}
const codeOf = (work: Promise<unknown>): Promise<string> => work.then(() => 'done', (error: { code?: string }) => error.code ?? String(error))
const readable = (file: string): Promise<unknown> => fs.promises.readFile(file)

function bots(named: NamedFiles): { service: BotService; home: string } {
    createBotHome(root, { name: 'event' })
    const deps = { root: () => root, sessions: () => [], itemCounts: () => ({ open: 0, needsYou: 0 }), files: named } as unknown as BotServiceDeps
    return { service: new BotService(deps), home: path.join(root, 'event') }
}

async function api(service: BotService): Promise<{ call: (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>; stop: () => Promise<unknown> }> {
    const kept = new Map<string, unknown>()
    const store = { get: (key: string) => kept.get(key), set: (key: string, value: unknown) => void kept.set(key, value) }
    const control = new ControlApiService({ store, bots: () => service, broadcast: () => undefined, terminals: { events: new EventEmitter() } } as never)
    const server = new ControlApiServer({ service: control, store, appVersion: 't2080', homeDir: path.join(root, 'api') } as never)
    expect(await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })).toMatchObject({ running: true })
    const { url, token } = JSON.parse(fs.readFileSync(path.join(root, 'api/control-api.json'), 'utf-8')) as { url: string; token: string }
    return {
        call: async (method, route, body) => {
            const response = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
            return { status: response.status, json: await response.json() }
        },
        stop: () => server.apply({ ...DEFAULT_CONTROL_API, enabled: false, port: 0 })
    }
}

test('T2080 while a bot picture is held, the API answers others; it is then refused with why and changes nothing, however late it opens', async () => {
    const { service, home } = bots(files())
    const { call, stop } = await api(service)
    const face = held()
    try {
        const before = fs.readFileSync(path.join(home, 'SOUL.md'), 'utf-8')
        const asking = took(call('POST', '/v1/bots/event/profile', { displayName: 'Late', picturePath: face }))
        const others: number[] = []
        for (let at = 0; at < 8; at++) {
            const health = await took(call('GET', '/v1/health'))
            expect(health.value.status).toBe(200)
            others.push(health.ms)
        }
        const named = await took(call('POST', '/v1/bots/event/profile', { displayName: 'Meanwhile' }))
        expect(Math.max(...others), 'health while it is held').toBeLessThan(QUICK_MS)
        expect(named.value.status).toBe(200)
        expect(named.ms, 'the same bot, while it is held').toBeLessThan(QUICK_MS)

        const { ms, value } = await asking
        expect(value).toMatchObject({ status: 409, json: { error: { code: 'file_not_opened', message: expect.stringMatching(/was not opened within 1\.5 seconds.*this or another file.*permission window.*Nothing was changed\.$/) } } })
        expect(ms).toBeGreaterThan(WAIT_MS - 50)
        expect(ms).toBeLessThan(WAIT_MS + QUICK_MS)

        const writer = spawn('/bin/sh', ['-c', 'exec cat "$1" > "$2"', 'sh', HELD, face])
        helpers.push(writer)
        await new Promise((resolve) => setTimeout(resolve, 400))
        expect(writer.exitCode, 'nobody opens the other end any more').toBeNull()
        expect(JSON.parse(fs.readFileSync(path.join(home, 'bot.json'), 'utf-8'))).toEqual({ displayName: 'Meanwhile' })
        expect(fs.readdirSync(home).filter((name) => name.startsWith('avatar'))).toEqual([])
        expect(fs.readFileSync(path.join(home, 'SOUL.md'), 'utf-8')).toBe(before)
    } finally {
        await stop()
    }
})

test('T2080 twelve held files take none of the app\'s file threads, other named files open, and no helper is left', async () => {
    const named = files()
    const faces = Array.from({ length: 12 }, (_, at) => held(`face-${at}`))
    const plain = path.join(root, 'plain.png')
    fs.writeFileSync(plain, PNG)
    const asking = faces.map((face) => codeOf(named.read({ path: face, most: 1000, links: false })))
    await named.realpath(plain)
    expect((await took(Promise.all(Array.from({ length: 8 }, () => readable(plain))))).ms, 'the app\'s own reads').toBeLessThan(QUICK_MS)
    const opened = await took(named.read({ path: plain, most: 1000, links: false }))
    expect(opened.value).toMatchObject({ kind: 'file', size: PNG.length })
    expect(opened.ms, 'another named file').toBeLessThan(QUICK_MS)
    expect(await Promise.all(asking)).toEqual(faces.map(() => 'file_not_opened'))
    await expect.poll(() => named.helpers, { timeout: 3000 }).toBe(0)
    expect(await named.read({ path: plain, most: 1000, links: false }), 'and the next one opens').toMatchObject({ kind: 'file' })
})

test('T2080 more held files than one helper has threads: at most four helpers, and all of them end', async () => {
    const named = files()
    const face = held()
    const asking = Array.from({ length: 80 }, () => codeOf(named.read({ path: face, most: 1000, links: false })))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(named.helpers).toBe(4)
    expect(new Set(await Promise.all(asking))).toEqual(new Set(['file_not_opened']))
    await expect.poll(() => named.helpers, { timeout: 3000 }).toBe(0)
})

test('T2080 helpers the system does not end: four at most, the next file is refused at once with why, and a freed one opens files again', async () => {
    const stuck: Array<EventEmitter & Partial<ChildProcess>> = []
    const start = (): ChildProcess => {
        const child = Object.assign(new EventEmitter(), { pid: 1, exitCode: null, signalCode: null, send: () => true, kill: () => true, unref: () => undefined })
        stuck.push(child as never)
        return child as never
    }
    const named = new NamedFiles({ waitMs: 50, start })
    const read = (): Promise<unknown> => named.read({ path: '/a.png', most: 1, links: false })
    for (let at = 0; at < 4; at++) expect(await codeOf(read())).toBe('file_not_opened')
    const refused = await took(read().catch((error: Error) => error.message))
    expect(refused.value).toMatch(/other files are still waiting to open.*permission window/)
    expect(refused.ms).toBeLessThan(40)
    expect(stuck).toHaveLength(4)
    Object.assign(stuck[0], { signalCode: 'SIGKILL' }).emit('exit')
    expect(named.helpers).toBe(3)
    void read().catch(() => undefined)
    expect(stuck, 'a fifth, in the place of the one that ended').toHaveLength(5)
})

/** Files of which this one is handed over only when `letGo` is called. */
function filesWithSlow(slow: string): { named: NamedFiles; letGo: () => void } {
    const named = files()
    const read = named.read.bind(named)
    let letGo = (): void => undefined
    const isLetGo = new Promise<void>((resolve) => (letGo = resolve))
    named.read = async (options) => {
        const file = await read(options)
        if (options.path === slow) await isLetGo
        return file
    }
    return { named, letGo }
}

test('T2080 a slow picture asked for first does not undo what was asked for after it', async () => {
    const slow = path.join(root, 'slow.png')
    const quick = path.join(root, 'quick.png')
    fs.writeFileSync(slow, PNG)
    fs.writeFileSync(quick, Buffer.concat([PNG, Buffer.from('later')]))
    const { named, letGo } = filesWithSlow(slow)
    const { service, home } = bots(named)
    const first = service.saveProfile('event', { displayName: 'First', picturePath: slow })
    await service.saveProfile('event', { picturePath: quick })
    letGo()
    await first
    expect(fs.readFileSync(path.join(home, 'avatar.png')).equals(fs.readFileSync(quick))).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(home, 'bot.json'), 'utf-8')).displayName, 'what nobody changed after it is saved').toBe('First')
})

test('T2080 a slow picture that was asked for again and whose bot is gone since: there is no such bot', async () => {
    const [slow, quick] = ['slow.png', 'quick.png'].map((name) => path.join(root, name))
    for (const file of [slow, quick]) fs.writeFileSync(file, PNG)
    const { named, letGo } = filesWithSlow(slow)
    const { service, home } = bots(named)
    const first = codeOf(service.saveProfile('event', { picturePath: slow }))
    await service.saveProfile('event', { picturePath: quick })
    fs.rmSync(home, { recursive: true })
    letGo()
    expect(await first).toBe('bot_not_found')
    expect(fs.existsSync(home)).toBe(false)
})

test('T2080 what a picture\'s file may be is told from the opened file: links, folders, pipes, too large and missing are refused as before', async () => {
    const { service, home } = bots(files())
    const real = path.join(root, 'real.png')
    fs.writeFileSync(real, PNG)
    const link = path.join(root, 'link.png')
    fs.symlinkSync(real, link)
    const pipe = path.join(root, 'pipe.png')
    execFileSync('mkfifo', [pipe])
    const large = path.join(root, 'large.png')
    fs.writeFileSync(large, '')
    fs.truncateSync(large, 200 * 1024 * 1024)
    for (const picturePath of [link, pipe, large, root, path.join(root, 'none.png'), 'real.png', 7, null]) {
        expect(await codeOf(service.saveProfile('event', { displayName: 'New', picturePath })), String(picturePath)).toBe('bad_picture')
    }
    expect(fs.existsSync(path.join(home, 'bot.json'))).toBe(false)
    await service.saveProfile('event', { picturePath: real })
    expect(fs.readFileSync(path.join(home, 'avatar.png')).equals(PNG)).toBe(true)
})

test('T2080 a hook whose file is held: the hooks are listed with why, another is changed at once, and its text is not saved', async () => {
    const kept = new Map<string, unknown>()
    const note = path.join(root, 'note.held')
    fs.writeFileSync(note, 'words')
    const hooks = new TextHooks({
        store: { get: (key) => kept.get(key), set: (key, value) => void kept.set(key, structuredClone(value)) },
        root: path.join(root, '.climanager'), home: root, ownFolders: () => [], sessions: () => [], install: () => ({}), onChange: () => undefined, files: files()
    })
    const person = { via: 'app' as const }
    const made = await hooks.changeWithFiles({ change: 'create', input: { name: 'Note', for: { all: true }, text: '@~/note.held' } }, person)
    const other = await hooks.changeWithFiles({ change: 'create', input: { name: 'Other', for: { all: true }, text: 'x' } }, person)
    expect([made.ok, other.ok]).toEqual([true, true])
    fs.rmSync(note)
    held('note')

    const listing = took(hooks.stateWithFiles())
    const changed = await took(hooks.changeWithFiles({ change: 'update', id: (other as { id: string }).id, input: { text: 'y' } }, person))
    expect(changed.value.ok).toBe(true)
    expect(changed.ms).toBeLessThan(QUICK_MS)
    const { ms, value } = await listing
    expect(ms).toBeLessThan(WAIT_MS * 2 + QUICK_MS)
    expect(value.hooks.map((hook) => [hook.text, hook.files.map((file) => file.problem)])).toEqual([['@~/note.held', [expect.stringContaining('permission window')]], ['y', []]])
    expect(await hooks.changeWithFiles({ change: 'create', input: { name: 'Late', for: { all: true }, text: '@~/note.held' } }, person)).toMatchObject({ ok: false, message: expect.stringMatching(/^~\/note\.held was not opened/) })
    expect((kept.get('textHooks') as unknown[]).length).toBe(2)
})

test('T2080 a hook\'s file swapped for a link to a key after it was checked is not read', async () => {
    fs.mkdirSync(path.join(root, '.ssh'))
    fs.writeFileSync(path.join(root, '.ssh/id_ed25519'), 'KEY')
    const note = path.join(root, 'note.md')
    fs.writeFileSync(note, 'words')
    const named = files()
    const realpath = named.realpath.bind(named)
    named.realpath = async (file) => {
        const real = await realpath(file)
        fs.rmSync(note)
        fs.symlinkSync(path.join(root, '.ssh/id_ed25519'), note)
        return real
    }
    const hooks = new TextHooks({
        store: { get: () => undefined, set: () => undefined }, root: path.join(root, '.climanager'), home: root,
        ownFolders: () => [], sessions: () => [], install: () => ({}), onChange: () => undefined, files: named
    })
    expect(await hooks.changeWithFiles({ change: 'create', input: { name: 'Note', for: { all: true }, text: '@~/note.md' } }, { via: 'app' }))
        .toMatchObject({ ok: false, message: '~/note.md is not a file.' })
})

test('T2080 the wait ends well before that of another Mac asking', () => {
    expect(FILE_OPEN_WAIT_MS).toBeLessThan(REMOTE_API_TIMEOUT_MS / 2)
})
