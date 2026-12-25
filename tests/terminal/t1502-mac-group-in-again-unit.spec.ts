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
test.afterEach(() => net.close())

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
        expect('isInAnotherGroup' in g(name), `${name} runs ${isOlder ? 'the older app' : 'this one'}`).toBe(!isOlder)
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
        ;(g('Book') as unknown as { deps: { newGroupId: () => string } }).deps.newGroupId = () => order[made++] ?? `group-z${made}`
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
