import { test, expect } from '@playwright/test'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import { goneFrom, groupAlias, readGroupInfo, type GroupData, type GroupRow } from '../../src/shared/macGroup'
import { withoutOurs } from '../../src/main/group/authorizedKeys'
import { groupSshArgs, openConnections } from '../../src/main/group/groupFiles'
import { MacGroup, TELL_LEAVING_MAX_MS, type NewMac } from '../../src/main/group/MacGroup'
import { GroupNet } from './fixtures/group-net'
import { GroupSshNet } from './fixtures/group-ssh-net'
import { GroupLogins, LOOK_FOR_MS } from '../../src/main/group/GroupLogins'
import { HostSessions } from '../../src/main/HostSessions'
import { RemoteHostStore } from '../../src/main/RemoteHostStore'
import { ownLogin, sshRun } from './fixtures/ssh-box'

/** T1005 — decision 0035 slice 3: a Mac taken out has no way in and no connection left; the person's own stay. */

test.describe('T1005 taking a Mac out, over real ssh', () => {
    let net: GroupSshNet
    const open: ChildProcess[] = []
    test.beforeEach(() => { net = new GroupSshNet() })
    test.afterEach(async () => {
        for (const child of open.splice(0)) child.kill('SIGKILL')
        await net.close()
    })
    const ours = (name: string): number => fs.readFileSync(net.macs.get(name)!.box.keysFile, 'latin1').split('\n').filter((line) => line.startsWith('restrict,pty,command=')).length
    const app = (from: string, to: string, id = net.id(to)): { code: number | null; text: string } => {
        const alias = groupAlias(id)
        return sshRun(net.macs.get(from)!.box, [...groupSshArgs(alias, net.macs.get(from)!.box.groupDir), alias, 'echo in'])
    }
    /** A connection that stays open: `args` after the destination's own. */
    const hold = async (from: string, target: string, args: string[], command?: string): Promise<ChildProcess> => {
        const { box } = net.macs.get(from)!
        const child = spawn(box.ssh, [...groupSshArgs(target, box.groupDir), '-o', 'BatchMode=yes', ...args, target, ...(command ? [command] : [])], { stdio: ['pipe', 'pipe', 'ignore'] })
        open.push(child)
        if (command) await new Promise((resolve) => child.stdout!.once('data', resolve))
        return child
    }
    const ended = (child: ChildProcess): boolean => child.exitCode !== null || child.signalCode !== null

    /** Book, Office (the person's own keys between them) and Studio, added with the app's. */
    const three = async (): Promise<void> => {
        await net.add('Book', '# mine\nssh-rsa AAAA old\n')
        await net.add('Office')
        await net.add('Studio', '# studio\n')
        net.own('Book', 'Office')
        net.own('Office', 'Book')
        await net.round(2)
        await net.macs.get('Book')!.group.confirm([net.id('Office')])
        await net.round(2)
        await net.macs.get('Book')!.group.confirm([], net.newMac('Studio', { door: { destination: 'nowhere', address: 'nowhere', seen: null } }))
        // the first word reaches it over the person's sign-in; the test hands it over
        const { group } = net.macs.get('Book')!
        await group.applyLogins()
        net.macs.get('Studio')!.group.take({ ...group.group!, from: net.id('Book'), to: net.id('Studio') })
        await net.round(7)
        for (const [from, to] of [['Studio', 'Book'], ['Studio', 'Office'], ['Book', 'Studio'], ['Office', 'Studio']]) expect(app(from, to), `${from} → ${to}`).toEqual({ code: 0, text: 'in' })
    }

    test('no login, no connection that can still do anything, on every Mac — and the person\'s own connection goes on', async () => {
        test.setTimeout(90_000)
        await three()
        const { box } = net.macs.get('Studio')!
        const bookAlias = groupAlias(net.id('Book'))
        const socket = path.join(box.controlDir, 'held')
        const working = await hold('Studio', bookAlias, [], 'echo up; exec cat')
        // one that never ran a command: the gate has not seen it
        const bare = await hold('Studio', bookAlias, ['-N', '-o', 'ControlMaster=yes', '-o', `ControlPath=${socket}`])
        await expect.poll(() => fs.existsSync(socket)).toBe(true)
        const persons = await hold('Office', 'Book', [], 'echo up; exec cat')
        const toStudio = await hold('Office', groupAlias(net.id('Studio')), [], 'echo up; exec cat')
        expect(openConnections(net.macs.get('Book')!.box.groupDir).map((entry) => entry.macId)).toContain(net.id('Studio'))

        const studioId = net.id('Studio')
        const plan = net.macs.get('Book')!.group.removePlan(studioId)!
        expect(plan).toMatchObject({ name: 'Studio', from: ['Book', 'Office'], names: 1, madeLogins: true, ownInto: [], ownFrom: [], off: false })
        expect(net.macs.get('Book')!.group.removePlan(net.id('Office'))).toMatchObject({ ownInto: ['Book'], ownFrom: ['Book'] })
        expect(net.macs.get('Book')!.group.removePlan(net.id('Book'))).toBeNull()
        expect(net.macs.get('Book')!.group.remove(studioId)).toEqual({ ok: true })
        await net.round(4)

        await expect.poll(() => ended(working)).toBe(true)
        await expect.poll(() => ended(toStudio)).toBe(true)
        expect(ended(persons)).toBe(false)
        persons.stdin!.write('still\n')
        expect(String(await new Promise((resolve) => persons.stdout!.once('data', resolve)))).toBe('still\n')
        // the bare one may stay open, and can do nothing
        if (!ended(bare)) expect(sshRun(box, ['-F', '/dev/null', '-o', `ControlPath=${socket}`, bookAlias, 'echo in']).text).not.toBe('in')
        for (const to of ['Book', 'Office']) expect(app('Studio', to).text, to).not.toBe('in')
        for (const from of ['Book', 'Office']) expect(app(from, 'Studio', studioId).text, from).not.toBe('in')

        expect(['Book', 'Office', 'Studio'].map(ours)).toEqual([0, 0, 0])
        expect(fs.readFileSync(net.macs.get('Book')!.box.keysFile, 'utf8')).toMatch(/^# mine\nssh-rsa AAAA old\n.* the person's key of Office\n$/)
        expect(fs.readFileSync(box.keysFile, 'utf8')).toBe('# studio\n')
        expect(net.macs.get('Studio')!.group.group).toBeNull()
        expect(fs.existsSync(path.join(box.groupDir, 'id_ed25519'))).toBe(false)
        expect(net.macs.get('Studio')!.hosts.list()).toEqual([])
        for (const name of ['Book', 'Office']) {
            expect(net.macs.get(name)!.hosts.list().map((host) => host.name), name).toEqual([name === 'Book' ? 'Office' : 'Book'])
            expect(fs.readFileSync(path.join(net.macs.get(name)!.box.groupDir, 'config'), 'utf8')).not.toContain(studioId)
        }
        expect(net.view('Book').leaving).toEqual([])
        expect(net.catalog('Studio').items('cron').map((item) => item.ownerName)).toEqual(['Studio'])
    })

    test('off when it is taken out: out of the others at once, its own side cleaned when it is on; its line is out even if the file cannot be written', async () => {
        test.setTimeout(90_000)
        await three()
        const studio = net.macs.get('Studio')!
        const studioId = net.id('Studio')
        studio.box.stop()
        studio.sim.down = true
        await net.round(1)
        const keys = net.macs.get('Book')!.box.keysFile
        const link = `${keys}.kept`
        const kept = fs.readFileSync(keys)
        // a folder in its place: neither read nor written
        fs.renameSync(keys, link)
        fs.mkdirSync(keys)
        expect(net.macs.get('Book')!.group.remove(studioId)).toEqual({ ok: true })
        await net.macs.get('Book')!.group.applyLogins()
        fs.rmdirSync(keys)
        fs.renameSync(link, keys)
        expect(fs.readFileSync(keys).equals(kept)).toBe(true)
        expect(app('Studio', 'Book')).toEqual({ code: 77, text: 'climanager: this Mac is not in the group' })
        await net.round(3)
        expect(ours('Book')).toBe(0)
        expect(withoutOurs(kept).equals(fs.readFileSync(keys))).toBe(true)
        expect(net.view('Book').leaving).toEqual([{ id: studioId, name: 'Studio', itself: 'waiting', doneOn: ['Book', 'Office'], waiting: [] }])
        expect(studio.group.group).not.toBeNull()

        await studio.box.restart()
        studio.sim.down = false
        net.net.now += TELL_LEAVING_MAX_MS
        await net.round(3)
        expect(studio.group.group).toBeNull()
        expect(ours('Studio')).toBe(0)
        expect(net.view('Book').leaving).toEqual([])
        // it can be taken in again
        expect(await net.macs.get('Book')!.group.confirm([], net.newMac('Studio'))).toEqual({ ok: true })
        expect(net.macs.get('Book')!.group.members()).toContain(studioId)
    })

    test('a Mac that only the sign-in reaches is told over it, and its side is clean', async () => {
        test.setTimeout(60_000)
        await net.add('Book', '# mine\n')
        const studio = await net.add('Studio', '# studio\n')
        studio.behind = true
        ownLogin(net.macs.get('Book')!.box, studio.box)
        const before = fs.readFileSync(studio.box.keysFile)
        const made = net.newMac('Studio')
        const { group } = net.macs.get('Book')!
        expect(await group.confirm([], { ...made, card: { ...made.card, port: 1 } })).toEqual({ ok: true })
        await net.round(3)
        expect(studio.group.group).not.toBeNull()
        expect(ours('Studio')).toBe(1)
        expect(net.macs.get('Book')!.closed).toEqual([])
        expect(group.remove(net.id('Studio'))).toEqual({ ok: true })
        await net.round(4)
        expect(studio.group.group).toBeNull()
        expect(fs.readFileSync(studio.box.keysFile).equals(before)).toBe(true)
        expect(net.view('Book').leaving).toEqual([])
        expect(net.macs.get('Book')!.closed).toEqual(['Studio'])
    })

    test('taken out and in again while another member is off: that one lets it in with its new key when it is on', async () => {
        test.setTimeout(90_000)
        await three()
        const office = net.macs.get('Office')!
        const oldKey = net.macs.get('Studio')!.group.group!.cards![net.id('Studio')].key!
        office.box.stop()
        office.sim.down = true
        await net.round(1)
        net.macs.get('Book')!.group.remove(net.id('Studio'))
        await net.round(3)
        expect(net.macs.get('Studio')!.group.group).toBeNull()
        const { group } = net.macs.get('Book')!
        expect(await group.confirm([], net.newMac('Studio'))).toEqual({ ok: true })
        await group.applyLogins()
        net.macs.get('Studio')!.group.take({ ...group.group!, from: net.id('Book'), to: net.id('Studio') })
        await net.round(3)
        await office.box.restart()
        office.sim.down = false
        await net.round(8)
        expect(app('Studio', 'Office')).toEqual({ code: 0, text: 'in' })
        expect(app('Office', 'Studio')).toEqual({ code: 0, text: 'in' })
        expect(fs.readFileSync(office.box.keysFile, 'latin1')).not.toContain(oldKey)
    })

    test('a process number used again is not ended', async () => {
        await net.add('Book')
        const { box, logins } = net.macs.get('Book')!
        const bystander = spawn('/bin/sleep', ['30'])
        open.push(bystander)
        const dir = path.join(box.groupDir, 'open')
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(box.groupDir, 'gate'), '#!/bin/sh\n')
        fs.writeFileSync(path.join(dir, `mac-gone.${bystander.pid}`), 'Mon Jan  1 00:00:00 2024\n')
        await logins.apply(null)
        await new Promise((resolve) => setTimeout(resolve, 300))
        expect(ended(bystander)).toBe(false)
        expect(fs.readdirSync(dir)).toEqual([])
        const started = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(bystander.pid)], { encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' } })
        fs.writeFileSync(path.join(dir, `mac-gone.${bystander.pid}`), started)
        // the clocks went to another time zone since
        const zone = process.env.TZ
        process.env.TZ = 'Pacific/Auckland'
        try {
            expect(openConnections(box.groupDir)).toHaveLength(1)
            await logins.apply(null)
            await expect.poll(() => ended(bystander)).toBe(true)
        } finally {
            if (zone === undefined) delete process.env.TZ
            else process.env.TZ = zone
        }
    })
})

test.describe('T1005 taking a Mac out', () => {
    let net: GroupNet
    test.beforeEach(() => { net = new GroupNet() })
    test.afterEach(() => net.close())
    const three = async (): Promise<void> => {
        for (const name of ['Book', 'Office', 'June']) net.add(name)
        net.link('Book', 'Office', 'Office client')
        net.link('Book', 'June')
        net.linkAll('Office', 'June')
        net.link('Office', 'Book')
        net.link('June', 'Book')
        await net.round(2)
        await net.confirm('Book', 'Office', 'June')
        await net.round(3)
    }

    test('both of its names go, on it and on the others; a member that is off hears later, also after a restart', async () => {
        await three()
        net.macs.get('June')!.sim.down = true
        await net.round(1)
        const office = net.id('Office')
        expect(net.macs.get('Book')!.group.removePlan(office)).toMatchObject({ names: 2, from: ['Book', 'June'], madeLogins: false })
        expect(net.macs.get('Book')!.group.remove(office)).toEqual({ ok: true })
        await net.round(3)
        expect(net.macs.get('Book')!.names.map((entry) => entry.name)).toEqual(['June'])
        expect(net.macs.get('Office')!.names).toEqual([])
        expect(net.members('Office')).toBeNull()
        expect(net.view('Book').leaving).toEqual([{ id: office, name: 'Office', itself: 'done', doneOn: ['Book'], waiting: ['June'] }])
        await net.restart('Book')
        net.macs.get('June')!.sim.down = false
        await net.round(9)
        expect(net.members('June')).toEqual(['Book', 'June'])
        expect(net.macs.get('June')!.names.map((entry) => entry.name)).toEqual(['Book'])
        expect(net.view('Book').leaving).toEqual([])
        expect(net.shown('Book')).toEqual(['Book', 'June'])
        expect(net.shown('Office')).toEqual(['Office'])
    })

    test('two Macs, the group confirmed on the other one, which is off: it does not put itself back', async () => {
        for (const name of ['Book', 'Office']) net.add(name)
        net.linkAll('Book', 'Office')
        await net.round(2)
        await net.confirm('Office', 'Book')
        await net.round(3)
        net.macs.get('Office')!.sim.down = true
        await net.round(1)
        const office = net.id('Office')
        net.macs.get('Book')!.group.remove(office)
        net.macs.get('Book')!.group.stopWaiting(office)
        net.macs.get('Office')!.sim.down = false
        await net.round(9)
        expect(net.members('Book')).toBeNull()
        // the person lists it here again, by itself: that is no group, and it hears from this Mac that it is none
        net.link('Book', 'Office')
        await net.round(9)
        expect([net.members('Book'), net.members('Office')]).toEqual([null, null])
        expect(await net.confirm('Book', 'Office')).toMatchObject({ ok: true })
    })

    test('a member that hears of it only from the Mac itself; a word that is late does not take out a Mac that is in again', async () => {
        await three()
        const office = net.id('Office')
        net.macs.get('June')!.sim.down = true
        await net.round(1)
        // Book takes Office out, and is itself taken out on June before June has heard
        net.macs.get('Book')!.group.remove(office)
        await net.round(3)
        net.macs.get('Book')!.sim.down = true
        net.macs.get('June')!.sim.down = false
        net.macs.get('June')!.group.remove(net.id('Book'))
        await net.round(9)
        expect(net.members('June')).toBeNull()
        net.macs.get('Book')!.sim.down = false
        await net.round(70)
        expect(['Book', 'Office', 'June'].map((name) => net.members(name))).toEqual([null, null, null])
        expect(['Book', 'June'].map((name) => net.view(name).leaving)).toEqual([[], []])
    })

    test('taken in again on another Mac: the first one waits for nothing and tells nothing', async () => {
        await three()
        const office = net.id('Office')
        net.macs.get('Office')!.sim.down = true
        await net.round(1)
        net.macs.get('Book')!.group.remove(office)
        await net.round(3)
        expect(net.members('June')).toEqual(['Book', 'June'])
        net.macs.get('Office')!.sim.down = false
        // its app has not heard; June takes it in first
        net.macs.get('Book')!.sim.down = true
        net.link('June', 'Office')
        await net.round(2)
        await net.confirm('June', 'Office')
        net.macs.get('Book')!.sim.down = false
        await net.round(9)
        for (const name of ['Book', 'June', 'Office']) expect(net.members(name), name).toEqual(['Book', 'June', 'Office'])
        expect(net.view('Book').leaving).toEqual([])
    })

    test('told, and its app closed: it is said until the app there has read it', async () => {
        await three()
        const office = net.id('Office')
        net.macs.get('Office')!.sim.appClosed = true
        await net.round(1)
        net.macs.get('Book')!.group.remove(office)
        await net.round(4)
        expect(net.view('Book').leaving).toEqual([{ id: office, name: 'Office', itself: 'told', doneOn: ['Book', 'June'], waiting: [] }])
        net.macs.get('Office')!.sim.appClosed = false
        await net.round(70)
        expect(net.members('Office')).toBeNull()
        expect(net.view('Book').leaving).toEqual([])
    })

    test('what is not known is said: a Mac that has not said whom it opens, members that are off', async () => {
        for (const name of ['Book', 'June']) net.add(name)
        net.add('Office', { before35: true })
        net.linkAll('Book', 'Office', 'June')
        await net.round(2)
        await net.confirm('Book', 'Office', 'June')
        net.macs.get('June')!.sim.down = true
        await net.round(2)
        expect(net.macs.get('Book')!.group.removePlan(net.id('Office'))).toMatchObject({ ownInto: [], unknownInto: ['Book', 'June'], offMembers: ['June'], off: false })
    })

    // of Office and Book: what the group's rows say, what Office says itself, and what is said before Office is taken out
    const said = (name = 'Office'): Record<string, string[]> => {
        const { ownInto, ownFrom, unknownInto, unknownFrom } = net.macs.get('Book')!.group.removePlan(net.id(name))!
        return Object.fromEntries(Object.entries({ ownInto, ownFrom, unknownInto, unknownFrom }).filter(([, names]) => names?.length))
    }
    /** Book and Office in a group; `back`: Office had its own entry for Book when it was made. */
    const pair = async (back: boolean, office: Parameters<GroupNet['add']>[1] = {}): Promise<void> => {
        net.add('Book')
        net.add('Office', office)
        net.link('Book', 'Office')
        if (back) net.link('Office', 'Book')
        await net.round(3)
        expect((await net.confirm('Book', 'Office')).ok).toBe(true)
        await net.round(2)
    }
    const unlink = (from: string, to: string): void => {
        const mac = net.macs.get(from)!
        mac.names = mac.names.filter(({ name }) => name !== to)
        mac.sim.hosts = mac.sim.hosts.filter(({ target }) => target !== to)
    }

    test('it has looked and says it cannot: nothing is said of a key', async () => {
        await pair(false)
        expect(said()).toEqual({ ownFrom: ['Book'] })
    })

    test('an entry made after the group counts', async () => {
        await pair(false)
        net.link('Office', 'Book')
        await net.round(3)
        expect(said()).toEqual({ ownInto: ['Book'], ownFrom: ['Book'] })
    })

    test('it is still looking, or has an entry nobody looks at: not known', async () => {
        await pair(false)
        net.macs.get('Office')!.unlooked = ['server']
        await net.round(3)
        expect(said()).toEqual({ ownFrom: ['Book'], unknownInto: ['Book'] })
        net.macs.get('Office')!.unlooked = []
        await net.round(3)
        expect(said()).toEqual({ ownFrom: ['Book'] })
    })

    test('off, its app closed, or started again without an answer yet: not known, whatever it said before', async () => {
        await pair(false)
        const office = net.macs.get('Office')!
        office.sim.down = true
        await net.round(2)
        expect(said()).toEqual({ ownFrom: ['Book'], unknownInto: ['Book'] })
        office.sim.down = false
        await net.round(3)
        expect(said()).toEqual({ ownFrom: ['Book'] })
        office.sim.appClosed = true
        await net.round(2)
        expect(said()).toEqual({ ownFrom: ['Book'], unknownInto: ['Book'] })
        office.sim.appClosed = false
        await net.round(3)
        await net.restart('Book')
        expect(said()).toEqual({ ownFrom: ['Book'], unknownInto: ['Book'] })
        await net.round(3)
        expect(said()).toEqual({ ownFrom: ['Book'] })
    })

    test('an answer from before a sleep is not one of now', async () => {
        await pair(false)
        expect(said()).toEqual({ ownFrom: ['Book'] })
        net.net.now += 8 * 3_600_000
        expect(said()).toEqual({ ownFrom: ['Book'], unknownInto: ['Book'] })
        await net.round(1)
        expect(said()).toEqual({ ownFrom: ['Book'] })
        // listed twice: the name that answered lately speaks for it
        const catalog = net.catalog('Book') as unknown as { entries: Map<string, object>; deps: { hosts: () => Array<{ hostId: string; target: string; name: string }> } }
        const { hosts } = catalog.deps
        catalog.entries.set('h-second', { ...catalog.entries.get('h-Office')!, macTarget: 'second' })
        catalog.deps.hosts = () => [...hosts(), { hostId: 'h-second', target: 'second', name: 'Office 2' }]
        Object.assign(catalog.entries.get('h-Office')!, { catalogAt: net.net.now - 40_000 })
        expect(net.catalog('Book').listedMacs()).toEqual([expect.objectContaining({ targets: ['Office', 'second'], reachable: true, isFresh: true })])
        expect(said()).toEqual({ ownFrom: ['Book'] })
    })

    test('a Mac whose own entry has not answered since its app started is not sure', async () => {
        await pair(true)
        net.add('Studio')
        net.link('Office', 'Studio')
        net.macs.get('Studio')!.sim.down = true
        await net.round(3)
        expect(net.macs.get('Office')!.group.info().own).toEqual({ to: [net.id('Book')], unsure: true })
        net.macs.get('Studio')!.sim.down = false
        await net.round(1)
        const both = [net.id('Book'), net.id('Studio')].sort()
        expect(net.macs.get('Office')!.group.info().own).toEqual({ to: both })
        await net.restart('Office')
        expect(net.macs.get('Office')!.group.info().own).toEqual({ to: both, unsure: true })
    })

    test('an app from before this: its entry is told, and without one it is not known', async () => {
        await pair(false, { is166: true })
        expect(said()).toEqual({ ownFrom: ['Book'], unknownInto: ['Book'] })
        net.close()
        net = new GroupNet()
        await pair(true, { is166: true })
        expect(said()).toEqual({ ownInto: ['Book'], ownFrom: ['Book'] })
    })

    test('the rows and a Mac differ, either way round: the one that names a login counts', async () => {
        net.add('Studio')
        await pair(true)
        // Studio cannot open the others, so the rows name what each could do
        net.link('Book', 'Studio')
        net.link('Office', 'Studio')
        await net.round(3)
        await net.confirm('Book', 'Studio')
        await net.round(3)
        const rows = net.macs.get('Book')!.group.group!.rows
        expect(rows.find((row) => row.name === 'Studio')!.hasLogin).toMatchObject({ to: [] })
        expect(said('Studio')).toEqual({ ownFrom: ['Book', 'Office'] })
        // named by the rows, and by Book and Office no more
        unlink('Office', 'Studio')
        await net.round(3)
        expect(net.macs.get('Office')!.group.info().own).toEqual({ to: [net.id('Book')] })
        expect(said('Studio')).toEqual({ ownFrom: ['Book', 'Office'] })
        // not named by the rows, and by Studio
        net.link('Studio', 'Office')
        await net.round(3)
        expect(said('Studio')).toEqual({ ownInto: ['Office'], ownFrom: ['Book', 'Office'] })
    })

    test('what is known of its keys changed while the window was open: it is shown first, and the next press takes it out', async () => {
        await pair(false)
        const { group } = net.macs.get('Book')!
        const shown = group.removePlan(net.id('Office'))!
        net.link('Office', 'Book')
        await net.round(3)
        expect(group.remove(net.id('Office'), shown)).toMatchObject({ ok: false, message: expect.stringContaining('nothing was changed') })
        expect(net.members('Book')).toEqual(['Book', 'Office'])
        expect(group.remove(net.id('Office'), group.removePlan(net.id('Office'))!)).toEqual({ ok: true })
        expect(net.members('Book')).toBeNull()
    })

    test('nothing worse became known, or no window asked: it is taken out at once', async () => {
        await pair(true)
        const { group } = net.macs.get('Book')!
        const shown = { ...group.removePlan(net.id('Office'))!, unknownInto: ['Book'] }
        net.macs.get('Office')!.sim.down = true
        await net.round(1)
        expect(group.remove(net.id('Office'), shown)).toEqual({ ok: true })
        net.close()
        net = new GroupNet()
        await pair(false)
        net.link('Office', 'Book')
        await net.round(3)
        expect(net.macs.get('Book')!.group.remove(net.id('Office'))).toEqual({ ok: true })
    })

    test('a member under a new id is still the one an entry leads to, for a Mac that has not asked it since', async () => {
        for (const name of ['Book', 'Office', 'June']) net.add(name)
        net.linkAll('Book', 'Office', 'June')
        await net.round(3)
        await net.confirm('Book', 'Office', 'June')
        await net.round(3)
        const { exchange } = net.net
        net.net.exchange = async (from, host, request) => {
            if (from.name === 'Office' && host.target === 'June') throw new Error('timed out')
            return exchange(from, host, request)
        }
        const old = net.id('June')
        await net.restart('June', { lose: true })
        await net.round(8)
        expect(net.id('June')).not.toBe(old)
        expect(net.macs.get('Office')!.group.info().own!.to).toContain(old)
        expect(said('June')).toEqual({ ownInto: ['Book', 'Office'], ownFrom: ['Book', 'Office'] })
        expect(said('Office')).toEqual({ ownInto: ['Book', 'June'], ownFrom: ['Book', 'June'] })
    })

    test('kept by an app that did not read all of an answer: asked once more, and an older app not again and again', async () => {
        await pair(false)
        const { config } = net.macs.get('Book')!
        const kept = config.get('macGroup') as { seen: Record<string, { info: { own?: unknown } }> }
        for (const { info } of Object.values(kept.seen)) delete info.own
        ;(net as unknown as { startGroup(name: string): void }).startGroup('Book')
        expect(said()).toEqual({ ownFrom: ['Book'], unknownInto: ['Book'] })
        await net.round(2)
        expect(said()).toEqual({ ownFrom: ['Book'] })
        net.close()
        net = new GroupNet()
        await pair(false, { is166: true })
        await net.restart('Book')
        const atStart = net.asks
        await net.round(3)
        expect(net.asks - atStart).toBe(1)
        const before = net.asks
        await net.round(5)
        expect(net.asks).toBe(before)
    })

    test('a steady group asks nobody anything more', async () => {
        await pair(true)
        await net.round(3)
        const before = net.asks
        await net.round(5)
        expect(net.asks).toBe(before)
    })

    test('a word that is not whole is no word: what is missing of it is not known', () => {
        const mac = { id: 'mac-office-1', name: 'Office' }
        const own = (value: unknown): unknown => readGroupInfo({ mac, group: null, reaches: [], own: value })!.own
        expect(own({ to: ['mac-book-0001'] })).toEqual({ to: ['mac-book-0001'] })
        expect(own({ to: ['mac-book-0001', '../x', 7] })).toEqual({ to: ['mac-book-0001'], unsure: true })
        expect(own({ to: [], unsure: 'yes' })).toEqual({ to: [], unsure: true })
        for (const value of [undefined, null, 'x', {}, { to: 'mac-book-0001' }]) expect(own(value)).toBeUndefined()
    })

    test('a Mac under a new id, taken out after: it is gone too', () => {
        const row = (id: string, more: Partial<GroupRow> = {}): GroupRow => ({ id, name: id, version: 1, at: 1, by: 'a', ...more })
        const group = (...rows: GroupRow[]): GroupData => ({ id: 'group-11', rows })
        const before = group(row('a'), row('b'), row('x'))
        const moved = row('x', { removed: true, now: 'y', version: 2 })
        expect(goneFrom(before, group(row('a'), row('b'), moved, row('y')))).toEqual([])
        expect(goneFrom(before, group(row('a'), row('b'), moved, row('y', { removed: true, version: 2 })))).toEqual(['x', 'y'])
    })

    test('a run that was reading this Mac\'s own state does not put the entry back', async () => {
        const dir = fs.mkdtempSync('/tmp/clmac.')
        try {
            const kept = new Map<string, unknown>()
            const hosts = new RemoteHostStore({ get: (key: string) => kept.get(key), set: (key: string, value: unknown) => void kept.set(key, value) })
            const key = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${'A'.repeat(43)}`
            let current = true
            const logins = new GroupLogins({
                me: () => 'mac-me-1', hosts, letSessionsIn: () => undefined, dir, keysFile: path.join(dir, 'keys'),
                reach: async () => { current = false; return { user: 'june', port: 22, hosts: ['me.local'], hostKey: key, problem: null } }
            })
            const group: GroupData = {
                id: 'group-11', rows: ['mac-me-1', 'mac-gone'].map((id) => ({ id, name: id, version: 1, at: 1, by: id, hasLogin: { to: [], from: [] } })),
                cards: { 'mac-gone': { rev: 1, user: 'june', port: 22, hosts: ['gone.local'], hostKey: key, key } }
            }
            await logins.apply(group, undefined, {}, () => current)
            expect(hosts.list()).toEqual([])
            current = true
            await logins.apply(group, undefined, {}, () => true)
            expect(hosts.list().map((host) => host.target)).toEqual(['climanager-mac-gone'])
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    const again = async (): Promise<void> => {
        net.link('Book', 'Office')
        net.link('Office', 'Book')
        await net.round(1)
        expect(await net.confirm('Book', 'Office')).toEqual({ ok: true })
        await net.round(2)
        expect(net.members('Office')).toContain('Book')
    }

    for (const macs of [2, 3]) test(`taken in again and out again (${macs} Macs): it hears at once, as the first time`, async () => {
        for (const name of ['Book', 'Office', 'June'].slice(0, macs)) net.add(name)
        net.linkAll(...net.macs.keys())
        await net.round(2)
        await net.confirm('Book', ...[...net.macs.keys()].slice(1))
        await net.round(3)
        for (const time of ['first', 'second', 'third']) {
            if (time !== 'first') await again()
            expect(net.macs.get('Book')!.group.remove(net.id('Office'))).toEqual({ ok: true })
            await net.round(1)
            expect(net.members('Office'), time).toBeNull()
            await net.round(2)
            expect(net.view('Book').leaving, time).toEqual([])
        }
    })

    test('a word of the first time that arrives after the second does not hold the second back', async () => {
        await three()
        const { group } = net.macs.get('Book')!
        let arrive = (): void => undefined
        net.tellHeld = new Promise((resolve) => { arrive = resolve })
        group.remove(net.id('Office'))
        await expect.poll(() => net.tells.at(-1)).toEqual({ from: 'Book', to: 'Office' })
        net.link('Book', 'Office')
        await net.net.round()
        expect(await net.confirm('Book', 'Office')).toEqual({ ok: true })
        expect(group.remove(net.id('Office'))).toEqual({ ok: true })
        net.tellHeld = null
        arrive()
        await net.round(3)
        expect(net.members('Office')).toBeNull()
        expect(net.view('Book').leaving).toEqual([])
    })

    test('a word of the first time that fails late does not close the sign-in it was added with again', async () => {
        const kept = new Map<string, unknown>()
        const closed: string[] = []
        const fails: Array<() => void> = []
        const key = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${'A'.repeat(43)}`
        const studio: NewMac = {
            id: 'mac-studio', name: 'Studio', ownLogin: false, door: { destination: 'studio', address: 'studio', seen: null },
            card: { rev: 0, user: 'june', port: 22, hosts: ['studio.local'], hostKey: key }
        }
        const group = new MacGroup({
            store: { get: (name) => kept.get(name), set: (name, value) => void kept.set(name, value) }, me: () => ({ id: 'mac-book-1', name: 'Book' }), reached: () => [], ownLogins: () => ({ to: [] }), macs: () => [],
            ask: async () => { throw new Error('off') }, tell: () => new Promise((_resolve, reject) => { fails.push(() => reject(new Error('Connection closed'))) }),
            closeDoor: (destination) => { closed.push(destination) }, onRange: () => undefined, onChange: () => undefined, now: () => 1_000_000
        })
        await group.confirm([], studio)
        await expect.poll(() => fails.length).toBe(1)
        fails[0]()
        await group.look()
        group.remove('mac-studio')
        await expect.poll(() => fails.length).toBe(2)
        expect(await group.confirm([], studio)).toEqual({ ok: true })
        fails[1]()
        await expect.poll(() => fails.length).toBe(3)
        expect(closed).toEqual([])
        fails[2]()
    })

    test('the names of a Mac that is in again, or out again, are tried at once', async () => {
        const dir = fs.mkdtempSync('/tmp/clmac.')
        try {
            const kept = new Map<string, unknown>()
            const ssh = path.join(dir, 'ssh')
            fs.writeFileSync(ssh, `#!/bin/sh\necho "$@" >> '${dir}/tried'\nexit 255\n`, { mode: 0o755 })
            const tries = (): number => (fs.existsSync(`${dir}/tried`) ? fs.readFileSync(`${dir}/tried`, 'utf8').trim().split('\n').length : 0)
            const key = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${'A'.repeat(43)}`
            let now = 1_000_000
            const logins = new GroupLogins({
                me: () => 'mac-me-1', hosts: new RemoteHostStore({ get: (name: string) => kept.get(name), set: (name: string, value: unknown) => void kept.set(name, value) }), letSessionsIn: () => undefined,
                dir, keysFile: path.join(dir, 'keys'), sshBinary: ssh, now: () => now, reach: async () => ({ user: 'june', port: 22, hosts: ['me.local'], hostKey: key, problem: null })
            })
            const card = { rev: 1, user: 'june', port: 22, hosts: ['away.local', 'away.ts.net'], hostKey: key, key }
            const at = (version: number): GroupData => ({
                id: 'group-11', rows: ['mac-me-1', 'mac-away'].map((id) => ({ id, name: id, version, at: 1, by: id, hasLogin: { to: [], from: [] } })), cards: { 'mac-away': card }
            })
            const find = async (group: GroupData | null, leaving = {}): Promise<number> => {
                await logins.apply(group, undefined, leaving)
                const before = tries()
                await logins.find(group, 'mac-away', leaving)
                return tries() - before
            }
            expect(await find(at(1))).toBe(2)
            expect(await find(at(1))).toBe(0)
            expect(await find(null, { 'mac-away': card })).toBe(2)
            expect(await find(at(3))).toBe(2)
            await logins.apply(null, undefined, { 'mac-away': card })
            expect(await find(null, { 'mac-away': card })).toBe(2)
            expect(await find(null, { 'mac-away': card })).toBe(0)
            now += LOOK_FOR_MS
            expect(await find(null, { 'mac-away': card })).toBe(2)
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    for (const when of ['its list was being read', 'one of its sessions was being shown']) test(`taken out while ${when}: none of its sessions comes back`, async () => {
        let hosts = [{ target: 'mini', hostId: 'h-mini', name: 'Mini' }]
        const shown: string[] = []
        const live = ['s-1', 's-2'].map((id) => ({ id, pid: 1, exited: false, hostOwn: true, meta: { name: id } }))
        const takeOut = (): void => { hosts = [] }
        const sessions = new HostSessions({
            store: { get: () => undefined, set: () => undefined }, hosts: () => hosts,
            list: async () => { if (when.startsWith('its list')) takeOut(); return live },
            open: async (info: { id: string }) => { takeOut(); await Promise.resolve(); shown.push(info.id) },
            close: (id: string) => { shown.splice(shown.indexOf(id), 1) }
        } as never)
        await sessions.tick()
        expect(shown).toEqual([])
    })

    test('an old word does not bring it back; taken in again it is back everywhere', async () => {
        await three()
        const before = structuredClone(net.macs.get('June')!.group.group!)
        const office = net.id('Office')
        net.macs.get('Book')!.group.remove(office)
        await net.round(3)
        net.macs.get('Office')!.group.take({ ...before, from: net.id('June'), to: office })
        net.macs.get('Book')!.group.take({ ...before, from: net.id('June'), to: net.id('Book') })
        expect(net.members('Office')).toBeNull()
        expect(net.members('Book')).toEqual(['Book', 'June'])
        net.link('Book', 'Office')
        net.link('Office', 'Book')
        await net.round(2)
        expect(await net.confirm('Book', 'Office')).toEqual({ ok: true })
        await net.round(4)
        for (const name of ['Book', 'Office', 'June']) expect(net.members(name), name).toEqual(['Book', 'June', 'Office'])
    })

    test('the last other one: this Mac is in no group again, and that one is told; one that never comes back can be let go', async () => {
        for (const name of ['Book', 'Office']) net.add(name)
        net.linkAll('Book', 'Office')
        await net.round(2)
        await net.confirm('Book', 'Office')
        await net.round(3)
        net.macs.get('Book')!.group.remove(net.id('Office'))
        await net.round(3)
        expect([net.members('Book'), net.members('Office')]).toEqual([null, null])
        expect(net.view('Book')).toMatchObject({ macs: null, leaving: [] })
        expect(net.macs.get('Book')!.group.remove(net.id('Office'))).toMatchObject({ ok: false })
    })
})
