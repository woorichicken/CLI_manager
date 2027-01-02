import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import ts from 'typescript'
import { QUICK_REPLY_SOURCE_KEY, QuickReplySource } from '../../src/main/QuickReplySource'
import { OwnerCalls, type OwnerCallResult } from '../../src/main/OwnerCalls'
import type { QuickReplyMac } from '../../src/shared/quickReplySource'
import { liveRows } from '../../src/shared/macGroup'
import { GroupNet } from './fixtures/group-net'
import { REPO_ROOT } from './helpers'

/** T2027 — decision 0042: what is read, what is not taken, what stays. */

const OFF: OwnerCallResult = { ok: false, why: 'unreachable', message: 'Desk can\'t be reached.' }
/** As 1.67.0 answers `GET /v1/quick-replies`. */
const answer = (texts: string[], more: Record<string, unknown> = {}): OwnerCallResult => ({ ok: true, body: { quickReplies: texts.map((text) => ({ id: text, text, color: text === 'ship' ? 'green' : null })), shownInChat: true, shownOnPhones: true, max: 8, ...more } })

class Mac {
    readonly disk = new Map<string, unknown>([['settings', { chat: { quickReplies: ['mine'], quickReplyColors: { mine: 'red' }, enterSends: false } }]])
    others: QuickReplyMac[] = [{ id: 'desk', name: 'Desk' }, { id: 'mini', name: 'Mini' }]
    says: Record<string, OwnerCallResult> = { desk: answer(['ship', 'go']), mini: answer(['test']) }
    held: Array<() => void> | null = null
    changes = 0
    isFull = false
    source!: QuickReplySource
    constructor() { this.start() }
    start(): void {
        this.source = new QuickReplySource({
            store: { get: (key) => structuredClone(this.disk.get(key)), set: (key, value) => { if (this.isFull) throw new Error('ENOSPC'); this.disk.set(key, structuredClone(value)) } },
            macs: () => this.others,
            read: (id, path) => { expect(path).toBe('/v1/quick-replies'); const said = this.says[id]; return this.held ? new Promise((done) => this.held!.push(() => done(said))) : Promise.resolve(said) },
            onChange: () => void (this.changes += 1)
        })
        this.source.start()
    }
    get used(): string[] | undefined { return this.source.chat()?.quickReplies }
    async choose(ref: string | null): Promise<string> { const done = this.source.choose(ref); await new Promise((next) => setImmediate(next)); return done }
}

test('another Mac\'s list is used and this one\'s own stays: words, colours and the other chat settings', async () => {
    const mac = new Mac()
    const settings = structuredClone(mac.disk.get('settings'))
    expect(await mac.choose('Desk'), 'by name too').toBe('done')
    expect(mac.source.chat()).toEqual({ quickReplies: ['ship', 'go'], quickReplyColors: { ship: 'green' }, enterSends: false })
    mac.says.desk = answer(['ship', 'go', 'more'])
    await mac.source.look()
    expect(mac.used).toEqual(['ship', 'go', 'more'])
    const { changes } = mac
    await mac.source.look()
    expect(mac.changes, 'nothing new: nobody is told').toBe(changes)
    mac.says.desk = OFF
    await mac.source.look()
    mac.start()
    expect(mac.used, 'off, and after a restart').toEqual(['ship', 'go', 'more'])
    await mac.choose(null)
    expect(mac.source.chat()).toEqual({ quickReplies: ['mine'], quickReplyColors: { mine: 'red' }, enterSends: false })
    expect(mac.disk.get('settings')).toEqual(settings)
    expect(await mac.choose('nobody')).toBe('unknown')
})

test('until the first answer, and after one that does not read, this Mac\'s own list is used and it says why', async () => {
    for (const said of [OFF, { ok: true, body: null }, { ok: true, body: { quickReplies: 'x' } }, { ok: true, body: { quickReplies: [{ text: 1 }] } }] as OwnerCallResult[]) {
        const mac = new Mac()
        mac.says.desk = said
        await mac.choose('desk')
        expect(mac.used).toEqual(['mine'])
        expect(mac.source.view()).toMatchObject({ from: { name: 'Desk' }, list: null, problem: expect.stringContaining('Desk') })
    }
    const mac = new Mac()
    mac.says.desk = { ok: true, body: { quickReplies: [...Array.from({ length: 12 }, (_, n) => ({ text: ` r${n} `, color: 'mauve' })), { text: 'r0', color: 'red' }] } }
    await mac.choose('desk')
    expect(mac.used).toEqual(Array.from({ length: 8 }, (_, n) => `r${n}`))
})

test('a Mac that uses another one\'s list is not followed, also when the two chose each other', async () => {
    const mac = new Mac()
    await mac.choose('desk')
    mac.says.desk = answer(['of mini'], { from: { id: 'mini', name: 'Mini' } })
    await mac.source.look()
    expect(mac.used, 'what it had stays').toEqual(['ship', 'go'])
    expect(mac.source.view().problem).toContain('Desk uses the quick replies of Mini')
    mac.says.desk = answer(['own again'], { from: null })
    await mac.source.look()
    expect(mac.source.view()).toMatchObject({ problem: null, list: { quickReplies: ['own again'] } })
})

test('an answer that comes late is only taken for the Mac chosen now, and for this choice of it', async () => {
    const mac = new Mac()
    mac.held = []
    await mac.choose('desk')
    await mac.choose('mini')
    mac.says.desk = answer(['newer'])
    await mac.choose('desk')
    const [first, ofMini, second] = mac.held
    second()
    first()
    ofMini()
    await new Promise((next) => setImmediate(next))
    expect(mac.used).toEqual(['newer'])
    mac.held = []
    void mac.source.look()
    void mac.source.look()
    expect(mac.held.length, 'one at a time').toBe(1)
    mac.others = []
    mac.held[0]()
    await new Promise((next) => setImmediate(next))
    mac.others = [{ id: 'desk', name: 'Desk' }]
    expect(mac.used, 'nothing is taken of a Mac that is out').toEqual(['newer'])
})

test('out of the group, or in none that can be read: this Mac\'s own, with nothing written; the choice goes on when that Mac is in again', async () => {
    const mac = new Mac()
    await mac.choose('desk')
    const onDisk = structuredClone(mac.disk.get(QUICK_REPLY_SOURCE_KEY))
    const all = mac.others
    mac.isFull = true
    for (const others of [[], [{ id: 'mini', name: 'Mini' }]]) {
        mac.others = others
        mac.source.checkGroup()
        expect([mac.source.from, mac.used, mac.source.view().problem]).toEqual([null, ['mine'], null])
        mac.start()
        expect([mac.source.from, mac.used, mac.source.view().problem]).toEqual([null, ['mine'], null])
    }
    mac.others = all.map((one) => ({ ...one, name: `${one.name} 2` }))
    expect([mac.source.from, mac.used], 'in again, under a new name').toEqual([{ id: 'desk', name: 'Desk 2' }, ['ship', 'go']])
    expect(mac.disk.get(QUICK_REPLY_SOURCE_KEY)).toEqual(onDisk)
})

test('a full disk: what was chosen and read is used, and it is said that it is not saved, beside what else is wrong', async () => {
    const mac = new Mac()
    await mac.choose('desk')
    mac.isFull = true
    mac.says.desk = answer(['later'])
    await mac.source.look()
    expect(mac.used).toEqual(['later'])
    expect(mac.source.view().problem).toContain('could not be saved')
    mac.says.desk = OFF
    await mac.source.look()
    expect(mac.source.view().problem).toMatch(/^Last try: Desk can't be reached\..*could not be saved/)
    expect(await mac.choose('mini')).toBe('done')
    expect([mac.used, mac.disk.get(QUICK_REPLY_SOURCE_KEY)]).toEqual([['test'], expect.objectContaining({ id: 'desk' })])
    mac.isFull = false
    mac.source.checkGroup()
    expect([mac.source.view().problem, mac.disk.get(QUICK_REPLY_SOURCE_KEY)]).toEqual([null, expect.objectContaining({ id: 'mini', list: { quickReplies: ['test'], quickReplyColors: {} } })])
})

test('the windows are told when a Mac joins, leaves or is renamed, with nothing chosen, and not when nothing changed', async () => {
    const mac = new Mac()
    for (const others of [[], [{ id: 'desk', name: 'Desk' }], [{ id: 'desk', name: 'Desk 2' }]]) {
        mac.others = others
        const { changes } = mac
        mac.source.checkGroup()
        mac.source.checkGroup()
        expect([mac.changes, mac.source.view().macs]).toEqual([changes + 1, others])
    }
})

test('an id is that Mac also when another one has it for a name; a name that two have chooses neither', async () => {
    const mac = new Mac()
    mac.others = [{ id: 'mini', name: 'desk' }, { id: 'desk', name: 'Desk' }, { id: 'desk-2', name: 'Desk' }]
    expect([await mac.choose('desk'), mac.source.from?.id]).toEqual(['done', 'desk'])
    expect([await mac.choose('Desk'), mac.source.from?.id]).toEqual(['ambiguous', 'desk'])
    mac.others = [{ id: 'a', name: 'Cafe\u0301  East' }, { id: 'b', name: 'Caf\u00e9 East' }, { id: 'c', name: 'Desk' }]
    mac.says.c = OFF
    expect([await mac.choose('Caf\u00e9 East'), await mac.choose(' Desk ')], 'as names read').toEqual(['ambiguous', 'done'])
})

const INDEX = fs.readFileSync(path.join(REPO_ROOT, 'src/main/index.ts'), 'utf8')
const run = (code: string, names: Record<string, unknown>): any => new Function(...Object.keys(names), ts.transpile(`return ${code}`))(...Object.values(names))

/** What a look at the other Macs comes to in index.ts, as it is there. */
function wiring(names: Record<string, unknown>): { onLooked: () => void; hooksSeen: (id: string, mark?: unknown) => void } {
    const parts = ['hooksSeen', 'onLooked'].map((name) => INDEX.match(new RegExp(`\\n    ${name}: \\([\\s\\S]*?(?=\\n    [a-zA-Z]+: )`))![0])
    return run(`{${parts.join('')}}`, { macGroup: { look: async () => undefined }, broadcast: () => undefined, MAC_GROUP_CHANNEL: '', hookShare: { seen: () => undefined }, ...names })
}

/** Macs with the real group and catalog; on Book the source as index.ts makes it, over its config.json. `isFull`: whose list is used cannot be saved. */
async function withGroup(work: (net: GroupNet, book: { source: () => QuickReplySource; restart: () => Promise<void>; used: () => string[] | undefined; reads: number; isFull: boolean; isSilent: boolean; isApiOff: boolean; held: Promise<void> | null; at: (name: string) => QuickReplySource }) => Promise<void>): Promise<void> {
    const net = new GroupNet()
    const sources = new Map<string, QuickReplySource>()
    const { warn } = console
    console.warn = () => undefined
    const deps = INDEX.match(/= new QuickReplySource\((\{[\s\S]*?\n\})\)/)![1]
    const make = (name: string): QuickReplySource => {
        const mac = net.macs.get(name)!
        const source = new QuickReplySource(run(deps, {
            store: { get: (key: string) => structuredClone(mac.config.get(key)), set: (key: string, value: unknown) => { if (book.isFull && key === QUICK_REPLY_SOURCE_KEY) throw new Error('ENOSPC'); mac.config.set(key, structuredClone(value)) } },
            get hostCatalog() { return net.catalog(name) }, get macGroup() { return net.macs.get(name)!.group }, liveRows, MAC_GROUP_KEY: 'macGroup', QUICK_REPLY_SOURCE_CHANNEL: '', broadcast: () => undefined,
            // the real one, over a made-up network
            groupCalls: new OwnerCalls({
                hostOf: (id) => net.catalog(name).groupHostOf(id), nameOf: (id) => net.catalog(name).nameOf(id), apiOn: () => !book.isApiOff, readAgain: async () => undefined,
                call: async () => {
                    book.reads += 1
                    await book.held
                    if (book.isSilent || net.net.macs.get('Desk')!.down) throw new Error('No answer.')
                    return { status: 200, body: Buffer.from(JSON.stringify({ quickReplies: [{ text: 'ship', color: 'green' }] })) }
                }
            })
        }))
        sources.set(name, source)
        source.start()
        return source
    }
    const book = {
        source: () => sources.get('Book')!, at: make, reads: 0, isFull: false, isSilent: false, isApiOff: false, held: null as Promise<void> | null, used: () => sources.get('Book')!.chat()?.quickReplies,
        restart: async () => { await net.restart('Book'); make('Book') }
    }
    const { extras } = net.net
    net.net.extras = (sim) => (sim.name !== 'Book' ? extras(sim) : { ...extras(sim), ...wiring({ quickReplySource: { get from() { return book.source()?.from }, look: () => book.source().look(), checkGroup: () => book.source()?.checkGroup() } }) })
    try {
        for (const name of ['Book', 'Desk', 'Mini']) net.add(name)
        net.linkAll('Book', 'Desk', 'Mini')
        net.macs.get('Book')!.config.set('settings', { chat: { quickReplies: ['mine'] } })
        make('Book')
        await net.round(3)
        expect(await net.confirm('Book', 'Desk', 'Mini')).toMatchObject({ ok: true })
        await net.round(3)
        expect(book.source().choose(net.id('Desk'))).toBe('done')
        await net.round()
        expect(book.used()).toEqual(['ship'])
        await work(net, book)
    } finally {
        console.warn = warn
        net.close()
    }
}

test('real group: this Mac\'s own while that Mac is out, and the choice goes on when it is in again, whatever the clock and the disk say', async () => {
    await withGroup(async (net, book) => {
        const first = net.net.now
        const takeOut = async (): Promise<void> => {
            expect(net.macs.get('Book')!.group.remove(net.id('Desk'))).toMatchObject({ ok: true })
            await net.round(3)
            expect([net.members('Book'), book.source().from, book.used()]).toEqual([['Book', 'Mini'], null, ['mine']])
            await book.restart()
            expect([book.source().from, book.used()]).toEqual([null, ['mine']])
            net.linkMissing('Book')
            net.linkMissing('Desk')
            await net.round(3)
        }
        for (const [isFull, clock] of [[false, undefined], [true, undefined], [false, first]] as const) {
            book.isFull = isFull
            await takeOut()
            if (clock) net.net.now = clock
            expect(await net.confirm('Book', 'Desk')).toMatchObject({ ok: true })
            await net.round(3)
            expect([book.source().from?.id, book.used()]).toEqual([net.id('Desk'), ['ship']])
            await book.restart()
            expect(book.used()).toEqual(['ship'])
            book.isFull = false
        }
    })
})

test('real group: logins made anew for a member leave the choice alone', async () => {
    await withGroup(async (net, book) => {
        const { group } = net.macs.get('Book')!
        const at = (): number => group.group!.rows.find(({ id }) => id === net.id('Desk'))!.at
        const before = at()
        const desk = net.macs.get('Desk')!
        desk.sim.hosts = desk.sim.hosts.filter((host) => host.target !== 'Mini')
        await net.round(3)
        expect(group.makeLogins(net.id('Desk'))).toEqual({ ok: true })
        await net.round(3)
        expect(at()).toBeGreaterThan(before)
        expect([book.source().from?.id, book.used()]).toEqual([net.id('Desk'), ['ship']])
    })
})

test('real catalog: how the last reading ended is said, as long as no later one worked, and nothing else about that Mac', async () => {
    await withGroup(async (net, book) => {
        const desk = net.net.macs.get('Desk')!
        const { sim } = net.macs.get('Book')!
        const all = sim.hosts
        const problem = (): string | null => book.source().view().problem
        const failed = 'Last try: Desk did not answer. No answer.'
        expect(problem()).toBeNull()
        book.isSilent = true
        await net.round()
        expect([problem(), book.used()], 'it answered the exchange, and not the reading').toEqual([failed, ['ship']])
        sim.hosts = all.filter((host) => host.target !== 'Desk')
        await net.round(2)
        expect(problem(), 'its entry off: as it was').toBe(failed)
        sim.hosts = all
        book.isSilent = false
        await net.round(2)
        expect(problem(), 'read again').toBeNull()

        desk.down = true
        await net.round(2)
        expect([problem(), book.used()], 'off, so not read: nothing is said').toEqual([null, ['ship']])
        await book.restart()
        await net.round(2)
        expect([problem(), book.used()], 'just started').toEqual([null, ['ship']])
    })
})

test('real calls: a try that was stopped before anything was sent is a try, and the same Mac chosen again keeps what is said until the next one ended', async () => {
    await withGroup(async (net, book) => {
        const desk = net.net.macs.get('Desk')!
        const problem = (): string | null => book.source().view().problem
        const settled = (): Promise<void> => new Promise((next) => setImmediate(next))
        const choose = (ref: string | null): void => expect(book.source().choose(ref)).toBe('done')

        desk.down = true
        await net.round(2)
        choose(null)
        book.reads = 0
        choose(net.id('Desk'))
        await settled()
        expect([problem(), book.reads], 'chosen while it is known to be off').toEqual(['Last try: Desk can\'t be reached.', 0])
        desk.down = false
        await net.round(2)
        expect(problem()).toBeNull()

        book.isApiOff = true
        book.reads = 0
        await net.round()
        expect([problem(), book.reads, book.used()], 'the Control API here is off').toEqual([expect.stringMatching(/^Last try: This Mac's Control API is off/), 0, ['ship']])
        book.isApiOff = false
        await net.round()
        expect(problem()).toBeNull()

        for (const works of [false, true]) {
            book.isSilent = true
            await net.round()
            const failed = 'Last try: Desk did not answer. No answer.'
            expect(problem()).toBe(failed)
            let release = (): void => undefined
            book.held = new Promise((done) => { release = done })
            book.isSilent = !works
            choose(net.id('Desk'))
            await settled()
            expect([problem(), book.used()], 'chosen again, not answered yet').toEqual([failed, ['ship']])
            release()
            book.held = null
            await settled()
            expect(problem()).toBe(works ? null : failed)
        }
        book.isSilent = true
        await net.round()
        choose(null)
        expect(problem()).toBeNull()
        book.held = new Promise(() => undefined)
        choose(net.id('Desk'))
        expect(problem(), 'another choice begins anew').toBeNull()
    })
})

test('real group: a disk moved to another Mac takes no list along, and the choice is still on the disk', async () => {
    await withGroup(async (net, book) => {
        const onDisk = structuredClone(net.macs.get('Book')!.config.get(QUICK_REPLY_SOURCE_KEY))
        fs.mkdirSync(net.botsOf('Book'), { recursive: true })
        await net.copyDisk('Book', 'New', true)
        const moved = book.at('New')
        expect([net.members('New'), moved.from, moved.view().list, moved.chat()?.quickReplies]).toEqual([null, null, null, ['mine']])
        expect(net.macs.get('New')!.config.get(QUICK_REPLY_SOURCE_KEY)).toEqual(onDisk)
        expect(book.used(), 'the one it was moved from').toEqual(['ship'])
    })
})

test('it is read when that Mac answered the exchange, and at rest not between two of them', async () => {
    await withGroup(async (net, book) => {
        book.reads = 0
        await net.round(2)
        expect(book.reads, 'with a window in view').toBeGreaterThan(0)
        for (const mac of net.net.macs.values()) mac.visible = false
        // long enough that neither keeps the other one looking
        net.net.now += 60_000
        await net.round(2)
        const asked = net.net.stats.requests
        book.reads = 0
        await net.round(6)
        expect([net.net.stats.requests - asked, book.reads]).toEqual([0, 0])
    })
})
