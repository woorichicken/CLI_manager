import { test, expect } from '@playwright/test'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import { groupAlias } from '../../src/shared/macGroup'
import { withoutOurs } from '../../src/main/group/authorizedKeys'
import { groupSshArgs, openConnections } from '../../src/main/group/groupFiles'
import { TELL_LEAVING_MAX_MS } from '../../src/main/group/MacGroup'
import { GroupNet } from './fixtures/group-net'
import { GroupSshNet } from './fixtures/group-ssh-net'
import { sshRun } from './fixtures/ssh-box'

/** T1005 — decision 0035 slice 3: a Mac taken out has no way in and no connection left; the person's own stay. */

test.describe('T1005 taking a Mac out, over real ssh', () => {
    let net: GroupSshNet
    const open: ChildProcess[] = []
    test.beforeEach(() => { net = new GroupSshNet() })
    test.afterEach(() => {
        for (const child of open.splice(0)) child.kill('SIGKILL')
        net.close()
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
        expect(net.view('Book').leaving).toEqual([{ id: studioId, name: 'Studio', told: false, doneOn: ['Book', 'Office'], waiting: [] }])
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
        const started = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(bystander.pid)], { encoding: 'utf8', env: { LC_ALL: 'C' } })
        fs.writeFileSync(path.join(dir, `mac-gone.${bystander.pid}`), started)
        await logins.apply(null)
        await expect.poll(() => ended(bystander)).toBe(true)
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
        expect(net.view('Book').leaving).toEqual([{ id: office, name: 'Office', told: true, doneOn: ['Book'], waiting: ['June'] }])
        await net.restart('Book')
        net.macs.get('June')!.sim.down = false
        await net.round(9)
        expect(net.members('June')).toEqual(['Book', 'June'])
        expect(net.macs.get('June')!.names.map((entry) => entry.name)).toEqual(['Book'])
        expect(net.view('Book').leaving).toEqual([])
        expect(net.shown('Book')).toEqual(['Book', 'June'])
        expect(net.shown('Office')).toEqual(['Office'])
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
