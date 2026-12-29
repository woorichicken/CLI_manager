import { test, expect } from '@playwright/test'
import fs from 'fs'
import { createRequire } from 'module'
import path from 'path'
import { groupAlias } from '../../src/shared/macGroup'
import type { HostCatalog } from '../../src/main/HostCatalog'
import type { MacGroup } from '../../src/main/group/MacGroup'
import { AddMac } from '../../src/main/group/AddMac'
import { groupSshArgs } from '../../src/main/group/groupFiles'
import { GroupNet } from './fixtures/group-net'
import { GroupSshNet } from './fixtures/group-ssh-net'
import { ownLogin, sshRun } from './fixtures/ssh-box'

/**
 * T1502 — a Mac that was taken out while nothing reached it still says it is in the group. «Add a Mac» takes it in again
 * at its new address (decision 0035); one that is in a group of its own is refused as before. Real ssh, no Electron.
 */

let net: GroupSshNet
test.beforeEach(() => { net = new GroupSshNet() })
test.afterEach(async () => { await net.close() })

/** «Add a Mac» on `on`, wired as the app does it. */
function addMac(on: string, to: string): AddMac {
    const { group, box } = net.macs.get(on)!
    const there = net.macs.get(to)!
    return new AddMac({
        sshBinary: box.ssh, controlDir: box.controlDir, dir: box.groupDir, knownHosts: path.join(box.home, '.ssh', 'known_hosts'), spawnPty: () => { throw new Error('its key lets this Mac in') },
        ask: async () => JSON.parse(JSON.stringify(there.group.info())), isOpen: async () => true, waitsForSignIn: (id) => group.waitsForSignIn(id), signedInAgain: (id, hostKey, door, own) => group.signedInAgain(id, hostKey, door, own),
        cannotAdd: () => group.cannotAdd(), leftOut: () => group.leftOut(), isInAnotherGroup: (id: string, theirs: Parameters<typeof group.isInAnotherGroup>[1]) => group.isInAnotherGroup(id, theirs), me: () => net.catalog(on).me,
        macs: () => group.members().map((id) => ({ id, name: id, off: false })), confirm: (added) => group.confirm([], added), onData: () => undefined, onSignedIn: () => undefined
    })
}
const opens = (from: string, to: string): string => {
    const alias = groupAlias(net.id(to))
    return sshRun(net.macs.get(from)!.box, [...groupSshArgs(alias, net.macs.get(from)!.box.groupDir), alias, 'echo in']).text
}
const lines = (name: string): number => {
    const { keysFile } = net.macs.get(name)!.box
    return fs.existsSync(keysFile) ? fs.readFileSync(keysFile, 'utf8').split('climanager-group:').length - 1 : 0
}

for (const names of [['Book', 'Studio'], ['Book', 'Office', 'Studio']]) {
    test(`taken out while it was away, and added again: it is a member with working logins (${names.length} Macs)`, async () => {
        test.setTimeout(120_000)
        for (const name of names) await net.add(name)
        for (const from of names) for (const to of names) if (from !== to) net.own(from, to)
        await net.round(3)
        const { group } = net.macs.get('Book')!
        expect(await group.confirm(names.slice(1).map((name) => net.id(name)))).toEqual({ ok: true })
        await net.round(3)
        const studio = net.macs.get('Studio')!
        studio.sim.down = true
        await net.round(1)
        expect(group.remove(net.id('Studio'))).toEqual({ ok: true })
        await net.round(3)
        expect(studio.group.members(), 'it has not heard').toHaveLength(names.length)

        studio.sim.down = false
        ownLogin(net.macs.get('Book')!.box, studio.box, { alias: 'studio-moved' })
        const adding = addMac('Book', 'Studio')
        expect(await adding.start('studio-moved')).toMatchObject({ step: 'confirm', plan: { name: 'Studio' } })
        expect(await adding.confirm()).toEqual({ ok: true })
        await net.round(12)
        for (const name of names) expect(net.macs.get(name)!.group.members(), name).toHaveLength(names.length)
        for (const name of names.slice(0, -1)) {
            expect(opens(name, 'Studio'), `${name} into Studio`).toBe('in')
            expect(opens('Studio', name), `Studio into ${name}`).toBe('in')
        }
        expect(lines('Studio')).toBe(names.length - 1)
    })
}

for (const heard of [false, true]) {
    test(`a Mac with a login of the app's, taken out while it was off and picked again, ${heard ? 'having heard' : 'before it heard'}: the login is made again`, async () => {
        test.setTimeout(60_000)
        for (const name of ['Book', 'Studio']) await net.add(name)
        net.own('Book', 'Studio')
        await net.round(3)
        const [book, studio] = [net.macs.get('Book')!, net.macs.get('Studio')!]
        const directions = (): string[] => book.group.view().candidates.flatMap((mac) => mac.needs.map(({ from, to }) => `${from} into ${to}`))
        expect(directions()).toEqual(['Studio into Book'])
        expect(await book.group.confirm([net.id('Studio')])).toEqual({ ok: true })
        await net.round(5)
        expect(opens('Studio', 'Book')).toBe('in')
        studio.sim.down = true
        await net.round(1)
        expect(book.group.remove(net.id('Studio'))).toEqual({ ok: true })
        await net.round(8)
        net.own('Book', 'Studio')
        studio.sim.down = false
        if (heard) await net.round(20)
        else await net.net.round()
        expect(studio.group.members().length > 0, 'it says it is in the group').toBe(!heard)
        await book.group.look()
        expect(directions(), 'the window says which login will be made').toEqual(['Studio into Book'])

        expect(await book.group.confirm([net.id('Studio')])).toEqual({ ok: true })
        await net.round(10)
        for (const mac of [book, studio]) expect(mac.group.members()).toHaveLength(2)
        expect(opens('Studio', 'Book')).toBe('in')
        expect(lines('Book')).toBe(1)
    })
}

test('a Mac with logins of the person\'s own, picked again before it heard that it is out: no login is made', async () => {
    test.setTimeout(60_000)
    for (const name of ['Book', 'Studio']) await net.add(name)
    net.own('Book', 'Studio')
    net.own('Studio', 'Book')
    await net.round(3)
    const [book, studio] = [net.macs.get('Book')!, net.macs.get('Studio')!]
    expect(await book.group.confirm([net.id('Studio')])).toEqual({ ok: true })
    await net.round(3)
    studio.sim.down = true
    await net.round(1)
    book.group.remove(net.id('Studio'))
    await net.round(8)
    net.own('Book', 'Studio')
    studio.sim.down = false
    await net.net.round()
    expect(studio.group.members(), 'it has not heard').toHaveLength(2)
    await book.group.look()
    expect(book.group.view().candidates.map((mac) => mac.needs)).toEqual([[]])
    expect(await book.group.confirm([net.id('Studio')])).toEqual({ ok: true })
    await net.round(8)
    for (const mac of [book, studio]) expect(mac.group.members()).toHaveLength(2)
    expect([lines('Book'), lines('Studio')]).toEqual([0, 0])
})

test('a Mac in a group with others is refused as before, and nothing is changed', async () => {
    test.setTimeout(60_000)
    for (const name of ['Book', 'Studio', 'Other']) await net.add(name)
    for (const [from, to] of [['Studio', 'Other'], ['Other', 'Studio']]) net.own(from, to)
    await net.round(3)
    expect(await net.macs.get('Studio')!.group.confirm([net.id('Other')])).toEqual({ ok: true })
    await net.round(2)
    ownLogin(net.macs.get('Book')!.box, net.macs.get('Studio')!.box, { alias: 'studio-moved' })
    expect(await addMac('Book', 'Studio').start('studio-moved')).toEqual({ step: 'error', message: 'Studio is in a group with Other. Take it out there first.' })
    expect(net.macs.get('Book')!.group.group).toBeNull()
})

test('the other member was out and in again too, with the app\'s logins: the old news of the Mac added after it breaks none of them', async () => {
    test.setTimeout(170_000)
    const names = ['Book', 'Office', 'Studio']
    for (const name of names) await net.add(name)
    for (const from of names) for (const to of names) if (from !== to) net.own(from, to)
    await net.round(3)
    const book = net.macs.get('Book')!
    const studio = net.macs.get('Studio')!
    expect(await book.group.confirm([net.id('Office'), net.id('Studio')])).toEqual({ ok: true })
    await net.round(3)
    studio.sim.down = true
    await net.round(1)
    expect(book.group.remove(net.id('Office'))).toEqual({ ok: true })
    await net.round(2)
    expect(book.group.remove(net.id('Studio'))).toEqual({ ok: true })
    await net.round(4)
    for (const [name, alias] of [['Office', 'office-again'], ['Studio', 'studio-moved']]) {
        if (name === 'Studio') {
            studio.sim.down = false
            // on another network: its own entries reach nobody
            for (const host of studio.hosts.list()) studio.hosts.remove(host.id)
        }
        ownLogin(book.box, net.macs.get(name)!.box, { alias })
        const adding = addMac('Book', name)
        expect(await adding.start(alias), name).toMatchObject({ step: 'confirm' })
        expect(await adding.confirm()).toEqual({ ok: true })
        await net.round(8)
    }
    for (const name of names) expect(net.macs.get(name)!.group.members(), name).toHaveLength(3)
    for (const from of names) for (const to of names) if (from !== to) expect(opens(from, to), `${from} into ${to}`).toBe('in')
})

// Opt-in, an older app's own code on some of the Macs: GROUP_OLD_SRC=<x>.cjs, made with esbuild --bundle --platform=node
// --format=cjs from a file in that checkout that exports MacGroup and HostCatalog
const OLD_SRC = process.env.GROUP_OLD_SRC
for (const older of OLD_SRC ? ['', 'Studio', 'Office', 'Office Studio'] : ['']) test.describe(`versions counted in two groups${older && `, an older app on ${older}`}`, () => {
    let sim: GroupNet
    let build: { MacGroup: typeof MacGroup; HostCatalog: typeof HostCatalog } | undefined
    test.beforeAll(() => {
        if (older) build = createRequire(__filename)(OLD_SRC!)
    })
    const add = (name: string): void => {
        const isOlder = older.split(' ').includes(name)
        sim.add(name, isOlder ? { build } : {})
        expect('ownLogin' in g(name), `${name} runs ${isOlder ? 'the older app' : 'this one'}`).toBe(!isOlder)
    }
    /** «from>to»: a login that is gone, as the app's line is once a Mac is out. */
    const shut = new Set<string>()
    test.beforeEach(() => {
        sim = new GroupNet()
        shut.clear()
        const { exchange } = sim.net
        sim.net.exchange = async (from, host, request) => {
            if (shut.has(`${from.name}>${host.target}`)) throw new Error('Permission denied (publickey)')
            return exchange(from, host, request)
        }
    })
    test.afterEach(() => sim.close())
    const g = (name: string): NonNullable<ReturnType<typeof sim.macs.get>>['group'] => sim.macs.get(name)!.group
    const both = (a: string, b: string): void => {
        sim.link(a, b)
        sim.link(b, a)
    }
    const away = async (name: string, isAway: boolean): Promise<void> => {
        sim.macs.get(name)!.sim.down = isAway
        await sim.round(1)
    }
    /** The ids of the groups that are made, in this order: which of two is the lower one decides whose stays. */
    const ids = (order: readonly string[]): void => {
        let made = 0
        for (const { group } of sim.macs.values()) (group as unknown as { deps: { newGroupId: () => string } }).deps.newGroupId = () => order[made++] ?? `group-z${made}`
    }
    const group = async (...names: string[]): Promise<void> => {
        for (const name of names) add(name)
        sim.linkAll(...names)
        await sim.round(3)
        expect(await sim.confirm(names[0], ...names.slice(1))).toEqual({ ok: true })
        await sim.round(3)
    }

    for (const order of [['group-aaaa', 'group-bbbb'], ['group-bbbb', 'group-aaaa']]) {
        const lower = order[0] < order[1] ? 'the old id stays' : 'the new id stays'

        test(`a member that nobody took out stays when a Mac with old news of it is added (${lower})`, async () => {
            for (const name of ['Book', 'Office', 'Studio']) add(name)
            ids(order)
            sim.linkAll('Book', 'Office', 'Studio')
            await sim.round(3)
            expect(await sim.confirm('Book', 'Office', 'Studio')).toEqual({ ok: true })
            await sim.round(3)
            g('Book').remove(sim.id('Office'))
            await sim.round(3)
            await away('Studio', true)
            g('Book').remove(sim.id('Studio'))
            await sim.round(44)
            both('Book', 'Office')
            await sim.round(3)
            expect(await sim.confirm('Book', 'Office')).toEqual({ ok: true })
            await sim.round(3)
            shut.add('Studio>Book')
            sim.link('Book', 'Studio')
            both('Office', 'Studio')
            await away('Studio', false)
            expect(sim.members('Studio'), 'it has not heard').toEqual(['Book', 'Studio'])
            expect(await sim.confirm('Book', 'Studio')).toEqual({ ok: true })
            shut.clear()
            await sim.round(8)
            for (const name of ['Book', 'Office', 'Studio']) expect(sim.members(name), name).toEqual(['Book', 'Office', 'Studio'])
        })

        test(`the Mac that made a new group since is not thrown out by the one it adds again (${lower})`, async () => {
            for (const name of ['Book', 'Office', 'Studio']) add(name)
            ids(order)
            both('Book', 'Studio')
            both('Book', 'Office')
            await sim.round(3)
            expect(await sim.confirm('Book', 'Studio')).toEqual({ ok: true })
            await sim.round(3)
            await away('Studio', true)
            g('Book').remove(sim.id('Studio'))
            // tried so often that the next try is not at once when it is back
            await sim.round(44)
            expect(await sim.confirm('Book', 'Office')).toEqual({ ok: true })
            await sim.round(3)
            shut.add('Studio>Book')
            sim.link('Book', 'Studio')
            await away('Studio', false)
            expect(sim.members('Studio'), 'it has not heard').toEqual(['Book', 'Studio'])
            expect(await sim.confirm('Book', 'Studio')).toEqual({ ok: true })
            await g('Book').look()
            sim.readTold()
            shut.clear()
            // Studio looks before Book does: what it asks Book is what Book said before it heard the merged id
            sim.net.now += 5_000
            const looksAgain = (sim.catalog('Studio') as unknown as { tick(force: boolean): Promise<void> })
            // one that was under way still had no way to Book
            await looksAgain.tick(true)
            await looksAgain.tick(true)
            await g('Studio').look()
            expect(sim.members('Studio'), 'it does not take Book for gone').toEqual(['Book', 'Office', 'Studio'])
            const heard = (g('Studio') as unknown as { kept: { seen: Record<string, { info: { group: { rows: unknown[] } | null } }> } }).kept.seen[sim.id('Book')]
            expect(heard?.info.group?.rows, 'it asked Book').toHaveLength(3)
            await sim.round(10)
            for (const name of ['Book', 'Office', 'Studio']) expect(sim.members(name), name).toEqual(['Book', 'Office', 'Studio'])
            expect(sim.macs.get('Book')!.names.map((entry) => entry.name).sort()).toEqual(['Office', 'Studio'])
        })

        test(`in again, and out again before this Mac heard which id it has: it is out, and «done» is said only then (${lower})`, async () => {
            for (const name of ['Book', 'Studio']) add(name)
            ids(order)
            both('Book', 'Studio')
            await sim.round(3)
            expect(await sim.confirm('Book', 'Studio')).toEqual({ ok: true })
            await sim.round(3)
            await away('Studio', true)
            g('Book').remove(sim.id('Studio'))
            await sim.round(44)
            shut.add('Studio>Book')
            sim.link('Book', 'Studio')
            await away('Studio', false)
            expect(sim.members('Studio'), 'it has not heard').toEqual(['Book', 'Studio'])
            expect(await sim.confirm('Book', 'Studio')).toEqual({ ok: true })
            await g('Book').look()
            sim.readTold()
            expect(sim.members('Studio')).toEqual(['Book', 'Studio'])
            g('Book').remove(sim.id('Studio'))
            for (let i = 0; i < 60; i++) {
                await sim.round(1)
                if (!sim.view('Book').leaving.length) expect(sim.members('Studio'), 'nothing is waited for any more').toBeNull()
            }
            expect(sim.members('Studio')).toBeNull()
            expect(sim.members('Book')).toBeNull()
            expect(sim.view('Book').leaving).toEqual([])
        })
    }

    for (const order of [['group-aaaa', 'group-bbbb'], ['group-bbbb', 'group-aaaa']]) {
        const lower = order[0] < order[1] ? 'the old id stays' : 'the new id stays'
        /** Book and Studio were a group; Studio was taken out while it was away, and has not heard. */
        const stale = async (...names: string[]): Promise<void> => {
            for (const name of names) add(name)
            ids(order)
            both('Book', 'Studio')
            await sim.round(3)
            expect(await sim.confirm('Book', 'Studio')).toEqual({ ok: true })
            await sim.round(3)
            await away('Studio', true)
            g('Book').remove(sim.id('Studio'))
            await sim.round(44)
        }
        const inAgain = async (): Promise<void> => {
            shut.add('Studio>Book')
            sim.link('Book', 'Studio')
            await away('Studio', false)
            expect(sim.members('Studio'), 'it has not heard').toEqual(['Book', 'Studio'])
            expect(await sim.confirm('Book', 'Studio')).toEqual({ ok: true })
        }
        /** Out of the group for good, and said to be so only then. */
        const isOut = async (from: string, name: string, stay: string[] | null): Promise<void> => {
            for (let i = 0; i < 120; i++) {
                await sim.round(1)
                if (!sim.view(from).leaving.some((left) => left.id === sim.id(name) && left.itself !== 'done')) expect(sim.members(name), `«done» in round ${i}`).toBeNull()
            }
            expect(sim.members(name)).toBeNull()
            expect(sim.members(from)).toEqual(stay)
            expect(sim.view(from).leaving).toEqual([])
        }

        for (const gap of ['asleep by then', 'before its next look', 'a minute later']) {
            test(`in again, and then it takes out the Mac that added it, ${gap}: they are not a group again (${lower})`, async () => {
                await stale('Book', 'Studio')
                await inAgain()
                both('Book', 'Studio')
                await g('Book').look()
                sim.readTold()
                shut.clear()
                if (gap === 'asleep by then') await away('Book', true)
                if (gap === 'a minute later') await sim.round(6)
                expect(sim.members('Studio')).toEqual(['Book', 'Studio'])
                expect(g('Studio').remove(sim.id('Book'))).toEqual({ ok: true })
                if (gap === 'asleep by then') await away('Book', false)
                both('Book', 'Studio')
                await isOut('Studio', 'Book', null)
            })
        }

        test(`a member that was off while the ids became one is taken out: it hears, whoever had added it (${lower})`, async () => {
            await stale('Book', 'Office', 'Studio')
            both('Book', 'Office')
            await sim.round(3)
            expect(await sim.confirm('Office', 'Book')).toEqual({ ok: true })
            await sim.round(3)
            await away('Office', true)
            await inAgain()
            shut.clear()
            await sim.round(6)
            expect(g('Book').remove(sim.id('Office'))).toEqual({ ok: true })
            shut.add('Office>Book').add('Office>Studio')
            await sim.round(3)
            sim.macs.get('Office')!.sim.down = false
            await isOut('Book', 'Office', ['Book', 'Studio'])
        })

        test(`one that never heard of the Mac that takes it out hears of it too (${lower})`, async () => {
            await stale('Book', 'Office', 'Studio', 'Mini')
            both('Mini', 'Office')
            both('Mini', 'Book')
            both('Book', 'Office')
            await sim.round(3)
            expect(await sim.confirm('Mini', 'Office')).toEqual({ ok: true })
            await sim.round(3)
            await away('Office', true)
            expect(await sim.confirm('Mini', 'Book')).toEqual({ ok: true })
            await sim.round(3)
            both('Mini', 'Studio')
            await inAgain()
            shut.clear()
            await sim.round(6)
            expect(sim.members('Office'), 'it does not know of Book').toEqual(['Mini', 'Office'])
            expect(g('Book').remove(sim.id('Office'))).toEqual({ ok: true })
            shut.add('Office>Book').add('Office>Studio').add('Office>Mini')
            await sim.round(3)
            sim.macs.get('Office')!.sim.down = false
            await isOut('Book', 'Office', ['Book', 'Mini', 'Studio'])
        })

        test(`a Mac that was out and off for long does not take back one that was in two groups since (${lower})`, async () => {
            for (const name of ['Book', 'Office', 'Studio']) add(name)
            ids(order)
            sim.linkAll('Book', 'Office', 'Studio')
            await sim.round(3)
            expect(await sim.confirm('Book', 'Office', 'Studio')).toEqual({ ok: true })
            await sim.round(4)
            // with a card of its own to tell, as one the app made logins for
            const studio = g('Studio') as unknown as { kept: { group: { cards?: Record<string, unknown> } } }
            studio.kept.group = { ...studio.kept.group, cards: { [sim.id('Studio')]: { rev: 1, user: 'june', port: 22, hosts: ['Studio.local'], hostKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${'A'.repeat(43)}` } } }
            await away('Studio', true)
            g('Book').remove(sim.id('Studio'))
            await sim.round(4)
            // Office takes Book out, the word does not get through, and it adds Book again
            const { deps } = g('Office') as unknown as { deps: { tell: (host: { target: string }, told: unknown) => Promise<void> } }
            const { tell } = deps
            deps.tell = async () => { throw new Error('Connection closed by remote host') }
            shut.add('Book>Office')
            g('Office').remove(sim.id('Book'))
            both('Office', 'Book')
            await sim.round(2)
            expect(sim.members('Book'), 'it has not heard').toEqual(['Book', 'Office'])
            if (!('isInAnotherGroup' in g('Office'))) {
                // that app takes nobody in that still says it is in a group
                expect(await sim.confirm('Office', 'Book')).toMatchObject({ ok: false, message: expect.stringContaining('Take it out there first') })
                return
            }
            expect(await sim.confirm('Office', 'Book')).toEqual({ ok: true })
            deps.tell = tell
            shut.clear()
            await sim.round(6)
            expect(sim.members('Book')).toEqual(['Book', 'Office'])
            g('Book').remove(sim.id('Office'))
            await sim.round(45)
            await away('Studio', false)
            await sim.round(60)
            for (const name of ['Book', 'Office', 'Studio']) expect(sim.members(name), name).toBeNull()
        })
    }

    for (const under of ['the id it still has', 'one it lost']) {
        test(`a member that was out and is in again, while the id changed, stays with a Mac that was off: it left under ${under}`, async () => {
            test.skip(older.includes('Office'), 'the older app takes nobody in that still says it is in a group')
            const names = ['Book', 'Studio', 'Office', 'Mini', 'Air']
            for (const name of names) add(name)
            ids(['group-aaaa', 'group-cccc', 'group-eeee'])
            const off = (name: string, isOff: boolean): void => { sim.macs.get(name)!.sim.down = isOff }
            const relink = (): void => { for (const a of names) for (const b of names) if (a < b) both(a, b) }
            relink()
            await sim.round(3)
            // Mini and Air each hold an old group of Office with a lower id, and have not heard that they are out
            for (const name of ['Mini', 'Air']) {
                expect(await sim.confirm('Office', name)).toEqual({ ok: true })
                await sim.round(3)
                await away(name, true)
                g('Office').remove(sim.id(name))
                relink()
                await sim.round(3)
            }
            expect(await sim.confirm('Office', 'Book', 'Studio')).toEqual({ ok: true })
            await sim.round(4)
            const inAgain = async (name: string): Promise<void> => {
                expect(await sim.confirm('Office', name)).toEqual({ ok: true })
                off(name, false)
                relink()
                await sim.round(6)
            }
            await away('Studio', true)
            if (under === 'one it lost') await inAgain('Air')
            await away('Book', true)
            g('Office').remove(sim.id('Studio'))
            relink()
            off('Studio', false)
            await sim.round(80)
            relink()
            await sim.round(2)
            expect(sim.members('Studio'), 'it heard').toBeNull()
            await inAgain('Mini')
            expect(await sim.confirm('Office', 'Studio')).toEqual({ ok: true })
            await sim.round(4)
            const all = under === 'one it lost' ? ['Air', 'Book', 'Mini', 'Office', 'Studio'] : ['Book', 'Mini', 'Office', 'Studio']
            expect(sim.members('Studio')).toEqual(all)
            expect(g('Book').group?.id, 'it has not heard of the last id').not.toBe(g('Studio').group?.id)

            for (const name of ['Office', 'Mini', 'Air']) off(name, true)
            off('Book', false)
            await sim.round(20)
            const entries = (): string[] => sim.macs.get('Book')!.names.map((known) => known.name)
            expect(sim.members('Book')).toEqual(all)
            expect(entries()).toContain('Studio')
            for (const name of ['Office', 'Mini', 'Air']) off(name, false)
            await sim.round(60)
            for (const name of all) expect(sim.members(name), name).toEqual(all)
            expect(entries()).toContain('Studio')
        })
    }

    for (const order of [['group-aaaa', 'group-bbbb'], ['group-bbbb', 'group-aaaa']]) {
        test(`two groups that the person took apart stay apart, though one still names a Mac that left it (${order[0] < order[1] ? 'the old id is lower' : 'the new id is lower'})`, async () => {
            const names = ['Book', 'Studio', 'Office', 'Mini']
            for (const name of names) add(name)
            ids(order)
            const off = (name: string, isOff: boolean): void => { sim.macs.get(name)!.sim.down = isOff }
            const relink = (): void => { for (const a of names) for (const b of names) if (a < b) both(a, b) }
            relink()
            await sim.round(3)
            expect(await sim.confirm('Office', 'Book', 'Mini')).toEqual({ ok: true })
            await sim.round(4)
            await away('Mini', true)
            g('Office').remove(sim.id('Book'))
            await sim.round(4)
            g('Office').remove(sim.id('Mini'))
            await sim.round(2)
            relink()
            await sim.round(2)
            expect(await sim.confirm('Book', 'Studio', 'Office')).toEqual({ ok: true })
            await sim.round(4)
            await away('Book', true)
            g('Office').remove(sim.id('Studio'))
            await sim.round(4)
            relink()
            await sim.round(2)
            off('Office', true)
            off('Mini', false)
            await sim.round(3)
            expect(await sim.confirm('Mini', 'Studio')).toEqual({ ok: true })
            await sim.round(4)
            expect(sim.members('Studio'), 'the old group of Mini, with Book in it').toEqual(names.slice().sort())
            expect(sim.members('Book'), 'it has not heard that Studio is out').toEqual(['Book', 'Office', 'Studio'])

            off('Book', false)
            await sim.round(20)
            expect(sim.members('Book')).toEqual(['Book', 'Office'])
            for (const name of names) off(name, false)
            relink()
            await sim.round(80)
            for (const name of ['Book', 'Office']) expect(sim.members(name), name).toEqual(['Book', 'Office'])
            for (const name of ['Mini', 'Studio']) expect(sim.members(name) ?? [], name).not.toContain('Book')
        })
    }

    for (const gap of ['this one slept before it asked', 'its app was closed for an hour']) {
        test(`two Macs that were taken out make a group of their own: nobody is waited for any more (${gap})`, async () => {
            await group('Book', 'Studio', 'Office')
            const studio = sim.macs.get('Studio')!.sim
            studio.appClosed = gap.startsWith('its app')
            await sim.round(1)
            g('Book').remove(sim.id('Studio'))
            g('Book').remove(sim.id('Office'))
            await sim.round(1)
            if (studio.appClosed) await sim.round(360)
            else sim.macs.get('Book')!.sim.down = true
            studio.appClosed = false
            sim.readTold()
            await sim.round(2)
            both('Studio', 'Office')
            both('Book', 'Studio')
            both('Book', 'Office')
            await sim.round(1)
            expect(sim.members('Studio'), 'it heard').toBeNull()
            expect(await sim.confirm('Studio', 'Office')).toEqual({ ok: true })
            expect(sim.view('Book').leaving.map((left) => left.id), 'not asked since').toContain(sim.id('Studio'))
            await sim.round(3)
            sim.macs.get('Book')!.sim.down = false
            // it asks every ten minutes by then
            await sim.round(130)
            expect(sim.view('Book').leaving).toEqual([])
            expect(sim.members('Book')).toBeNull()
            expect(sim.members('Studio')).toEqual(['Office', 'Studio'])
        })
    }

    test('a Mac the person took out does not come back by the old news of one that was added and had not heard yet', async () => {
        await group('Book', 'Office', 'Studio')
        g('Book').remove(sim.id('Studio'))
        await sim.round(3)
        both('Book', 'Studio')
        await sim.round(3)
        expect(await sim.confirm('Book', 'Studio')).toEqual({ ok: true })
        await sim.round(4)
        await away('Office', true)
        g('Book').remove(sim.id('Studio'))
        await sim.round(3)
        g('Book').remove(sim.id('Office'))
        await sim.round(44)
        both('Book', 'Studio')
        await sim.round(3)
        expect(await sim.confirm('Book', 'Studio')).toEqual({ ok: true })
        await sim.round(3)
        shut.add('Office>Book').add('Office>Studio')
        sim.link('Book', 'Office')
        await away('Office', false)
        expect(sim.members('Office'), 'it has not heard').toEqual(['Book', 'Office', 'Studio'])
        expect(await sim.confirm('Book', 'Office')).toEqual({ ok: true })
        sim.macs.get('Office')!.sim.down = true
        sim.macs.get('Office')!.waiting.length = 0
        await sim.round(3)
        g('Book').remove(sim.id('Studio'))
        await sim.round(3)
        sim.macs.get('Office')!.sim.down = false
        shut.delete('Office>Book')
        for (let i = 0; i < 20; i++) {
            await sim.round(1)
            expect(sim.members('Book'), `round ${i}`).toEqual(['Book', 'Office'])
        }
        expect(sim.members('Studio')).toBeNull()
    })

    test('a Mac that left twice is taken in by one that knows of the first time only', async () => {
        await group('Book', 'Office', 'Studio')
        g('Book').remove(sim.id('Studio'))
        await sim.round(3)
        await away('Book', true)
        both('Office', 'Studio')
        await sim.round(3)
        expect(await sim.confirm('Office', 'Studio')).toEqual({ ok: true })
        await sim.round(3)
        g('Office').remove(sim.id('Studio'))
        await sim.round(3)
        await away('Office', true)
        both('Book', 'Studio')
        await away('Book', false)
        await sim.round(3)
        expect(await sim.confirm('Book', 'Studio')).toEqual({ ok: true })
        await sim.round(6)
        for (const name of ['Book', 'Studio']) expect(sim.members(name), name).toEqual(['Book', 'Office', 'Studio'])
    })
})
