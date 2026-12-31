import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { HostCatalog } from '../../src/main/HostCatalog'
import { MacGroup, MAC_GROUP_KEY } from '../../src/main/group/MacGroup'
import { TextHooks } from '../../src/main/TextHooks'
import { TextHookShare } from '../../src/main/TextHookShare'
import { installTextHooks } from '../../src/main/textHookInstall'
import { liveRows } from '../../src/shared/macGroup'
import type { HostCatalogRow } from '../../src/shared/hostCatalog'
import { TEXT_HOOK_SCRIPT_NAME, textHookNamesIn } from '../../src/shared/textHooks'

/**
 * T1884 — the hooks of a group over a restart of the app: this Mac's id is read from the disk before the hooks are tidied
 * up. The steps run here are the ones of src/main/index.ts, in its order; what is saved counts, also with two apps on the
 * same settings. T1885 is the same in two apps.
 */

const STUDIO = 'mac-studio-0001'
const GROUP = 'group-family'
const person = { via: 'app' as const }
const LEAD: HostCatalogRow = { id: 'lead', name: 'Lead', workspaceName: 'Work', sessionFolder: null, role: null, tags: [], openedBy: null, from: null, state: 'idle', awaitingInput: false, lastLine: '', lastOutputAt: 0, bot: null }
const OWN_LINE = { hooks: [{ command: 'echo own', type: 'command' }] }

let root: string
let catalogs: HostCatalog[]
test.beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1884-')))
    catalogs = []
})
test.afterEach(() => {
    for (const catalog of catalogs) catalog.stop()
    fs.rmSync(root, { recursive: true, force: true })
})

function startSteps(): string[] {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
    const start = source.slice(source.indexOf('app.whenReady().then('))
    const steps = [...start.matchAll(/^ +(?:await )?(fixPath|hostCatalog\.loadId|macGroup\.load|textHooks\.load|validateCliSessionIds|textHooks\.start|hostCatalog\.start)\(\)$/gm)].map((match) => match[1])
    expect(steps).toEqual(expect.arrayContaining(['fixPath', 'validateCliSessionIds', 'textHooks.start', 'hostCatalog.start']))
    return steps
}

/** One Mac's disk; each `launch` is the app started on it, with every other Mac off. */
function mac(name: string) {
    const home = path.join(root, name)
    const settingsPath = path.join(home, '.claude', 'settings.json')
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(settingsPath, JSON.stringify({ hooks: { SessionStart: [OWN_LINE] } }))
    const kept = new Map<string, unknown>()
    const sessions = ['lead']
    const disk: { isThere: boolean; onRead?: () => void } = { isThere: true }
    /** Studio's own list while it is on. */
    const studio: { catalog: HostCatalog | null } = { catalog: null }
    const setMembers = (ids: string[]): void => {
        const rows = ids.map((id) => ({ id, name: id, version: 1, at: 1, by: STUDIO }))
        kept.set(MAC_GROUP_KEY, ids.length ? { group: { id: GROUP, rows }, me: ids[0] } : { group: null, me: null })
    }
    const launch = () => {
        let reads = 0
        let known = [...sessions]
        /** As electron-store says it: this app hears of the sessions when it saves something itself. */
        const afterSaving = (): void => {
            if (isDeepStrictEqual(known, sessions)) return
            known = [...sessions]
            hooks.sessionsChanged()
        }
        const put = (entries: Record<string, unknown>): void => {
            for (const [key, value] of Object.entries(entries)) kept.set(key, structuredClone(value))
            afterSaving()
        }
        const store = {
            get: (key: string) => {
                disk.onRead?.()
                return disk.isThere ? structuredClone(kept.get(key)) : undefined
            },
            set: (key: string, value: unknown) => put({ [key]: value })
        }
        const readAll = (): Record<string, unknown> | null => {
            reads += 1
            disk.onRead?.()
            return disk.isThere ? structuredClone(Object.fromEntries(kept)) : null
        }
        const catalog = new HostCatalog({
            dir: path.join(home, 'host-catalog'), hosts: () => [{ hostId: 'h-studio', target: 'studio', name: 'Studio' }], visible: () => true, sessionsHere: () => [], ownRows: () => sessions.map((id) => ({ ...LEAD, id, name: id })),
            dismissed: () => [], macName: () => name, onChange: () => undefined, pollMs: 60_000,
            call: async (_host, request) => {
                if (!studio.catalog) throw new Error('that Mac is off')
                return { status: 200, body: Buffer.from(JSON.stringify(studio.catalog.answer(JSON.parse(request.body!.toString())))) }
            }
        })
        catalogs.push(catalog)
        const group = new MacGroup({
            store, me: () => catalog.me, macs: () => [], reached: () => [], ownLogins: () => ({ to: [] }), ask: async () => null, tell: async () => undefined, onRange: () => undefined, onChange: () => undefined
        })
        const hooks: TextHooks = new TextHooks({
            store, readAll, commit: put,
            group: { me: () => catalog.me.id, group: (saved) => {
                const now = saved === undefined || !group.groupIn ? group.group : group.groupIn(saved)
                return now && { id: now.id, members: liveRows(now).map((row) => row.id) }
            } },
            home, root: path.join(home, '.climanager'), ownFolders: () => [], sessions: () => sessions.map((id) => ({ id, name: id })),
            install: (on, script) => installTextHooks({ on, script, settingsPath, backup: path.join(home, 'backup') }), onChange: () => undefined
        })
        const opens = (id: string): void => {
            sessions.push(id)
            afterSaving()
        }
        const closes = (id: string): void => {
            sessions.splice(sessions.indexOf(id), 1)
            afterSaving()
        }
        return { catalog, group, hooks, opens, closes, reads: () => reads }
    }
    const settings = (): unknown[] => JSON.parse(fs.readFileSync(settingsPath, 'utf8')).hooks.SessionStart
    /** The hooks a conversation of that session gets after a compaction now. */
    const names = (session = 'lead'): string[] => {
        if (settings().length === 1) return []
        const script = path.join(home, '.climanager', 'hooks', TEXT_HOOK_SCRIPT_NAME)
        return textHookNamesIn(execFileSync('/bin/sh', [script, 'compact'], { encoding: 'utf8', env: { HOME: home, CLIMANAGER_SESSION_ID: session, PATH: '/bin:/usr/bin' } }))
    }
    /** The app starts: what a conversation gets after each step. `meanwhile`: what another app on this disk does before it ends, as this one is at `step`. */
    const restart = async (meanwhile?: () => unknown, step = 'fixPath') => {
        const others = [...catalogs]
        const app = launch()
        const isFirst = async (): Promise<void> => {
            await meanwhile?.()
            for (const catalog of [...others, ...catalogs.filter((one) => one !== app.catalog)]) catalog.stop()
        }
        const steps: Record<string, () => unknown> = {
            fixPath: () => undefined,
            'macGroup.load': () => app.group.load(),
            'textHooks.load': () => app.hooks.load(),
            'hostCatalog.loadId': () => app.catalog.loadId(),
            validateCliSessionIds: () => app.hooks.sessionsChanged(),
            'textHooks.start': () => app.hooks.start(),
            'hostCatalog.start': () => app.catalog.start()
        }
        const after: Array<readonly [string, string[]]> = []
        for (const at of startSteps()) {
            if (at === step) await isFirst()
            await steps[at]()
            after.push([at, names()])
        }
        if (step === 'ready') {
            await app.catalog.tick()
            await isFirst()
        }
        return { ...app, after }
    }
    return { sessions, disk, setMembers, studio, kept, launch, restart, names, settings }
}

async function bookInAGroup() {
    const book = mac('Book')
    const { catalog } = book.launch()
    catalog.start()
    await catalog.tick()
    catalog.stop()
    const id = catalog.me.id
    book.setMembers([id, STUDIO])
    const first = book.launch()
    first.catalog.start()
    await first.catalog.tick()
    return { book, first, id }
}

function studioWith(to: string): TextHooks {
    const kept = new Map<string, unknown>()
    const home = path.join(root, 'Studio')
    const hooks = new TextHooks({
        store: { get: (key) => kept.get(key), set: (key, value) => { kept.set(key, structuredClone(value)) } },
        group: { me: () => STUDIO, group: () => ({ id: GROUP, members: [to, STUDIO] }) },
        home, root: path.join(home, '.climanager'), ownFolders: () => [], sessions: () => [], install: () => ({}), onChange: () => undefined
    })
    expect(hooks.create({ name: 'From Studio', text: 'Check the build.', for: { all: true }, macs: 'group' }, person).ok).toBe(true)
    return hooks
}
const fromStudio = (to: string) => studioWith(to).snapshot(to)

/** Studio and that app reach each other: what TextHookShare does then, on both sides. */
async function connect(studio: TextHooks, book: TextHooks, to: string): Promise<string> {
    const group = () => ({ id: GROUP, members: [to, STUDIO] })
    const sideOf = (hooks: TextHooks, me: string, connectTo: (id: string) => Promise<Awaited<ReturnType<ConstructorParameters<typeof TextHookShare>[0]['connect']>>>) => new TextHookShare({
        me: () => me, group, receiving: () => hooks.receiving(), snapshot: (id) => hooks.snapshot(id), receipt: (id) => hooks.receipt(id), accept: (id, list) => hooks.accept(id, list), connect: connectTo
    })
    const there = sideOf(book, to, async () => null)
    const here = sideOf(studio, STUDIO, async () => ({ ...there.hello(STUDIO), send: async (list) => there.receive(STUDIO, list) }))
    await here.tick()
    return here.status(to)
}

test('T1884 a hook of another Mac is there at every step of a restart, with that Mac off', async () => {
    const { book, first, id } = await bookInAGroup()
    expect(first.hooks.accept(STUDIO, fromStudio(id))).toBe(true)
    expect(book.names()).toEqual(['From Studio'])
    const copies = structuredClone(book.kept.get('textHookCopies'))
    for (let time = 0; time < 2; time += 1) {
        const { catalog, hooks, after } = await book.restart()
        expect(catalog.me.id).toBe(id)
        for (const [step, names] of after) expect(names, step).toEqual(['From Studio'])
        expect(book.kept.get('textHookCopies')).toEqual(copies)
        expect(hooks.state().hooks).toMatchObject([{ name: 'From Studio', ownerId: STUDIO }])
    }
})

test('T1884 a hook this Mac made for the group is there at every step too', async () => {
    const { book, first } = await bookInAGroup()
    expect(first.hooks.create({ name: 'From here', text: 'Read the notes.', for: { all: true }, macs: 'group' }, person).ok).toBe(true)
    expect(book.names()).toEqual(['From here'])
    for (const [step, names] of (await book.restart()).after) expect(names, step).toEqual(['From here'])
})

for (const [what, leave] of [['this Mac left the group', () => []], ['that Mac left it', (id: string) => [id, 'mac-mini-0001']]] as const) {
    test(`T1884 ${what} while the app was closed: its copies go at the start`, async () => {
        const { book, first, id } = await bookInAGroup()
        expect(first.hooks.accept(STUDIO, fromStudio(id))).toBe(true)
        first.catalog.stop()
        book.setMembers(leave(id))
        const { hooks } = await book.restart()
        expect(hooks.state().hooks).toEqual([])
        expect(book.kept.get('textHookCopies')).toMatchObject({ lists: [] })
        expect(book.settings()).toEqual([OWN_LINE])
    })
}

test('T1884 the id before the start is the one that is kept, also with no list on the disk yet or one that does not read', async () => {
    const book = mac('Book')
    const file = path.join(root, 'Book', 'host-catalog', 'store.json')
    const idOf = async (): Promise<string[]> => {
        const { catalog } = book.launch()
        catalog.loadId()
        const early = catalog.me.id
        catalog.start()
        await catalog.tick()
        catalog.stop()
        return [early, catalog.me.id, JSON.parse(fs.readFileSync(file, 'utf8')).store.me.id]
    }
    const first = await idOf()
    expect(new Set(first).size).toBe(1)
    expect(await idOf()).toEqual(first)
    fs.writeFileSync(file, '{"store":')
    const next = await idOf()
    expect(new Set(next).size).toBe(1)
    expect(next[0]).not.toBe(first[0])
})

/** Two apps on the same settings: what the first one does before it ends, and what the second one does then. */
const EVERY = ['From Studio', 'From here', 'Local']
const NO_COPY = ['From here', 'Local']
type Pair = Awaited<ReturnType<typeof withThreeHooks>>
const CHANGES: Record<string, { does(pair: Pair): unknown; left: string[]; again?: string[]; alone?: true }> = {
    'hears of a session of another Mac': { left: EVERY, does: async ({ book, first, studioRows }) => {
        studioRows.push({ ...LEAD, id: 'late', name: 'Late' })
        book.studio.catalog!.ownChanged()
        await first.catalog.retry()
    } },
    'opens two sessions and closes one': { left: EVERY, does: ({ first }) => {
        for (const id of ['short', 'stays']) first.opens(id)
        first.closes('short')
    } },
    'stops receiving': { left: NO_COPY, does: ({ first }) => first.hooks.setReceiving(false) },
    'stops receiving and receives again': { left: NO_COPY, again: EVERY, does: ({ first }) => {
        first.hooks.setReceiving(false)
        first.hooks.setReceiving(true)
    } },
    'turns one received hook off': { left: NO_COPY, does: ({ first, received }) => expect(first.hooks.setMuted(STUDIO, received, true)).toBe(true) },
    'makes a hook for the group': { left: [...EVERY, 'Made'].sort(), does: ({ first }) => first.hooks.create(forGroup('Made'), person) },
    'changes its hook for the group': { left: ['From Studio', 'Local', 'Renamed'], does: ({ first, own }) => first.hooks.update(own, { name: 'Renamed' }, person) },
    'turns its hook for the group off': { left: ['From Studio', 'Local'], does: ({ first, own }) => first.hooks.update(own, { enabled: false }, person) },
    'removes its hook for the group': { left: ['From Studio', 'Local'], does: ({ first, own }) => first.hooks.remove(own, person) },
    'leaves the group': { left: ['Local'], does: ({ book }) => {
        book.setMembers([])
        started(book)
    } },
    'joins a group': { alone: true, left: ['From Studio', 'Local'], does: ({ book, id, studio }) => {
        book.setMembers([id, STUDIO])
        expect(started(book).hooks.accept(STUDIO, studio.snapshot(id))).toBe(true)
    } }
}
const WHEN = { 'before its login shell is done': 'fixPath', 'after it': 'validateCliSessionIds', 'once it is ready': 'ready' }
const NEXT = ['adds a hook', 'adds two hooks', 'opens a session', 'is reached by Studio again', 'quits'] as const
const LIST_AS_BEFORE = 'hears of a session of another Mac · once it is ready · opens a session'

const forGroup = (name: string) => ({ name, text: 'Read the notes.', for: { all: true }, macs: 'group' })
const idFrom = (result: ReturnType<TextHooks['create']>): string => {
    if (!result.ok) throw new Error(result.message)
    return result.id
}
function started(book: ReturnType<typeof mac>) {
    const app = book.launch()
    app.catalog.start()
    app.hooks.start()
    return app
}

async function withThreeHooks(isAlone = false) {
    const { book, id } = await bookInAGroup()
    if (isAlone) book.setMembers([])
    const studioRows = [{ ...LEAD, id: 'early', name: 'Early' }]
    book.studio.catalog = new HostCatalog({
        dir: path.join(root, 'studio-catalog'), hosts: () => [], visible: () => true, sessionsHere: () => [], ownRows: () => [...studioRows], dismissed: () => [], macName: () => 'Studio', onChange: () => undefined,
        newMacId: () => STUDIO, call: async () => { throw new Error('nobody is asked') }
    })
    const first = started(book)
    await first.catalog.retry()
    idFrom(first.hooks.create({ ...forGroup('Local'), macs: 'local' }, person))
    const own = isAlone ? '' : idFrom(first.hooks.create(forGroup('From here'), person))
    const studio = studioWith(id)
    if (!isAlone) expect(first.hooks.accept(STUDIO, studio.snapshot(id))).toBe(true)
    const received = first.hooks.state().hooks.find((hook) => hook.ownerId === STUDIO)?.id ?? ''
    expect(book.names()).toEqual(isAlone ? ['Local'] : expect.arrayContaining(EVERY))
    return { book, id, first, studio, studioRows, own, received }
}

for (const [what, { does, left, again = left, alone }] of Object.entries(CHANGES)) for (const [when, step] of Object.entries(WHEN)) {
    test(`T1884 two apps on the same settings: ${what} · ${when}`, async () => {
        for (const next of NEXT) {
            const pair = await withThreeHooks(alone)
            const { book } = pair
            const second = await book.restart(async () => {
                await does(pair)
                book.studio.catalog = null
            }, step)
            const onDisk = () => structuredClone({ copies: book.kept.get('textHookCopies'), group: book.kept.get(MAC_GROUP_KEY), hooks: book.kept.get('textGroupHooks') })
            const saved = onDisk()
            let session = 'lead'
            const added = { 'adds a hook': ['Added'], 'adds two hooks': ['Added', 'Added next'] }[next as string] ?? []
            let refused = 0
            for (const name of added) if (!second.hooks.create({ ...forGroup(name), macs: 'local' }, person).ok) refused += 1
            const isReached = next === 'is reached by Studio again'
            if (isReached) await connect(pair.studio, second.hooks, pair.id)
            if (next === 'opens a session') {
                session = 'next'
                second.opens(session)
                second.catalog.ownChanged()
                await second.catalog.retry()
            }
            second.catalog.stop()
            const given = book.names(session).sort()
            const rows = JSON.parse(fs.readFileSync(path.join(root, 'Book', 'host-catalog', 'store.json'), 'utf8')).store.rows.map((row: { id: string }) => row.id)
            const hasLate = what !== 'hears of a session of another Mac' || rows.includes('late')
            const cell = `${what} · ${when} · ${next}`
            const wanted = [...(isReached ? again : left), ...added].sort()
            const copies = isReached && again !== left ? book.kept.get('textHookCopies') : saved.copies
            if (process.env.T1884_TABLE) {
                const said = [JSON.stringify(given) === JSON.stringify(wanted) ? 'as left' : given.join(', ') || 'none', ...(hasLate ? [] : ['list lost']), ...(refused ? ['refused'] : []), ...(isDeepStrictEqual(onDisk(), { ...saved, copies }) ? [] : ['saved over'])]
                fs.appendFileSync(process.env.T1884_TABLE, `${cell}\t${said.join(' · ')}\n`)
            }
            expect.soft(given, cell).toEqual(wanted)
            expect.soft(hasLate || cell === LIST_AS_BEFORE, cell).toBe(true)
            expect.soft(refused, cell).toBe(0)
            expect.soft(onDisk(), cell).toEqual({ ...saved, copies })
            for (const catalog of catalogs.splice(0)) catalog.stop()
            for (const name of ['Book', 'studio-catalog', 'Studio']) fs.rmSync(path.join(root, name), { recursive: true, force: true })
        }
    })
}

test('T1884 a local hook that changed outside the app: the script has what is saved, and nothing is saved over it', async () => {
    const { book } = await withThreeHooks()
    let local = ''
    const { hooks, opens } = await book.restart(() => {
        const other = started(book)
        local = other.hooks.state().hooks.find((hook) => hook.name === 'Local')!.id
        expect(other.hooks.update(local, { name: 'Local again' }, person).ok).toBe(true)
    }, 'ready')
    const saved = book.kept.get('textHooks')
    expect(hooks.create({ ...forGroup('Added'), macs: 'local' }, person)).toMatchObject({ ok: false, message: 'The saved hook list changed outside the app. Reopen the app to review it.' })
    opens('next')
    expect(book.names('next').sort()).toEqual(['From Studio', 'From here', 'Local again'])
    expect(book.kept.get('textHooks')).toEqual(saved)
    expect(hooks.create({ ...forGroup('Added'), macs: 'local' }, person).ok).toBe(false)
})

test('T1884 settings that are not there for a moment, at the start or later: nothing goes, and a hook can be saved after it', async () => {
    for (const isAtStart of [true, false]) {
        const { book } = await withThreeHooks()
        const app = isAtStart ? book.launch() : await book.restart()
        book.disk.isThere = false
        if (isAtStart) {
            app.catalog.loadId()
            app.hooks.load()
        }
        else app.opens('next')
        expect(app.hooks.state().hooks.map((hook) => hook.name).sort()).toEqual(EVERY)
        book.disk.isThere = true
        if (isAtStart) app.hooks.start()
        const session = isAtStart ? 'lead' : 'next'
        expect(book.names(session).sort()).toEqual(EVERY)
        expect(app.hooks.create({ ...forGroup('Added'), macs: 'local' }, person).ok).toBe(true)
        expect(book.names(session).sort()).toEqual(['Added', ...EVERY])
        for (const name of ['Book', 'studio-catalog', 'Studio']) fs.rmSync(path.join(root, name), { recursive: true, force: true })
    }
})

test('T1884 taking back an added hook takes back the one that was seen, whenever another app changes it', async () => {
    const outcomes = new Set<string>()
    for (let at = 1; ; at += 1) {
        const { book, first, own } = await withThreeHooks()
        const second = started(book)
        const { rev } = second.hooks.state().hooks.find((hook) => hook.id === own)!
        let reads = 0
        let newer: string | undefined
        book.disk.onRead = () => {
            reads += 1
            if (reads !== at) return
            book.disk.onRead = undefined
            const changed = first.hooks.change({ change: 'update', id: own, input: { text: 'Read them twice.' }, rev }, person)
            newer = changed.ok ? changed.hook!.rev : undefined
        }
        const result = second.hooks.change({ change: 'undo', id: own, input: {}, rev }, person)
        book.disk.onRead = undefined
        const saved = (book.kept.get('textGroupHooks') as Array<{ id: string; rev: string; change: { what: string } }>).find((hook) => hook.id === own)!
        if (newer) expect([result.ok, saved.rev, saved.change.what], `read ${at}`).toEqual([false, newer, 'changed'])
        else expect([result.ok, saved.change.what]).toEqual([true, 'removed'])
        outcomes.add(newer ? 'refused' : 'removed')
        for (const name of ['Book', 'studio-catalog', 'Studio']) fs.rmSync(path.join(root, name), { recursive: true, force: true })
        if (!newer) break
    }
    expect([...outcomes]).toEqual(['refused', 'removed'])
})

/** What the rest of the app calls, and what each needs; `change` with every kind of change. */
const ENTRIES: Record<string, (pair: Pair, hooks: TextHooks) => unknown> = {
    state: (_pair, hooks) => hooks.state(),
    snapshot: (_pair, hooks) => hooks.snapshot(STUDIO),
    outgoing: (_pair, hooks) => hooks.outgoing(STUDIO),
    noteReceipt: (_pair, hooks) => hooks.noteReceipt(STUDIO, null),
    receipt: (_pair, hooks) => hooks.receipt(STUDIO),
    receiving: (_pair, hooks) => hooks.receiving(),
    accept: ({ studio, id }, hooks) => hooks.accept(STUDIO, studio.snapshot(id)),
    setReceiving: (_pair, hooks) => hooks.setReceiving(false),
    rangeChanged: (_pair, hooks) => hooks.rangeChanged(),
    setMuted: ({ received }, hooks) => hooks.setMuted(STUDIO, received, true),
    create: (_pair, hooks) => hooks.create(forGroup('Made'), person),
    stateWithFiles: (_pair, hooks) => hooks.stateWithFiles(),
    changeWithFiles: (_pair, hooks) => hooks.changeWithFiles({ change: 'create', input: { ...forGroup('Made'), text: '@~/notes.md' } }, person),
    resultWithFiles: ({ first, own }, hooks) => hooks.resultWithFiles({ ok: true, id: own, hook: first.hooks.state().hooks.find((hook) => hook.id === own)! }),
    update: ({ own }, hooks) => hooks.update(own, { name: 'Renamed' }, person),
    remove: ({ own }, hooks) => hooks.remove(own, person),
    undo: ({ own }, hooks) => hooks.undo(own, person),
    start: (_pair, hooks) => hooks.start(),
    sessionsChanged: (_pair, hooks) => hooks.sessionsChanged(),
    'change: create': (_pair, hooks) => hooks.change({ change: 'create', input: forGroup('Made') }, person),
    'change: receive': (_pair, hooks) => hooks.change({ change: 'receive', input: { receiving: false } }, person),
    'change: mute': ({ received }, hooks) => hooks.change({ change: 'mute', id: received, ownerId: STUDIO, input: { muted: true } }, person),
    ...Object.fromEntries((['update', 'remove', 'undo'] as const).map((change) => [`change: ${change}`, ({ own }: Pair, hooks: TextHooks) =>
        hooks.change({ change, id: own, input: change === 'update' ? { name: 'Renamed' } : {}, rev: hooks.state().hooks.find((hook) => hook.id === own)!.rev }, person)]))
}
const NOTHING_SAVED = ['applying', 'scriptPath', 'shorten', 'suggestFiles']

test('T1884 every entry reads what is saved once, before it does anything', async () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/main/TextHooks.ts'), 'utf8')
    const body = source.slice(source.indexOf('export class TextHooks {'))
    const open = [...body.matchAll(/^ {4}(?:async |get )?(\w+)(?:<\w+>)?\(.*\{(?:.*\})?$/gm)].map((match) => match[1]).filter((name) => name !== 'constructor')
    expect(new Set([...Object.keys(ENTRIES).map((name) => name.split(':')[0]), 'load', ...NOTHING_SAVED])).toEqual(new Set(open))
    for (const [name, call] of Object.entries(ENTRIES)) {
        const pair = await withThreeHooks()
        const { book, first, own } = pair
        const second = started(book)
        expect(first.hooks.update(own, { text: 'Read them twice.' }, person).ok).toBe(true)
        first.opens('late')
        const before = second.reads()
        const said = call(pair, second.hooks)
        expect(second.reads() - before, name).toBe(name.startsWith('change: ') && ['update', 'remove', 'undo'].includes(name.slice(8)) ? 2 : 1)
        await said
        for (const name of ['Book', 'studio-catalog', 'Studio']) fs.rmSync(path.join(root, name), { recursive: true, force: true })
    }
})

test('T1884 a hook another app on this disk added is refused for the same reason with a file in it as without', async () => {
    for (const text of ['words', '@~/notes.md']) {
        const { book, first } = await withThreeHooks()
        const second = started(book)
        fs.writeFileSync(path.join(root, 'Book', 'notes.md'), 'words')
        const id = idFrom(await first.hooks.changeWithFiles({ change: 'create', input: { ...forGroup('Late'), macs: 'local', text } }, person))
        expect(await second.hooks.changeWithFiles({ change: 'update', id, input: { macs: 'group' } }, person), text)
            .toMatchObject({ ok: false, message: 'The saved hook list changed outside the app. Reopen the app to review it.' })
        for (const name of ['Book', 'studio-catalog', 'Studio']) fs.rmSync(path.join(root, name), { recursive: true, force: true })
    }
})

test('T1884 a hook with a file can be shared as soon as this Mac is in a group', async () => {
    const book = mac('Book')
    const { hooks, catalog } = started(book)
    expect(hooks.state().group).toBeUndefined()
    book.setMembers([catalog.me.id, STUDIO])
    fs.writeFileSync(path.join(root, 'Book', 'notes.md'), 'words')
    expect(await hooks.changeWithFiles({ change: 'create', input: { ...forGroup('Late'), text: '@~/notes.md' } }, person)).toMatchObject({ ok: true })
})

test('T1884 what another app saved is what is said, to a person and to the other Macs', async () => {
    const { book, first, own, received } = await withThreeHooks()
    const { hooks } = started(book)
    const revision = hooks.outgoing(STUDIO)!.revision
    expect(first.hooks.update(own, { name: 'Renamed' }, person).ok).toBe(true)
    expect(hooks.outgoing(STUDIO)!.revision).not.toBe(revision)
    expect(hooks.snapshot(STUDIO)!.hooks.map((hook) => hook.name)).toEqual(['Renamed'])
    expect(first.hooks.setMuted(STUDIO, received, true)).toBe(true)
    expect(hooks.state().hooks.map(({ name, muted }) => [name, !!muted]).sort()).toEqual([['From Studio', true], ['Local', false], ['Renamed', false]])
    expect(hooks.receipt(STUDIO)).not.toBeNull()
    first.hooks.setReceiving(false)
    expect([hooks.receiving(), hooks.receipt(STUDIO)]).toEqual([false, null])
})

/** Apps on one real settings file, saved as electron-store does it: whole, under another name first. */
function onOneFile() {
    const file = path.join(root, 'config.json')
    const read = (): Record<string, unknown> => JSON.parse(fs.readFileSync(file, 'utf8'))
    const save = (entries: Record<string, unknown>): void => {
        fs.writeFileSync(`${file}.new`, JSON.stringify({ ...read(), ...entries }))
        fs.renameSync(`${file}.new`, file)
    }
    fs.writeFileSync(file, '{}')
    const open = () => {
        const app = { reads: 0, afterRead: () => {} }
        const hooks = new TextHooks({
            store: { get: (key) => read()[key], set: (key, value) => save({ [key]: value }) }, commit: save,
            readAll: () => {
                app.reads += 1
                if (!fs.existsSync(file)) return null
                const all = read()
                app.afterRead()
                return all
            },
            fileMark: () => {
                const stat = fs.statSync(file, { throwIfNoEntry: false })
                return stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : null
            },
            home: root, root: path.join(root, '.climanager'), ownFolders: () => [], sessions: () => [], install: () => ({}), onChange: () => undefined
        })
        return Object.assign(app, { hooks, names: () => hooks.state().hooks.map((hook) => hook.name) })
    }
    return { file, open }
}
const local = (name: string) => ({ name, text: 'Read the notes.', for: { all: true }, macs: 'local' })

test('T1884 a settings file that is still the same one is not read again', () => {
    const { open } = onOneFile()
    const { hooks } = open()
    idFrom(hooks.create(local('One'), person))
    const app = open()
    expect(app.reads).toBe(1)
    for (let time = 0; time < 5; time += 1) {
        expect(app.names()).toEqual(['One'])
        app.hooks.receiving()
        app.hooks.sessionsChanged()
    }
    expect(app.reads).toBe(1)
})

test('T1884 a save by another app is read by the next entry, also at the same size and one that came while this app was reading', () => {
    const { file, open } = onOneFile()
    const other = open()
    const id = idFrom(other.hooks.create(local('AAAA'), person))
    expect(other.hooks.update(id, { name: 'BBBB' }, person).ok).toBe(true)
    const app = open()
    expect(app.names()).toEqual(['BBBB'])
    const before = fs.statSync(file)
    expect(other.hooks.update(id, { name: 'CCCC' }, person).ok).toBe(true)
    fs.utimesSync(file, before.atime, before.mtime)
    expect(fs.statSync(file).size).toBe(before.size)
    expect(app.names()).toEqual(['CCCC'])
    app.afterRead = () => {
        app.afterRead = () => {}
        expect(other.hooks.update(id, { name: 'EEEE' }, person).ok).toBe(true)
    }
    expect(other.hooks.update(id, { name: 'DDDD' }, person).ok).toBe(true)
    expect(app.names()).toEqual(['DDDD'])
    expect(app.names()).toEqual(['EEEE'])
})

test('T1884 a settings file that is away leaves what is held, and is read again once it is back', () => {
    const { file, open } = onOneFile()
    const other = open()
    const id = idFrom(other.hooks.create(local('One'), person))
    const app = open()
    fs.renameSync(file, `${file}.away`)
    expect(app.names()).toEqual(['One'])
    expect(app.names()).toEqual(['One'])
    fs.renameSync(`${file}.away`, file)
    expect(other.hooks.update(id, { name: 'Two' }, person).ok).toBe(true)
    expect(app.names()).toEqual(['Two'])
})

test('T1884 a session list that cannot be read is written anew, and the other sessions get theirs', () => {
    const book = mac('Book')
    book.sessions.push('worker')
    const { hooks } = book.launch()
    const id = idFrom(hooks.create(local('One'), person))
    idFrom(hooks.create(local('Two'), person))
    for (const session of book.sessions) expect(book.names(session)).toEqual(['One', 'Two'])
    fs.chmodSync(path.join(root, 'Book', '.climanager', 'text-hooks', 'sessions', 'lead.compact'), 0o000)
    expect(hooks.update(id, { enabled: false }, person).ok).toBe(true)
    for (const session of book.sessions) expect.soft(book.names(session), session).toEqual(['Two'])
    expect(hooks.state().problem).toBeUndefined()
})
