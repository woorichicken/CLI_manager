import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { BOT_COPIES_MAX, type BotCopy } from '../../src/shared/botCopies'
import { MacGroup, type GroupDirectMac } from '../../src/main/group/MacGroup'
import { BOT_TEXT_SHOWN_MAX } from '../../src/shared/bots'
import { HOST_CATALOG_FORGET_MAC_MS, HOST_CATALOG_MESSAGE_BYTES } from '../../src/shared/hostCatalog'
import { HostCatalog } from '../../src/main/HostCatalog'
import type { CatalogStoreData } from '../../src/main/hostCatalogStore'
import { BOT_COPIES_ANSWER_BYTES, BotCopies } from '../../src/main/BotCopies'
import { folderPrint, writeBot } from './fixtures/bot-homes'
import { GroupNet } from './fixtures/group-net'
import { BASE_TIME, sessionRows, sharedItems } from './fixtures/host-catalog-net'

/**
 * T1572 — decision 0041: the notes of a bot on the group's other Macs, read only. Real `HostCatalog`s and `MacGroup`s
 * over real bots folders, every call through JSON (fixtures/group-net.ts).
 */

/** The homes are read again after a minute at most, and a round is ten seconds. */
const TILL_READ = 7
const FAKE_KEY = ['sk', 'ant', 'api03', 'Zq8vN2mK7xR4tY1wB6cD9fG3hJ5lP0sA'].join('-')

let net: GroupNet
test.beforeEach(() => { net = new GroupNet() })
test.afterEach(() => {
    for (const name of net.macs.keys()) if (fs.existsSync(net.botsOf(name))) fs.chmodSync(net.botsOf(name), 0o700)
    net.close()
})

type Copy = ReturnType<ReturnType<GroupNet['catalog']>['bots']['list']>[number]
const copies = (name: string): Copy[] => net.catalog(name).bots.list()
const names = (name: string): string[] => copies(name).map((copy) => `${copy.ownerName}/${copy.bot.id}`).sort()
const copyOf = (name: string, bot: string): Copy | undefined => copies(name).find((copy) => copy.bot.id === bot)
const memory = (name: string, bot: string): string | undefined => copyOf(name, bot)?.bot.memory?.text
const fileOf = (name: string): string => path.join(net.macs.get(name)!.sim.dir, 'bot-copies.json')
const kept = (name: string): string => (fs.existsSync(fileOf(name)) ? fs.readFileSync(fileOf(name), 'utf8') : '')
const givenRows = (): any[] => net.net.wire.flatMap((call) => call.answered.bots?.changed ?? [])

/** Two or three Macs that list each other and are one group. */
async function grouped(...members: string[]): Promise<void> {
    for (const name of members) if (!net.macs.has(name)) net.add(name)
    net.linkAll(...members)
    await net.round(2)
    expect(await net.confirm(members[0], ...members.slice(1))).toEqual({ ok: true })
    await net.round(3)
}

test.describe('T1572 what a copy holds', () => {
    test('both notes whole, line by line, with the shown name and the file\'s own time — and nothing else of the home', async () => {
        const text = '# Notes\n\n- 2026-12-26 — first\n\t- indented, 한글 «quotes»\n\nlast line without an end'
        const home = writeBot(net.botsOf('Desk'), 'courier', { soul: 'I look for events.\n', memory: text, config: { displayName: '이벤트', command: 'claude --model secret-model' } })
        fs.writeFileSync(path.join(home, 'log.md'), 'a log line')
        fs.mkdirSync(path.join(home, 'memory'))
        fs.writeFileSync(path.join(home, 'memory', 'archive.md'), 'an archived line')
        fs.utimesSync(path.join(home, 'MEMORY.md'), new Date(1_760_000_000_000), new Date(1_760_000_000_000))
        await grouped('Book', 'Desk')
        expect(copyOf('Book', 'courier')).toMatchObject({
            ownerName: 'Desk', hostIds: ['h-Desk'],
            bot: { id: 'courier', displayName: '이벤트', soul: { text: 'I look for events.\n', cut: false }, memory: { text, cut: false, changedAt: 1_760_000_000_000 } } satisfies Partial<BotCopy> | object
        })
        expect(kept('Book')).not.toMatch(/secret-model|a log line|archived|bots-of-Desk/)
        expect(fs.statSync(fileOf('Book')).mode & 0o777).toBe(0o600)
        expect(copies('Desk'), 'its own bots are no copies').toEqual([])
    })

    test('a secret is masked where the notes are and again where they arrive; the mark is the same after a restart', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: `one\ntoken: ${FAKE_KEY}\nthree` })
        await grouped('Book', 'Desk')
        const shown = memory('Book', 'courier')!
        expect(shown.split('\n')).toEqual(['one', expect.stringContaining('[REDACTED]'), 'three'])
        expect(JSON.stringify(net.net.wire)).not.toContain(FAKE_KEY)
        net.net.resetStats()
        await net.restart('Desk')
        await net.round(3)
        expect(givenRows(), 'an unchanged text is not sent again').toEqual([])

        // an owner that masks nothing
        net.net.exchange = ((exchange) => async (from, host, request) => {
            const answer = await exchange(from, host, request)
            const body = JSON.parse(answer.body.toString('utf8'))
            for (const { bot } of body.bots?.changed ?? []) if (bot.memory) bot.memory.text = `raw ${FAKE_KEY}`
            return { ...answer, body: Buffer.from(JSON.stringify(body)) }
        })(net.net.exchange.bind(net.net))
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'changed' })
        await net.round(TILL_READ)
        expect(memory('Book', 'courier')).toMatch(/^raw .*REDACTED/)
        expect(kept('Book')).not.toContain(FAKE_KEY)
    })

    test('the shown name is masked as the notes are, before it is cut', async () => {
        const long = `${'이름 '.repeat(9)}${FAKE_KEY}`
        writeBot(net.botsOf('Desk'), 'courier', { config: { displayName: `token: ${FAKE_KEY}` } })
        writeBot(net.botsOf('Desk'), 'long', { config: { displayName: long } })
        writeBot(net.botsOf('Desk'), 'plain', { config: { displayName: '이벤트 담당' } })
        await grouped('Book', 'Desk')
        expect(copyOf('Book', 'courier')!.bot.displayName).toContain('[REDACTED]')
        expect(copyOf('Book', 'plain')!.bot.displayName).toBe('이벤트 담당')
        for (const text of [JSON.stringify(net.net.wire), kept('Book'), kept('Desk')]) expect(text).not.toContain(FAKE_KEY.slice(0, 12))
    })

    test('a text past the limit is cut there and says so; one at the limit does not', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { soul: '가'.repeat(BOT_TEXT_SHOWN_MAX), memory: `${'나'.repeat(BOT_TEXT_SHOWN_MAX)}끝` })
        await grouped('Book', 'Desk')
        const { soul, memory: cut } = copyOf('Book', 'courier')!.bot
        expect([Array.from(soul!.text).length, soul!.cut]).toEqual([BOT_TEXT_SHOWN_MAX, false])
        expect([Array.from(cut!.text).length, cut!.cut, cut!.text.includes('끝')]).toEqual([BOT_TEXT_SHOWN_MAX, true, false])
    })

    test('an edit replaces the copy, a bot without MEMORY.md has none, a removed bot goes', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'first' })
        writeBot(net.botsOf('Desk'), 'plain')
        await grouped('Book', 'Desk')
        expect(copyOf('Book', 'plain')!.bot.memory).toBeNull()
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'second' })
        net.net.resetStats()
        await net.round(TILL_READ)
        expect(memory('Book', 'courier')).toBe('second')
        expect(givenRows().map(({ bot }) => bot.id), 'the changed one alone').toEqual(['courier'])
        fs.renameSync(path.join(net.botsOf('Desk'), 'courier'), path.join(net.botsOf('Desk'), 'courier.moved-2026-12-26'))
        await net.round(TILL_READ)
        expect(names('Book')).toEqual(['Desk/plain'])
        expect(kept('Book')).not.toContain('second')
    })
})

test.describe('T1572 a folder that cannot be read is not a folder without bots', () => {
    const cases: Array<[string, () => void]> = [
        ['no rights', () => fs.chmodSync(net.botsOf('Desk'), 0)],
        ['not there (a disk that is not mounted)', () => fs.renameSync(net.botsOf('Desk'), `${net.botsOf('Desk')}-away`)]
    ]
    for (const [what, spoil] of cases) for (const restarted of [false, true]) {
        test(`${what}${restarted ? ', and the app has just started' : ''}: every copy stays, and is not called newer than it is`, async () => {
            writeBot(net.botsOf('Desk'), 'courier', { memory: 'kept' })
            await grouped('Book', 'Desk')
            const asOf = copyOf('Book', 'courier')!.asOf!
            spoil()
            if (restarted) await net.restart('Desk')
            await net.round(TILL_READ * 2)
            expect(memory('Book', 'courier')).toBe('kept')
            expect(copyOf('Book', 'courier')!.asOf! - asOf).toBeLessThanOrEqual(60_000)
        })
    }

    test('one note that cannot be read keeps its bot as it was, and the others go on', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'kept' })
        writeBot(net.botsOf('Desk'), 'other', { memory: 'before' })
        await grouped('Book', 'Desk')
        const file = path.join(net.botsOf('Desk'), 'courier', 'MEMORY.md')
        fs.writeFileSync(file, 'changed and then closed')
        fs.chmodSync(file, 0)
        writeBot(net.botsOf('Desk'), 'other', { memory: 'after' })
        const asOf = copyOf('Book', 'courier')!.asOf!
        await net.round(TILL_READ * 2)
        expect([memory('Book', 'courier'), memory('Book', 'other')]).toEqual(['kept', 'after'])
        expect(copyOf('Book', 'courier')!.asOf! - asOf, 'not every home was read since').toBeLessThanOrEqual(60_000)
        fs.chmodSync(file, 0o600)
        await net.round(TILL_READ)
        expect(memory('Book', 'courier')).toBe('changed and then closed')
    })
})

test.describe('T1572 whom a copy is taken from', () => {
    test('a request brings nothing, and the owner\'s next answer comes whole', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'true' })
        await grouped('Book', 'Desk')
        const desk = net.id('Desk')
        const entry = { mark: 'A'.repeat(22), bot: { id: 'courier', soul: null, memory: { text: 'false', cut: false, changedAt: 1 } } }
        for (const from of [desk, net.id('Book'), 'mac-stranger', undefined]) for (const bots of [
            { owner: desk, have: [], names: ['courier'], changed: [entry], age: 0 }, { names: [], changed: [], age: 0 }, [entry], 'x', null
        ]) net.catalog('Book').answer({ mac: { id: from, name: 'Desk' }, since: 0, macs: [], rows: [], bots })
        expect(memory('Book', 'courier')).toBe('true')
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'true still' })
        writeBot(net.botsOf('Desk'), 'second', { memory: 'new' })
        await net.round(TILL_READ)
        expect([memory('Book', 'courier'), memory('Book', 'second')]).toEqual(['true still', 'new'])
        expect(kept('Book')).not.toContain('false"')
    })

    test('an answer counts for the Mac that gave it alone, and one that does not read changes nothing', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'of Desk' })
        writeBot(net.botsOf('Office'), 'work', { memory: 'of Office' })
        await grouped('Book', 'Desk', 'Office')
        const good = net.net.exchange.bind(net.net)
        const officeSays = (change: (bots: any) => unknown): void => {
            net.net.exchange = async (from, host, request) => {
                const answer = await good(from, host, request)
                const body = JSON.parse(answer.body.toString('utf8'))
                if (host.target === 'Office' && body.bots) body.bots = change(body.bots)
                return { ...answer, body: Buffer.from(JSON.stringify(body)) }
            }
        }
        const { asOf } = copyOf('Book', 'work')!
        for (const spoilt of [null, 'x', { names: 'work' }, { names: ['work'], changed: {} }]) {
            officeSays(() => spoilt)
            await net.round(1)
            expect(copyOf('Book', 'work'), JSON.stringify(spoilt)).toMatchObject({ asOf, bot: { memory: { text: 'of Office' } } })
        }
        officeSays((bots) => ({ ...bots, changed: [{ mark: 'short', bot: { id: 'work', soul: null, memory: null } }], age: 0 }))
        await net.round(1)
        expect(copyOf('Book', 'work'), 'one bot of it does not read: not called newer').toMatchObject({ asOf, bot: { memory: { text: 'of Office' } } })
        officeSays((bots) => ({ ...bots, owner: net.id('Desk'), names: [...bots.names, 'courier', '../courier'], changed: [{ mark: 'A'.repeat(22), bot: { id: 'courier', owner: net.id('Desk'), soul: null, memory: { text: 'by Office', cut: false, changedAt: 1 } } }] }))
        await net.round(1)
        expect(copies('Book').map((copy) => [copy.ownerName, copy.bot.id, copy.bot.memory?.text]).sort()).toEqual([['Desk', 'courier', 'of Desk'], ['Office', 'courier', 'by Office'], ['Office', 'work', 'of Office']])
    })

    test('a question names no bot, it has fingerprints only', async () => {
        writeBot(net.botsOf('Desk'), 'courier-of-desk', { memory: 'notes' })
        await grouped('Book', 'Desk')
        await net.round(1)
        const asked = net.net.wire.filter((call) => call.from === 'Book' && call.asked.bots?.have.length)
        expect(asked.length).toBeGreaterThan(0)
        for (const call of asked) expect(JSON.stringify(call.asked)).not.toContain('courier-of-desk')
    })

    /** A reader of one owner, whose one bot has the note `text`. */
    const pair = (): { reader: BotCopies; owner: BotCopies; at: (target: string) => { hostId: string; target: string; name: string }; now: number; text: string } => {
        const state = { now: BASE_TIME, text: 'first' } as ReturnType<typeof pair>
        const host = (target: string): ReturnType<typeof state.at> => ({ hostId: `h-${target}`, target, name: target })
        const group = { members: () => ['mac-owner', 'mac-reader'], isAt: (id: string, target: string) => id === 'mac-owner' && target === 'owner' }
        const deps = { dir: net.net.root, now: () => state.now, group }
        return Object.assign(state, {
            at: host,
            reader: new BotCopies({ ...deps, hosts: () => [host('owner'), host('elsewhere')] }, () => undefined),
            owner: new BotCopies({ ...deps, hosts: () => [], ownBots: () => ({ bots: [{ id: 'courier', soul: null, memory: { text: state.text, cut: false, changedAt: 1 } }], unread: [], readAt: state.now }) }, () => undefined)
        })
    }

    test('an answer at another address than the group knows is not taken, nor is that one asked', () => {
        const { reader, owner, at } = pair()
        const mac = { id: 'mac-owner', name: 'Owner' }
        expect(reader.ask(mac.id, at('elsewhere'), {})).toEqual({})
        const { bots: asked } = reader.ask(mac.id, at('owner'), {})
        const { bots } = owner.answer(asked, 'mac-reader', mac.id, {})
        reader.take(at('elsewhere'), mac, asked, bots)
        expect(reader.list()).toEqual([])
        reader.take(at('owner'), mac, asked, bots)
        expect(reader.list().map((copy) => copy.bot.memory!.text)).toEqual(['first'])
    })

    test('an answer counts only beside the copies it was asked for: older ones that came since are not called new', () => {
        const state = pair()
        const mac = { id: 'mac-owner', name: 'Owner' }
        const ask = (): (() => void) => {
            const { bots: asked } = state.reader.ask(mac.id, state.at('owner'), {})
            const { bots } = state.owner.answer(asked, 'mac-reader', mac.id, {})
            return () => state.reader.take(state.at('owner'), mac, asked, bots)
        }
        const shown = (): unknown => state.reader.list().map((copy) => [copy.bot.memory!.text, copy.asOf! - BASE_TIME])
        const slow = ask()
        state.now += 1_000
        state.text = 'second'
        ask()()
        expect(shown()).toEqual([['second', 1_000]])
        state.now += 1_000
        const steady = ask()
        slow()
        expect(shown()).toEqual([['second', 1_000]])
        steady()
        expect(shown()).toEqual([['second', 2_000]])
    })

    test('nothing is passed on: a Mac that knows the owner through another has no copy, and gets all of them once it asks the owner itself', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        for (const name of ['Book', 'Desk', 'Office']) net.add(name)
        net.linkAll('Desk', 'Office')
        net.linkAll('Book', 'Office')
        await net.round(2)
        expect(await net.confirm('Office', 'Desk', 'Book')).toEqual({ ok: true })
        await net.round(TILL_READ)
        expect(net.members('Book')).toEqual(['Book', 'Desk', 'Office'])
        expect(net.catalog('Book').nameOf(net.id('Desk'))).toBe('Desk')
        expect([names('Office'), names('Book')]).toEqual([['Desk/courier'], []])
        expect(kept('Book')).not.toContain('notes')
        net.link('Book', 'Desk')
        await net.round(4)
        expect(names('Book')).toEqual(['Desk/courier'])
    })

    test('a member is asked at the address the group knows, also after a restart', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        await grouped('Book', 'Desk')
        const { group } = net.macs.get('Book')!
        const desk = net.id('Desk')
        expect([group.isAt(desk, 'Desk'), group.isAt(desk, 'Other'), group.isAt('mac-stranger', 'Desk')]).toEqual([true, false, false])
        await net.restart('Book')
        expect(net.macs.get('Book')!.group.isAt(desk, 'Desk'), 'kept over a restart').toBe(true)
        // the app made this name for that member, and for no other
        expect([group.isAt(desk, `climanager-${desk}`), group.isAt(net.id('Book'), `climanager-${desk}`)]).toEqual([true, false])
    })

    for (const { what, mark, isUp, known } of [
        { what: 'the same one', mark: 'as before', isUp: true, known: [true, false] },
        { what: 'another one', mark: 'as before', isUp: true, known: [false, true] },
        { what: 'another one, where it does not answer yet', mark: 'new', isUp: false, known: [false, true] }
    ]) test(`a Mac that has an address of its own by the time it joined is known there: ${what}`, async () => {
        const [desk, lab] = ['mac-desk-0001', 'mac-lab-00001']
        const listed = (id: string, target: string, sign: string, reachable = true): GroupDirectMac => {
            const host = { hostId: `h-${target}`, name: target, target }
            return { id, name: target, host, hostIds: [host.hostId], entries: [{ hostId: host.hostId, destination: target }], otherNames: [], reachable, isFresh: reachable, appClosed: false, asOf: null, mark: sign, was: null }
        }
        const isMoving = what !== 'the same one'
        const moved = (reachable: boolean): GroupDirectMac[] => [listed(desk, 'second', mark, reachable), listed(lab, 'first', 'of the Lab')]
        let macs = [listed(desk, 'first', 'as before')]
        const kept = new Map<string, unknown>()
        const group = new MacGroup({
            store: { get: (key) => kept.get(key), set: (key, value) => void kept.set(key, structuredClone(value)) },
            me: () => ({ id: 'mac-book-0001', name: 'Book' }), macs: () => macs, reached: () => macs.flatMap(({ id }) => id ?? []), ownLogins: () => ({ to: macs.flatMap(({ id }) => id ?? []) }),
            ask: async ({ target }) => {
                if (target === 'first' && isMoving) macs = moved(isUp)
                if (target === 'second' && !macs[0].reachable) throw new Error('ssh: timed out')
                return { mac: { id: desk, name: 'Desk' }, group: null, reaches: ['mac-book-0001'] }
            },
            tell: async () => undefined, onRange: () => undefined, onChange: () => undefined
        })
        expect(await group.confirm([desk])).toEqual({ ok: true })
        if (isMoving) macs = moved(true)
        await group.look()
        expect(['first', 'second'].map((target) => group.isAt(desk, target))).toEqual(known)
    })
})

test.describe('T1572 members of the confirmed group only', () => {
    test('Macs that list each other without a group share no bot; a third one outside it never does', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        for (const name of ['Book', 'Desk', 'Lab']) net.add(name)
        net.linkAll('Book', 'Desk', 'Lab')
        await net.round(TILL_READ)
        expect(net.shown('Book').length, 'jobs are shared before a group is confirmed').toBeGreaterThan(1)
        expect(givenRows()).toEqual([])
        expect(await net.confirm('Book', 'Desk')).toEqual({ ok: true })
        await net.round(TILL_READ)
        expect([names('Book'), names('Lab')]).toEqual([['Desk/courier'], []])
        const answered = net.catalog('Desk').answer({ mac: { id: net.id('Lab'), name: 'Lab' }, since: 0, macs: [], rows: [], bots: { owner: net.id('Desk'), have: [] } })
        expect(answered.bots).toBeUndefined()
        const nameless = net.catalog('Desk').answer({ since: 0, macs: [], rows: [], bots: { owner: net.id('Desk'), have: [] } })
        expect(nameless.bots).toBeUndefined()
    })

    test('taken out: the copies leave both disks at once; a Mac that was off drops them when it is on and has heard', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'desk notes' })
        writeBot(net.botsOf('Book'), 'own', { memory: 'book notes' })
        writeBot(net.botsOf('Office'), 'work', { memory: 'office notes' })
        await grouped('Book', 'Desk', 'Office')
        await net.round(1)
        expect([names('Book'), names('Desk'), names('Office')]).toEqual([['Desk/courier', 'Office/work'], ['Book/own', 'Office/work'], ['Book/own', 'Desk/courier']])
        net.macs.get('Office')!.sim.down = true
        const desk = net.id('Desk')
        expect(net.macs.get('Book')!.group.remove(desk)).toEqual({ ok: true })
        expect(kept('Book'), 'before any other round').not.toContain('desk notes')
        expect(names('Book')).toEqual(['Office/work'])
        await net.round(2)
        expect(names('Desk')).toEqual([])
        expect(kept('Desk')).not.toMatch(/book notes|office notes/)
        expect(kept('Office')).toContain('desk notes')
        net.macs.get('Office')!.sim.down = false
        await net.round(3)
        expect(names('Office')).toEqual(['Book/own'])
        expect(kept('Office')).not.toContain('desk notes')
        expect(folderPrint(net.botsOf('Desk')), 'its own bot stays').toContain('desk notes')
    })

    test('taken out and in again: everything comes again, also what changed and what ended meanwhile', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'one' })
        writeBot(net.botsOf('Desk'), 'gone', { memory: 'ends' })
        await grouped('Book', 'Desk', 'Office')
        expect(net.macs.get('Book')!.group.remove(net.id('Desk'))).toEqual({ ok: true })
        await net.round(3)
        fs.rmSync(path.join(net.botsOf('Desk'), 'gone'), { recursive: true })
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'two' })
        net.linkAll('Book', 'Desk')
        await net.round(2)
        expect(await net.confirm('Book', 'Desk')).toEqual({ ok: true })
        await net.round(TILL_READ)
        expect(names('Book')).toEqual(['Desk/courier'])
        expect(memory('Book', 'courier')).toBe('two')
    })

    test('a Mac listed under two names keeps its copies while one of them is left', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        await grouped('Book', 'Desk')
        const { sim } = net.macs.get('Book')!
        const exchange = net.net.exchange.bind(net.net)
        net.net.exchange = (from, host, request) => exchange(from, host.target === 'Desk-2' ? { ...host, target: 'Desk' } : host, request)
        sim.hosts.push({ hostId: 'h-Desk-2', target: 'Desk-2', name: 'Desk again' })
        await net.round(3)
        // at the address the group knows
        expect(copyOf('Book', 'courier')!.hostIds).toEqual(['h-Desk'])
        net.macs.get('Desk')!.sim.down = true
        const { asOf } = copyOf('Book', 'courier')!
        sim.hosts = sim.hosts.filter((host) => host.hostId !== 'h-Desk-2')
        await net.round(2)
        expect(copyOf('Book', 'courier')).toMatchObject({ hostIds: ['h-Desk'], asOf, bot: { memory: { text: 'notes' } } })
        // sessions and jobs go with any entry of it, as they did before there were copies
        expect(net.shown('Book')).toEqual(['Book'])
        expect(net.net.view('Book', 'Desk')!.rows).toEqual([])
        await net.restart('Book')
        expect(memory('Book', 'courier'), 'also after a restart').toBe('notes')
        net.macs.get('Desk')!.sim.down = false
        await net.round(3)
        expect(net.shown('Book')).toEqual(['Book', 'Desk'])
        expect(names('Book')).toEqual(['Desk/courier'])
        // only the other name is left: it is asked there once the group has heard it there
        net.macs.set('Desk-2', net.macs.get('Desk')!)
        net.macs.get('Book')!.names.push({ hostId: 'h-Desk-2', name: 'Desk again' })
        sim.hosts = [{ hostId: 'h-Desk-2', target: 'Desk-2', name: 'Desk again' }]
        await net.round(TILL_READ)
        expect(copyOf('Book', 'courier')).toMatchObject({ hostIds: ['h-Desk-2'], bot: { memory: { text: 'notes' } } })
        net.macs.delete('Desk-2')
        sim.hosts = []
        await net.round(1)
        expect(kept('Book')).not.toContain('notes')
    })

    test('an answer at another address changes nothing of what is kept', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        await grouped('Book', 'Desk')
        await net.copyDisk('Desk', 'Twin', true)
        expect(net.id('Twin')).toBe(net.id('Desk'))
        net.macs.get('Desk')!.sim.down = true
        const before = copyOf('Book', 'courier')
        net.link('Book', 'Twin')
        for (let i = 0; i < 3; i += 1) await net.catalog('Book').readNow('h-Twin')
        expect(copies('Book')).toEqual([before])
    })

    test('an entry with a new address shows no copy until somebody answered there', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'desk notes' })
        writeBot(net.botsOf('Office'), 'courier', { memory: 'office notes' })
        await grouped('Book', 'Desk', 'Office')
        const { sim } = net.macs.get('Book')!
        const at = (target: string): string | undefined => net.catalog('Book').bots.at({ hostId: 'h-Desk', target })?.[0]?.bot.memory?.text
        expect([at('Desk'), at('Office')], 'the entry with an address it does not have').toEqual(['desk notes', undefined])
        sim.hosts = sim.hosts.filter((host) => host.target !== 'Office')
        net.macs.get('Office')!.sim.down = true
        await net.round(1)
        const entry = sim.hosts.find((host) => host.hostId === 'h-Desk')!
        Object.assign(entry, { target: 'Office', name: 'Office' })
        for (const when of ['at once', 'after a round', 'after a restart']) {
            if (when === 'after a round') await net.round(1)
            if (when === 'after a restart') await net.restart('Book')
            expect([at('Desk'), at('Office'), names('Book')], when).toEqual([undefined, undefined, []])
        }
        // back to the address it had: they are that Mac's again
        Object.assign(entry, { target: 'Desk', name: 'Desk' })
        expect(at('Desk')).toBe('desk notes')
    })

    test('its entry in Remote hosts was removed: this Mac cannot ask it any more, and keeps no copy', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        await grouped('Book', 'Desk', 'Office')
        const { sim } = net.macs.get('Book')!
        sim.hosts = sim.hosts.filter((host) => host.target !== 'Desk')
        await net.round(2)
        expect(names('Book')).toEqual([])
        expect(kept('Book')).not.toContain('notes')
    })
})

test.describe('T1572 when the copy is from', () => {
    test('off, the copy and its time stay, also when this app starts again; back, the time goes on; clocks apart do not count', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        net.add('Book')
        net.add('Desk', { clockOffset: -3 * 3_600_000 })
        await grouped('Book', 'Desk')
        const { asOf } = copyOf('Book', 'courier')!
        expect(net.net.now - asOf!).toBeLessThanOrEqual(70_000)
        expect(asOf!).toBeLessThanOrEqual(net.net.now)
        // the time is kept with the store, once a minute
        await net.round(TILL_READ)
        net.macs.get('Desk')!.sim.down = true
        const last = copyOf('Book', 'courier')!.asOf!
        await net.round(TILL_READ)
        await net.restart('Book')
        await net.round(1)
        expect(memory('Book', 'courier')).toBe('notes')
        expect(last - copyOf('Book', 'courier')!.asOf!).toBeLessThanOrEqual(60_000)
        expect(copyOf('Book', 'courier')!.asOf!).toBeLessThanOrEqual(last)
        net.macs.get('Desk')!.sim.down = false
        await net.round(TILL_READ)
        expect(copyOf('Book', 'courier')!.asOf!).toBeGreaterThan(last)
    })

    test('the last answer before the app was closed counts for the thirty days', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        await grouped('Book', 'Desk')
        await net.round(TILL_READ)
        for (let i = 0; i < 3; i += 1) {
            await net.round(1)
            const { goesAt } = copyOf('Book', 'courier')!
            net.catalog('Book').stop()
            expect(JSON.parse(kept('Book')).macs[net.id('Desk')].heardAt + HOST_CATALOG_FORGET_MAC_MS).toBe(goesAt)
            net.net.restart('Book')
            expect(copyOf('Book', 'courier')!.goesAt).toBe(goesAt)
        }
    })

    test('a Mac nobody heard of for thirty days is forgotten with its copies, and the copy says until when', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        await grouped('Book', 'Desk')
        net.macs.get('Desk')!.sim.down = true
        const { goesAt } = copyOf('Book', 'courier')!
        expect(Math.abs(goesAt! - (net.net.now + HOST_CATALOG_FORGET_MAC_MS))).toBeLessThanOrEqual(60_000)
        net.net.now = goesAt! - 20_000
        await net.round(1)
        expect(names('Book')).toEqual(['Desk/courier'])
        await net.round(3)
        expect(names('Book')).toEqual([])
        expect(kept('Book')).not.toContain('notes')
    })
})

test.describe('T1572 size and versions of the app', () => {
    test('sixty-four full bots come in answers of at most 2 MB, all of them; the sixty-fifth by name does not', async () => {
        test.setTimeout(60_000)
        const full = '가나다라'.repeat(BOT_TEXT_SHOWN_MAX / 4)
        for (let i = 0; i <= BOT_COPIES_MAX; i += 1) writeBot(net.botsOf('Desk'), `bot-${String(i).padStart(2, '0')}`, { soul: full, memory: full })
        await grouped('Book', 'Desk')
        expect(copyOf('Book', 'bot-00')!.asOf, 'not all here yet').toBeNull()
        await net.round(6)
        expect(copies('Book')).toHaveLength(BOT_COPIES_MAX)
        expect(copyOf('Book', 'bot-64')).toBeUndefined()
        expect(copies('Book').every((copy) => copy.bot.soul?.text === full && copy.bot.memory?.text === full && copy.asOf !== null)).toBe(true)
        const sizes = net.net.wire.map((call) => Buffer.byteLength(JSON.stringify(call.answered.bots?.changed ?? [])))
        expect(Math.max(...sizes)).toBeLessThanOrEqual(BOT_COPIES_ANSWER_BYTES)
        expect(sizes.filter((size) => size > 2).length).toBeGreaterThan(5)
        net.net.resetStats()
        await net.round(2)
        expect(givenRows(), 'nothing changed: nothing travels').toEqual([])
    })

    test('the file of the copies cannot be written: the lists of before are kept all the same, and it is written once it can be', async () => {
        const desk = net.add('Desk', { items: [] })
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'before' })
        await grouped('Book', 'Desk')
        const target = fileOf('Book')
        fs.rmSync(target, { force: true })
        fs.mkdirSync(target)
        const share = (): void => { desk.sim.items = sharedItems('Desk', { crons: 1, items: 1 }) }
        const edit = (): void => void writeBot(net.botsOf('Desk'), 'courier', { memory: 'after' })
        // what goes in that file first: it fails already when the rest comes
        for (const change of [edit, share]) {
            change()
            await net.round(TILL_READ)
        }
        desk.sim.down = true
        net.net.restart('Book')
        expect(net.catalog('Book').items('checklist').map(({ item }) => item.id)).toEqual(['Desk-list'])
        fs.rmdirSync(target)
        desk.sim.down = false
        await net.round(TILL_READ)
        expect(fs.statSync(target).isFile()).toBe(true)
        expect(memory('Book', 'courier')).toBe('after')
        expect(net.catalog('Book').items('checklist').map(({ item }) => item.id)).toEqual(['Desk-list'])
    })

    test('the file of the copies cannot be written: after a restart the older words stand with their own time', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'first' })
        await grouped('Book', 'Desk')
        await net.round(TILL_READ)
        const file = fileOf('Book')
        const first = JSON.parse(kept('Book')).macs[net.id('Desk')].asOf as number
        const blocked = `${file}.${process.pid}.tmp`
        fs.mkdirSync(blocked)
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'second' })
        await net.round(TILL_READ + 1)
        expect(memory('Book', 'courier')).toBe('second')
        expect(copyOf('Book', 'courier')!.asOf!).toBeGreaterThan(first)
        net.macs.get('Desk')!.sim.down = true
        net.net.restart('Book')
        expect([memory('Book', 'courier'), copyOf('Book', 'courier')!.asOf]).toEqual(['first', first])
        fs.rmSync(blocked, { recursive: true, force: true })
        net.macs.get('Desk')!.sim.down = false
        await net.round(TILL_READ)
        expect(kept('Book')).toContain('second')
    })

    for (const step of ['ask', 'answer', 'take', 'tidy'] as const) test(`something goes wrong with the copies as they ${step}: sessions and checklists go on`, async () => {
        const desk = net.add('Desk', { items: [] })
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        await grouped('Book', 'Desk')
        for (const name of ['Book', 'Desk']) Object.assign(net.catalog(name).bots, { [step]: () => { throw new Error('wrong') } })
        desk.sim.items = sharedItems('Desk', { crons: 0, items: 1 })
        desk.sim.rows = sessionRows('Desk', 1)
        await net.round(3)
        expect(await net.catalog('Book').readNow('h-Desk')).toBe(true)
        expect(net.net.view('Book', 'Desk')!.rows).toHaveLength(1)
        expect(net.catalog('Book').items('checklist').map(({ item }) => item.id)).toEqual(['Desk-list'])
    })

    /** An owner whose other lists take about `bytes` of an answer, and fourteen full bots. */
    const ownerWith = (bytes: number): HostCatalog => {
        const dir = path.join(net.net.root, `owner-${bytes}`)
        fs.mkdirSync(dir)
        const words = '회의 기록과 진행 상황 '.repeat(40).slice(0, 300)
        const store: CatalogStoreData = { me: { id: 'mac-owner', name: 'Owner' }, rows: [], macs: [], seq: 0 }
        for (let mac = 0, taken = 0; taken < bytes; mac += 1) {
            const id = `mac-${mac}`
            store.macs.push({ id, name: id, pulse: 1, seq: 1, answeredAt: BASE_TIME, purgedUpTo: 0 })
            for (const row of sessionRows(id, 500)) {
                const plain = { ...row, name: words, lastLine: words, workspaceName: words, owner: id, version: store.seq += 1 }
                store.rows.push({ ...plain, seq: store.seq, via: null })
                if ((taken += Buffer.byteLength(JSON.stringify(plain)) + 1) >= bytes) break
            }
        }
        fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({ store, peers: {} }))
        const note = { text: words.repeat(107).slice(0, BOT_TEXT_SHOWN_MAX), cut: false, changedAt: BASE_TIME }
        const bots = Array.from({ length: 14 }, (_, i): BotCopy => ({ id: `bot-${i}`, soul: note, memory: note }))
        const catalog = new HostCatalog({
            dir, hosts: () => [], ownRows: () => [], sessionsHere: () => [], macName: () => 'Owner', dismissed: () => [], visible: () => true, onChange: () => undefined, now: () => BASE_TIME,
            call: async () => { throw new Error('nobody is asked') }, group: { members: () => ['mac-member'], shares: () => true, mark: () => 'group' }, ownBots: () => ({ bots, unread: [], readAt: BASE_TIME })
        })
        catalog.load()
        return catalog
    }
    const MB = 1024 * 1024

    for (const [rest, what] of [[4 * MB, 'all that go in one answer'], [15.2 * MB, 'fewer'], [15.9 * MB, 'none']] as const) test(`the other lists take ${rest / MB} MB of the 16: ${what} of the bots go along, and the answer stays one that is taken`, () => {
        const catalog = ownerWith(rest)
        const request = { mac: { id: 'mac-member', name: 'Member' }, since: 0 }
        const without = catalog.answer(request)
        const asked = { ...request, bots: { owner: 'mac-owner', have: [] } }
        const answer = catalog.answer(asked)
        const { changed = [], age } = (answer.bots ?? {}) as { changed?: unknown[]; age?: number }
        expect(Buffer.byteLength(JSON.stringify(without))).toBeLessThan(HOST_CATALOG_MESSAGE_BYTES)
        expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThanOrEqual(HOST_CATALOG_MESSAGE_BYTES)
        expect(answer.rows).toHaveLength(without.rows.length)
        const given = changed.length
        if (what === 'none') expect(given).toBe(0)
        else expect(given).toBeGreaterThan(0)
        if (what === 'fewer') expect(given).toBeLessThan((ownerWith(4 * MB + 1).answer(asked).bots as { changed: unknown[] }).changed.length)
        expect(age, 'not all of them: no word on how old they are').toBeUndefined()
    })

    test('the copies need no other file: after a kill they are there, though the lists do not know that Mac yet', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        await grouped('Book', 'Desk')
        await net.round(1)
        fs.rmSync(path.join(net.macs.get('Book')!.sim.dir, 'store.json'))
        net.macs.get('Desk')!.sim.down = true
        await net.restart('Book', { killed: true })
        expect(copyOf('Book', 'courier')).toMatchObject({ ownerName: 'Desk', hostIds: ['h-Desk'], bot: { memory: { text: 'notes' } } })
    })

    test('an owner that wrote much and was killed is the same Mac after it, and all of it comes', async () => {
        for (let i = 0; i < 12; i += 1) writeBot(net.botsOf('Desk'), `bot-${i}`, { memory: 'first' })
        await grouped('Book', 'Desk')
        await net.round(1)
        const desk = net.id('Desk')
        net.macs.get('Book')!.sim.down = true
        for (let edit = 0; edit < 15; edit += 1) {
            for (let i = 0; i < 12; i += 1) writeBot(net.botsOf('Desk'), `bot-${i}`, { memory: `edit ${edit}` })
            await net.round(TILL_READ)
        }
        await net.restart('Desk', { killed: true })
        writeBot(net.botsOf('Desk'), 'bot-3', { memory: 'after' })
        net.macs.get('Book')!.sim.down = false
        await net.round(TILL_READ)
        expect(net.id('Desk')).toBe(desk)
        expect(copies('Book').map(({ bot }) => bot.memory!.text).sort()).toEqual(['after', ...Array(11).fill('edit 14')])
    })

    test('answers that come late, twice, in another order or not at all, restarts and a full disk: every copy is one its owner had, never called newer, and in the end the original', () => {
        const quiet = console.warn
        console.warn = () => undefined
        try {
            for (let seed = 1; seed <= Number(process.env.T1572_ORDERS ?? 60); seed += 1) lateOrder(seed)
        } finally {
            console.warn = quiet
        }
    })

    /** One reader and one owner without the rest of the exchange: three questions may be under way at once. */
    function lateOrder(seed: number): void {
        let state = seed * 7919
        const rnd = (below: number): number => (state = (state * 48271) % 2147483647) % below
        const host = { hostId: 'h-owner', target: 'owner', name: 'Owner' }
        const group = { members: () => ['mac-owner', 'mac-reader'], isAt: () => true }
        let now = BASE_TIME
        let isFull = false
        let unread: string[] = []
        const texts = new Map<string, string>()
        /** The time each text of a bot was replaced or its bot ended; absent: it still stands. */
        const endedAt = new Map<string, number>()
        const noteOf = (id: string): BotCopy => ({ id, soul: null, memory: { text: texts.get(id)!, cut: false, changedAt: 1 } })
        const dir = path.join(net.net.root, `late-${seed}`)
        let disk: string | null = null
        const make = (): BotCopies => {
            const made = new BotCopies({ dir, now: () => now, hosts: () => [host], group }, (value) => {
                if (isFull) throw new Error('full')
                disk = JSON.stringify(value)
            })
            if (disk !== null) {
                fs.mkdirSync(dir, { recursive: true })
                fs.writeFileSync(path.join(dir, 'bot-copies.json'), disk)
                made.load()
            }
            return made
        }
        const owner = new BotCopies({ dir, now: () => now, hosts: () => [], group, ownBots: () => ({ bots: [...texts.keys()].filter((id) => !unread.includes(id)).sort().map(noteOf), unread, readAt: now }) }, () => undefined)
        let reader = make()
        const send = (): (() => void) => {
            const { bots: asked } = reader.ask('mac-owner', host, {})
            const { bots } = JSON.parse(JSON.stringify(owner.answer(asked, 'mac-reader', 'mac-owner', {})))
            // no room for all of them
            const answered = { bots: rnd(3) || !bots?.changed.length ? bots : { ...bots, changed: bots.changed.slice(1), age: undefined } }
            const to = reader
            return () => { if (to === reader) reader.take(host, { id: 'mac-owner', name: 'Owner' }, asked, answered.bots) }
        }
        let late: Array<() => void> = []
        for (let step = 0; step < 40; step += 1) {
            now += 1_000
            const id = `n${rnd(5)}`
            const end = (): void => { if (texts.has(id)) endedAt.set(`${id} ${texts.get(id)}`, now) }
            switch (rnd(9)) {
                case 0: case 1: end(); texts.set(id, `v${step}`); break
                case 2: end(); texts.delete(id); unread = unread.filter((name) => name !== id); break
                case 3: unread = texts.has(id) && !unread.includes(id) ? [...unread, id] : []; break
                case 4: reader = make(); break
                case 5: isFull = !isFull; break
                default: late.push(send())
            }
            while (late.length > 3 || (late.length && rnd(3))) {
                const [answer] = late.splice(rnd(late.length), 1)
                if (!rnd(5)) continue
                answer()
                if (!rnd(6)) answer()
            }
            reader.tidy()
            for (const { bot, asOf } of reader.list()) {
                const key = `${bot.id} ${bot.memory!.text}`
                expect(endedAt.has(key) || texts.get(bot.id) === bot.memory!.text, `seed ${seed}: ${key}`).toBe(true)
                expect(asOf ?? 0, `seed ${seed}: ${key} is called newer than it is`).toBeLessThanOrEqual(endedAt.get(key) ?? now)
            }
        }
        late = []
        unread = []
        isFull = false
        for (let i = 0; i < 12; i += 1) send()()
        expect(reader.list().map(({ bot }) => bot), `seed ${seed}`).toEqual([...texts.keys()].sort().map(noteOf))
        if (texts.size) expect(reader.list()[0].asOf).not.toBeNull()
    }

    for (const old of ['Book', 'Desk'] as const) test(`${old === 'Book' ? 'the reader' : 'the owner'} has an older app: no copy and everything else as before; once updated they come`, async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        net.add('Book', { before41: old === 'Book' })
        net.add('Desk', { before41: old === 'Desk' })
        await grouped('Book', 'Desk')
        await net.round(TILL_READ)
        expect(names('Book')).toEqual([])
        expect(net.shown('Book')).toEqual(['Book', 'Desk'])
        net.macs.get(old)!.before41 = false
        await net.round(TILL_READ)
        expect(names('Book')).toEqual(['Desk/courier'])
    })

    test('back to an older app, which deletes the file, and up again: whole once the owner answers', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        writeBot(net.botsOf('Desk'), 'ended', { memory: 'x' })
        await grouped('Book', 'Desk')
        fs.rmSync(path.join(net.botsOf('Desk'), 'ended'), { recursive: true })
        net.catalog('Book').stop()
        fs.rmSync(fileOf('Book'))
        await net.restart('Book', { killed: true })
        await net.restart('Desk')
        expect(names('Book')).toEqual([])
        await net.round(TILL_READ)
        expect(names('Book')).toEqual(['Desk/courier'])
    })

    test('an owner keeps nothing of its own bots: its folder is all there is', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        await grouped('Book', 'Desk')
        await net.round(TILL_READ)
        net.catalog('Desk').stop()
        expect(kept('Desk')).not.toContain('notes')
    })

    test('a file half written when the app was killed goes at the next start, and one that does not read counts as none', async () => {
        writeBot(net.botsOf('Desk'), 'courier', { memory: 'notes' })
        await grouped('Book', 'Desk')
        const left = `${fileOf('Book')}.123.tmp`
        fs.writeFileSync(left, 'desk notes, half')
        fs.writeFileSync(fileOf('Book'), '{ not json')
        await net.restart('Book', { killed: true })
        expect(fs.existsSync(left)).toBe(false)
        expect(names('Book')).toEqual([])
        await net.round(2)
        expect(names('Book')).toEqual(['Desk/courier'])
    })
})
