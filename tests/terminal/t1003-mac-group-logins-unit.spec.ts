import { test, expect } from '@playwright/test'
import { execFileSync, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { aliasMac, appLogin, groupAlias, GROUP_VERSION_MAX, groupMacWords, heardCards, readGroupCard, readGroupData, readGroupTold, type GroupCard, type GroupData, type GroupMacView } from '../../src/shared/macGroup'
import { KeysFileError, setOurLines, withOurs, withoutOurs } from '../../src/main/group/authorizedKeys'
import { ensureGroupKey, gateLine, groupSshArgs, signInHostKeys, sshControlPath, writeSshConfig } from '../../src/main/group/groupFiles'
import { AddMac, type AddMacDeps } from '../../src/main/group/AddMac'
import { DOOR_MS, TELL_AGAIN_MS } from '../../src/main/group/MacGroup'
import { remoteHostLabel, setRemoteHostNames } from '../../src/shared/remoteSession'
import { GroupSshNet } from './fixtures/group-ssh-net'
import { openOverSsh } from '../../src/main/group/groupOverSsh'
import { keyFingerprint } from '../../src/main/group/selfReach'
import { closeBoxes, keygen, ownLogin, sshBox, sshRun, type SshBox } from './fixtures/ssh-box'

/** T1003 — decision 0035 slice 2: a new Mac gets its logins. Real ssh and one throwaway sshd per Mac on loopback; no Electron. */

const past = Math.ceil(TELL_AGAIN_MS / 10_000) + 1
const PERSON = '# mine — héllo\r\nssh-rsa AAAAB3Nza person@old\n\n  # climanager-group:not:ours\nrestrict,command="x" ssh-ed25519 AAAA climanager-group:a:b but more'

test.describe('T1003 a new Mac, over real ssh', () => {
    let net: GroupSshNet
    test.beforeEach(() => { net = new GroupSshNet() })
    test.afterEach(() => net.close())
    const ours = (name: string): string[] => fs.readFileSync(net.macs.get(name)!.box.keysFile, 'latin1').split('\n').filter((line) => / climanager-group:[^ ]+$/.test(line) && line.startsWith('restrict,pty,'))
    const theirs = (name: string): Buffer => withoutOurs(fs.readFileSync(net.macs.get(name)!.box.keysFile))
    const words = (viewer: string, of: string): ReturnType<typeof groupMacWords> => groupMacWords(net.view(viewer).macs!.find((mac) => mac.name === of)!, () => 'then')
    /** `from` runs a command on `to` with the login the app made. */
    const app = (from: string, to: string, command = 'echo in'): { code: number | null; text: string } => {
        const alias = groupAlias(net.id(to))
        return sshRun(net.macs.get(from)!.box, [...groupSshArgs(alias, net.macs.get(from)!.box.groupDir), alias, command])
    }

    /** Book and Office list each other with the person's own keys and are a group; Studio is new, and Book is signed in there. */
    const withStudio = async (): Promise<void> => {
        await net.add('Book', PERSON)
        await net.add('Office')
        await net.add('Studio', PERSON)
        net.own('Book', 'Office', { defaultCwd: '~/proj', claudeAccount: { mode: 'fixed', name: 'work' } })
        net.own('Office', 'Book')
        await net.round(2)
        expect(await net.macs.get('Book')!.group.confirm([net.id('Office')])).toEqual({ ok: true })
        await net.round(3)
        for (const name of ['Book', 'Office']) expect(ours(name), `${name}: no login of ours among Macs that had their own`).toEqual([])
        expect(fs.existsSync(net.macs.get('Book')!.box.groupDir) && fs.existsSync(path.join(net.macs.get('Book')!.box.groupDir, 'id_ed25519'))).toBe(false)
        ownLogin(net.macs.get('Book')!.box, net.macs.get('Studio')!.box)
    }

    test('every direction it adds works, the person\'s lines are byte for byte the same, and the Macs that had their own logins keep them', async () => {
        test.setTimeout(90_000)
        await withStudio()
        const before = Object.fromEntries(['Book', 'Office', 'Studio'].map((name) => [name, fs.readFileSync(net.macs.get(name)!.box.keysFile)]))
        const studio = net.macs.get('Studio')!
        expect(await net.macs.get('Book')!.group.confirm([], net.newMac('Studio'))).toEqual({ ok: true })
        await net.round(1)
        // the login the person signed in with is gone by now: the app's own carry the rest
        fs.writeFileSync(studio.box.keysFile, Buffer.concat([Buffer.from(`${PERSON}\n`), fs.readFileSync(studio.box.keysFile).subarray(before.Studio.length)]))
        before.Studio = Buffer.from(`${PERSON}\n`)
        await net.round(past)
        // the connection made for signing in is done with, once
        expect(net.macs.get('Book')!.closed).toEqual(['Studio'])
        for (const [from, to] of [['Book', 'Studio'], ['Office', 'Studio'], ['Studio', 'Book'], ['Studio', 'Office']]) expect(app(from, to), `${from} → ${to}`).toEqual({ code: 0, text: 'in' })
        expect([ours('Studio').length, ours('Book').length, ours('Office').length]).toEqual([2, 1, 1])
        for (const name of ['Book', 'Office', 'Studio']) {
            expect(theirs(name).equals(before[name]), `${name}: the person's bytes`).toBe(true)
            expect(fs.statSync(net.macs.get(name)!.box.keysFile).mode & 0o777).toBe(0o600)
            expect(net.view(name).macs!.map((mac) => [mac.name, groupMacWords(mac, String).chip.text]).sort(), name).toEqual(['Book', 'Office', 'Studio'].filter((other) => other !== name).map((other) => [other, 'Registered both ways']))
        }
        // entries: made where there was none, with what the confirming Mac's own say; the old ones as they were
        const entry = (name: string, to: string): unknown => studioFields(net.macs.get(name)!.hosts.list().find((host) => host.target === groupAlias(net.id(to))))
        const studioFields = (host: any): unknown => host && { name: host.name, enabled: host.enabled, runsCliManager: host.runsCliManager, ...(host.defaultCwd ? { cwd: host.defaultCwd } : {}), ...(host.claudeAccount ? { account: host.claudeAccount.name } : {}) }
        expect(entry('Studio', 'Office')).toEqual({ name: 'Office', enabled: true, runsCliManager: true, cwd: '~/proj', account: 'work' })
        expect(entry('Studio', 'Book')).toEqual({ name: 'Book', enabled: true, runsCliManager: true })
        expect(net.macs.get('Book')!.hosts.list().map((host) => host.target)).toEqual(['Office', groupAlias(net.id('Studio'))])
        expect([...net.macs.values()].map((mac) => mac.letIn)).toEqual([true, true, true])
        // and 0034 with it
        expect(net.catalog('Office').items('cron').map((item) => item.ownerName).sort()).toEqual(['Book', 'Office', 'Studio'])

        // it rests: nothing is written again
        const files = [...net.macs.values()].flatMap((mac) => [mac.box.keysFile, path.join(mac.box.groupDir, 'config'), path.join(mac.box.groupDir, 'known_hosts'), path.join(mac.box.groupDir, 'gate'), path.join(mac.box.groupDir, 'id_ed25519')])
        const times = files.map((file) => fs.statSync(file).mtimeMs)
        await net.round(3)
        expect(files.map((file) => fs.statSync(file).mtimeMs)).toEqual(times)

        // the private half of a key is in its own file and nowhere else
        for (const mac of net.macs.values()) {
            const secret = fs.readFileSync(path.join(mac.box.groupDir, 'id_ed25519'), 'utf8').split('\n')[2]
            expect(secret.length).toBeGreaterThan(30)
            expect(fs.statSync(path.join(mac.box.groupDir, 'id_ed25519')).mode & 0o777).toBe(0o600)
            for (const other of net.macs.values()) {
                expect(JSON.stringify([...other.config]) + JSON.stringify(other.group.info()) + JSON.stringify(other.group.view()) + other.box.log()).not.toContain(secret)
            }
        }
    })

    test('our line opens a shell and commands, and nothing else; off the gate\'s list it opens nothing, also with the line still there', async () => {
        test.setTimeout(60_000)
        await withStudio()
        await net.macs.get('Book')!.group.confirm([], net.newMac('Studio'))
        await net.round(3)
        const { box } = net.macs.get('Book')!
        const alias = groupAlias(net.id('Studio'))
        const args = groupSshArgs(alias, box.groupDir)
        expect(app('Book', 'Studio', `printf '%s|' "a b" '$HOME' "$(echo x)"`).text).toBe('a b|$HOME|x|')
        expect(sshRun(box, [...args, '-tt', alias, 'tty'], '').text).toMatch(/\/dev\/tty/)
        expect(sshRun(box, [...args, '-W', `127.0.0.1:${net.macs.get('Studio')!.box.port}`, alias]).text).toMatch(/administratively prohibited|forwarding failed/)
        expect(sshRun(box, [...args, '-o', 'ExitOnForwardFailure=yes', '-R', '0:127.0.0.1:1', alias, 'echo open']).text).not.toContain('open\n')
        const studio = net.macs.get('Studio')!.box
        fs.rmSync(path.join(studio.groupDir, 'members', net.id('Book')))
        expect(app('Book', 'Studio')).toEqual({ code: 77, text: 'climanager: this Mac is not in the group' })
        fs.renameSync(path.join(studio.groupDir, 'gate'), path.join(studio.groupDir, 'gone'))
        expect(app('Book', 'Studio').text).not.toBe('in')
        // put right by itself
        await net.macs.get('Studio')!.group.applyLogins()
        expect(app('Book', 'Studio')).toEqual({ code: 0, text: 'in' })
        // a connection that cannot be written down could not be ended later
        const open = path.join(studio.groupDir, 'open')
        expect(fs.readdirSync(open).filter((name) => name.startsWith(net.id('Book'))).length).toBeGreaterThan(0)
        fs.renameSync(open, `${open}.gone`)
        expect(app('Book', 'Studio')).toEqual({ code: 77, text: 'climanager: this connection could not be written down there' })
        fs.renameSync(`${open}.gone`, open)
        // the group ends while the person's file is locked: the line stays, and lets nobody in
        execFileSync('/usr/bin/chflags', ['uchg', studio.keysFile])
        try {
            const ended = await net.macs.get('Studio')!.logins.apply(null)
            expect(ended.problems).toEqual(['keys_file'])
            expect(ours('Studio').length).toBe(2)
            expect(app('Book', 'Studio')).toEqual({ code: 77, text: 'climanager: this Mac is not in the group' })
        } finally {
            execFileSync('/usr/bin/chflags', ['nouchg', studio.keysFile])
        }
        await net.macs.get('Studio')!.logins.apply(null)
        expect(ours('Studio')).toEqual([])
        expect(fs.readdirSync(path.dirname(studio.keysFile)).filter((name) => name.startsWith('.climanager'))).toEqual([])
    })

    test('a new Mac that never answers is not told for ever over the connection made with a password', async () => {
        await withStudio()
        await net.macs.get('Book')!.group.confirm([], net.newMac('Studio'))
        net.macs.get('Studio')!.sim.down = true
        net.macs.get('Studio')!.box.stop()
        await net.round(2)
        expect(net.macs.get('Book')!.closed).toEqual([])
        net.net.now += DOOR_MS
        await net.round(2)
        expect(net.macs.get('Book')!.closed).toEqual(['Studio'])
        expect(net.view('Book').macs!.find((mac) => mac.name === 'Studio')!.signIn).toBe('Studio')
    })

    test('a new Mac that a key of the person\'s opens already gets the app\'s logins like any other', async () => {
        test.setTimeout(60_000)
        await withStudio()
        expect(await net.macs.get('Book')!.group.confirm([], net.newMac('Studio', { ownLogin: true }))).toEqual({ ok: true })
        await net.round(past)
        for (const [from, to] of [['Book', 'Studio'], ['Office', 'Studio'], ['Studio', 'Book'], ['Studio', 'Office']]) expect(app(from, to), `${from} → ${to}`).toEqual({ code: 0, text: 'in' })
        expect(words('Book', 'Studio').chip.text).toBe('Registered both ways')
        expect(net.macs.get('Book')!.group.group!.rows.find((row) => row.name === 'Studio')!.hasLogin).toEqual({ to: [], from: [], own: [net.id('Book')] })
        // «Sessions from other Macs», switched off by the person since, stays off
        net.macs.get('Studio')!.letIn = false
        await net.round(past)
        expect(net.macs.get('Studio')!.letIn).toBe(false)
    })

    test('a connection of the person\'s own key does not stand in for the app\'s login to the same Mac', async () => {
        test.setTimeout(60_000)
        await withStudio()
        await net.macs.get('Book')!.group.confirm([], net.newMac('Studio'))
        await net.round(3)
        const { box } = net.macs.get('Book')!
        const alias = groupAlias(net.id('Studio'))
        sshRun(box, ['-o', 'ControlMaster=yes', '-o', `ControlPath=${sshControlPath('Studio', box.controlDir)}`, '-o', 'ControlPersist=30', 'Studio', 'exit 0'])
        const args = [...groupSshArgs(alias, box.groupDir), alias, 'echo in']
        fs.rmSync(path.join(net.macs.get('Studio')!.box.groupDir, 'members', net.id('Book')))
        expect(sshRun(box, ['-o', `ControlPath=${path.join(box.controlDir, '%C')}`, ...args]).text, 'the trap is real').toBe('in')
        expect(sshRun(box, ['-o', `ControlPath=${sshControlPath(alias, box.controlDir)}`, ...args]).text).toContain('not in the group')
    })

    test('a Mac nobody can sign in to yet signs in to the others; when Remote Login is on, they come to it', async () => {
        test.setTimeout(60_000)
        await withStudio()
        const book = net.macs.get('Book')!
        book.unreachable = true
        await book.group.confirm([], net.newMac('Studio'))
        await net.round(past)
        expect(app('Book', 'Studio')).toEqual({ code: 0, text: 'in' })
        expect(net.macs.get('Studio')!.hosts.list().map((host) => host.name)).toEqual(['Office'])
        expect(net.view('Book').me.problem).toBe('remote_login_off')
        book.unreachable = false
        await net.round(past)
        expect(app('Studio', 'Book')).toEqual({ code: 0, text: 'in' })
        expect(words('Studio', 'Book').chip.text).toBe('Registered both ways')
    })

    test('a login found missing after the group was made is offered, and made when asked', async () => {
        test.setTimeout(60_000)
        await net.add('Book', PERSON)
        await net.add('Office')
        await net.add('June')
        for (const [from, to] of [['Book', 'Office'], ['Office', 'Book'], ['Book', 'June'], ['June', 'Book'], ['June', 'Office']]) net.own(from, to)
        await net.round(1)
        net.macs.get('Office')!.sim.down = true
        await net.round(2)
        // what Office had said is lost, as if it had never been asked
        const book = net.macs.get('Book')!
        const kept = book.config.get('macGroup') as { seen: Record<string, unknown> }
        delete kept.seen[net.id('Office')]
        ;(book.group as unknown as { kept: { seen: Record<string, unknown> } }).kept.seen = structuredClone(kept.seen)
        expect(await book.group.confirm([net.id('Office'), net.id('June')])).toEqual({ ok: true })
        net.macs.get('Office')!.sim.down = false
        await net.round(past)
        expect(ours('June')).toEqual([])
        const office = net.view('Book').macs!.find((mac) => mac.name === 'Office')!
        expect(office.missing).toEqual([{ from: 'Office', to: 'June' }])
        expect(book.group.makeLogins(net.id('Office'))).toEqual({ ok: true })
        await net.round(past)
        expect(app('Office', 'June')).toEqual({ code: 0, text: 'in' })
        expect([ours('June').length, ours('Office').length, ours('Book').length]).toEqual([1, 0, 0])
        expect(net.view('Book').macs!.map((mac) => mac.missing)).toEqual([[], []])
        expect(book.group.makeLogins(net.id('Office'))).toMatchObject({ ok: false })
        // a login of the person's that went since, and that a row still names: asked for on the other Mac's row
        const officeHosts = net.macs.get('Office')!.hosts
        const row = book.group.group!.rows.find((entry) => entry.name === 'Office')!
        expect(row.hasLogin!.to).toContain(net.id('Book'))
        officeHosts.remove(officeHosts.list().find((host) => host.name === 'Book')!.id)
        await net.round(past)
        expect(net.macs.get('June')!.group.makeLogins(net.id('Book'))).toEqual({ ok: true })
        await net.round(past)
        expect(app('Office', 'Book')).toEqual({ code: 0, text: 'in' })
        expect(app('Office', 'June')).toEqual({ code: 0, text: 'in' })
    })

    test('no other member can put its key in a Mac\'s place', async () => {
        test.setTimeout(60_000)
        await withStudio()
        await net.macs.get('Book')!.group.confirm([], net.newMac('Studio'))
        await net.round(past)
        const book = net.macs.get('Book')!
        const forged = structuredClone(net.macs.get('Office')!.group.group!)
        const key = keygen(path.join(book.box.root, 'forged'))
        for (const name of ['Studio', 'Book']) forged.cards![net.id(name)] = { rev: GROUP_VERSION_MAX, user: 'x', port: 1, hosts: ['evil.example'], hostKey: key, key }
        const cards = JSON.stringify(book.group.group!.cards)
        book.group.take({ ...forged, from: net.id('Office'), to: net.id('Book') })
        await net.round(1)
        expect(JSON.stringify(book.group.group!.cards)).toBe(cards)
        expect(fs.readFileSync(path.join(book.box.groupDir, 'config'), 'utf8')).not.toContain('evil.example')
        expect(fs.readFileSync(book.box.keysFile, 'latin1')).not.toContain(key)
    })

    test('another machine at its address is refused; a Mac that is off registers when it is on', async () => {
        test.setTimeout(90_000)
        await withStudio()
        net.macs.get('Office')!.sim.down = true
        net.macs.get('Office')!.box.stop()
        await net.round(3)
        await net.macs.get('Book')!.group.confirm([], net.newMac('Studio'))
        await net.round(6)
        expect(words('Book', 'Studio')).toEqual({ chip: { tone: 'wait', text: 'Registering · 1 of 2' }, notes: ['Reached on the same network only.', 'Registered both ways with Book.'], warnings: ['Office is off — it registers by itself when it is on.'] })
        expect(words('Book', 'Office').chip.text).toBe('Off · as of then')
        expect(ours('Office')).toEqual([])
        await net.macs.get('Office')!.box.restart()
        net.macs.get('Office')!.sim.down = false
        await net.round(past)
        expect(app('Office', 'Studio')).toEqual({ code: 0, text: 'in' })
        expect(words('Book', 'Studio').chip.text).toBe('Registered both ways')

        await net.macs.get('Studio')!.box.restart(true)
        const swapped = app('Book', 'Studio')
        expect(swapped.code).toBe(255)
        expect(swapped.text).toMatch(/HOST IDENTIFICATION HAS CHANGED|verification failed/)
        await net.round(2)
        expect(words('Book', 'Studio').chip.tone).toBe('off')
    })

    test('a keys file that cannot be read whole is left alone and said so; it goes on once it can', async () => {
        test.setTimeout(90_000)
        await withStudio()
        const studio = net.macs.get('Studio')!
        const office = net.macs.get('Office')!.box.keysFile
        const kept = fs.readFileSync(office)
        fs.chmodSync(office, 0o000)
        await net.macs.get('Book')!.group.confirm([], net.newMac('Studio'))
        // signed in with a key stays possible for the test's own exchanges: Office's own sshd cannot read the file either
        const login = net.macs.get('Office')!
        await net.round(3)
        expect(login.group.info().mac.problems ?? []).toEqual(login.group.group?.cards ? ['keys_file'] : [])
        fs.chmodSync(office, 0o600)
        expect(fs.readFileSync(office).equals(kept)).toBe(true)
        await net.round(past)
        expect(theirs('Office').equals(kept)).toBe(true)
        expect(app('Studio', 'Office')).toEqual({ code: 0, text: 'in' })
        expect(login.group.info().mac.problems).toBeUndefined()

        // Remote Login off there: its row says where the switch is, and the rest goes on
        studio.problem = 'remote_login_off'
        await net.round(3)
        expect(words('Book', 'Studio').warnings).toEqual(['Remote Login is off there: System Settings › General › Sharing. The rest goes on once it is on.'])
        studio.problem = null
        await net.round(3)
        expect(words('Book', 'Studio').warnings).toEqual([])
    })

    test('a direction that was missing among registered Macs is made the same way, and only that one', async () => {
        test.setTimeout(60_000)
        await net.add('Book', PERSON)
        await net.add('Office')
        net.own('Book', 'Office')
        await net.round(3)
        const offer = net.view('Book').candidates[0]
        expect(offer.needs).toEqual([{ from: 'Office', to: 'Book' }])
        expect(fs.readFileSync(net.macs.get('Book')!.box.keysFile, 'latin1')).toBe(Buffer.from(PERSON).toString('latin1'))
        await net.macs.get('Book')!.group.confirm([net.id('Office')])
        await net.round(past)
        expect(app('Office', 'Book')).toEqual({ code: 0, text: 'in' })
        expect([ours('Book').length, ours('Office').length]).toEqual([1, 0])
        expect(net.macs.get('Book')!.hosts.list().map((host) => host.target)).toEqual(['Office'])
        expect(words('Book', 'Office').chip.text).toBe('Registered both ways')
        expect(words('Office', 'Book').chip.text).toBe('Registered both ways')
    })
})

test.describe('T1003 signing in to a new Mac', () => {
    let boxes: SshBox[] = []
    test.afterEach(() => closeBoxes(boxes.splice(0)))

    test('the key it names must be the one the person said yes to; an open connection is no login of theirs; it ends', async () => {
        test.setTimeout(60_000)
        const [book, studio] = boxes = [await sshBox('Book'), await sshBox('Studio')]
        ownLogin(book, studio, { alias: 'studio', known: false })
        const signedKeys = path.join(book.groupDir, 'known_hosts.signin')
        const way = fs.readFileSync(studio.keysFile)
        let hostKey = keygen(path.join(book.root, 'another'))
        let macs = [{ id: 'mac-Book', name: 'Book', off: false }]
        let signedIn: (ok: boolean) => void = () => undefined
        let waits = false
        const again: unknown[] = []
        const deps: AddMacDeps = {
            sshBinary: book.ssh, controlDir: book.controlDir, dir: book.groupDir, knownHosts: path.join(book.home, '.ssh', 'known_hosts'), me: () => macs[0], macs: () => macs,
            ask: async () => ({ mac: { id: 'mac-Studio', name: 'Studio', version: '1.2.3', reach: { user: 'june', port: studio.port, hosts: ['studio.local'], hostKey, problem: null } }, group: null, reaches: [] }),
            isOpen: async () => true, waitsForSignIn: () => waits, signedInAgain: (...given) => { again.push(given.slice(0, 2)); return { ok: true } }, leftOut: () => ['Air'], confirm: async () => ({ ok: true }), onData: () => undefined, onSignedIn: (ok) => signedIn(ok),
            // the person's «yes», then ssh as it is
            spawnPty: (file, args) => {
                // what the person types at the prompt: the way in is there for this one sign-in
                fs.writeFileSync(studio.keysFile, way, { mode: 0o600 })
                fs.writeFileSync(signedKeys, `[127.0.0.1]:${studio.port} ${studio.hostKey()}\n`)
                const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'ignore'] })
                return { onData: (listener) => child.stdout!.on('data', (data) => listener(String(data))), onExit: (listener) => child.on('exit', (code) => listener({ exitCode: code ?? 1 })), write: () => undefined, resize: () => undefined, kill: () => child.kill() }
            }
        }
        const adding = new AddMac(deps)
        const signIn = async (mac: AddMac): Promise<boolean> => {
            const done = new Promise<boolean>((resolve) => { signedIn = resolve })
            expect(mac.signIn({ cols: 80, rows: 10 })).toBe(true)
            return done
        }
        expect(await adding.start('studio')).toEqual({ step: 'signin' })
        expect(await signIn(adding)).toBe(true)
        expect(await adding.look()).toEqual({ step: 'error', message: 'Studio names another ssh host key than the machine you signed in to at studio has. It is not added, and nothing was changed.' })
        hostKey = studio.hostKey()
        expect(await adding.look()).toMatchObject({ step: 'confirm', plan: { name: 'Studio', version: '1.2.3', macs: ['Book', 'Studio'], leftOut: ['Air'] } })
        macs = [...macs, { id: 'mac-Office', name: 'Office', off: false }]
        expect(await adding.confirm()).toMatchObject({ ok: false, message: expect.stringContaining('not the ones listed') })

        // the app was closed and the connection is still there, while no key of theirs opens that Mac
        fs.rmSync(studio.keysFile)
        const check = (): number | null => sshRun(book, ['-O', 'check', '-o', `ControlPath=${path.join(book.controlDir, 'in-%C')}`, 'studio']).code
        expect(check()).toBe(0)
        const later = new AddMac(deps)
        expect(await later.start('studio')).toEqual({ step: 'signin' })
        expect(await signIn(later)).toBe(true)
        expect(await later.look()).toMatchObject({ step: 'confirm', plan: { lines: expect.arrayContaining([{ name: 'Studio', count: 2 }]) } })
        later.cancel()
        await expect.poll(check).not.toBe(0)
        // the same Mac, a member by now that has not answered under its own login: it is taken for that, and the connection stays
        waits = true
        fs.rmSync(studio.keysFile)
        macs = [...macs, { id: 'mac-Studio', name: 'Studio', off: true }]
        expect(await later.start('studio')).toEqual({ step: 'signin' })
        expect(await signIn(later)).toBe(true)
        expect(await later.look()).toEqual({ step: 'done' })
        expect(again).toEqual([['mac-Studio', studio.hostKey()]])
        later.cancel()
        expect(check()).toBe(0)
        later.closeConnection('studio')
        await expect.poll(check).not.toBe(0)

        // said yes to before, and signed in with a key of theirs: a call with a connection of its own knows the host key too
        fs.writeFileSync(studio.keysFile, way, { mode: 0o600 })
        const options = { sshBinary: book.ssh, controlDir: book.controlDir }
        await expect(openOverSsh('studio', options)).rejects.toThrow('Host key verification failed')
        expect(await openOverSsh('studio', { ...options, options: signInHostKeys(book.groupDir, deps.knownHosts) })).toBe(false)

        // set up anew: both keys are told apart, and the new one is taken only when the person says so
        await studio.restart(true)
        const mine = fs.readFileSync(deps.knownHosts, 'utf8')
        const anew = new AddMac(deps)
        const told = await anew.start('studio')
        expect(told).toMatchObject({ step: 'error', newKey: true, message: expect.stringContaining('another ssh host key than before: SHA256:') })
        expect((told as { message: string }).message).toContain(keyFingerprint(studio.hostKey()))
        expect(await anew.start('studio')).toMatchObject({ step: 'error', newKey: true })
        expect(await anew.start('studio', true)).toEqual({ step: 'signin' })
        // not asked for: the same words again do nothing by themselves
        fs.writeFileSync(signedKeys, `[127.0.0.1]:${studio.port} ${hostKey}\n`)
        expect(await anew.start('studio', true)).toMatchObject({ step: 'error', newKey: true })
        // the old key in the person's own file is theirs to take out
        fs.writeFileSync(signedKeys, '')
        fs.appendFileSync(deps.knownHosts, `[127.0.0.1]:${studio.port} ${hostKey}\n`)
        const own = await anew.start('studio')
        expect(own).toMatchObject({ step: 'error', message: expect.stringContaining('your own known hosts file') })
        expect(own).not.toHaveProperty('newKey')
        expect(await anew.start('studio', true)).toMatchObject({ step: 'error' })
        expect(fs.readFileSync(deps.knownHosts, 'utf8')).toBe(`${mine}[127.0.0.1]:${studio.port} ${hostKey}\n`)

        // the folder those connections are in is this user's own, or nothing is done
        fs.symlinkSync(book.home, path.join(book.root, 'planted'))
        expect(await new AddMac({ ...deps, controlDir: path.join(book.root, 'planted') }).start('studio')).toMatchObject({ step: 'error', message: expect.stringContaining('own folder') })
    })
})

test.describe('T1003 the files', () => {
    let dir: string
    test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-keys-')) })
    test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
    const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI' + 'A'.repeat(43)
    const line = (mac: string): string => gateLine('group-1', mac, KEY, '/Users/x/.climanager/group')!

    test('whatever the person\'s file holds, our lines come and go without a byte of theirs changing', () => {
        const pieces = ['', '\n', '# c\n', 'ssh-rsa AAAA a@b\n', '\r\n', 'ssh-rsa AAAA a@b\r\n', '  \n', 'caf\u00e9\n', '\u00ff\u00fe\n', `x ${line('mac-1')}\n`, `${line('mac-1')} more\n`, `#${line('mac-1')}\n`, 'no newline']
        let seed = 7
        const next = (max: number): number => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed % max }
        for (let i = 0; i < 400; i++) {
            const text = Buffer.from(Array.from({ length: next(5) }, () => pieces[next(pieces.length)]).join(''), 'latin1')
            const one = withOurs(text, [line('mac-1')])
            const two = withOurs(one, [line('mac-1'), line('mac-2')])
            expect(withoutOurs(one).equals(text)).toBe(true)
            expect(withoutOurs(two).equals(text)).toBe(true)
            expect(withOurs(two, []).equals(text)).toBe(true)
            const lines = two.toString('latin1').split('\n')
            const open = text.length > 0 && text[text.length - 1] !== 10
            expect(lines.filter((entry) => entry === (open ? `${line('mac-1')}+` : line('mac-1')))).toHaveLength(1)
            expect(two[two.length - 1]).toBe(10)
            // an editor that ends every line with CR LF: ours go all the same
            expect(withoutOurs(Buffer.from(two.toString('latin1').replace(/\r?\n/g, '\r\n'), 'latin1')).toString('latin1')).not.toMatch(/^restrict,pty,command="[^"\n]*" ssh-ed25519 \S+ climanager-group:\S+\r?$/m)
            // a line added after ours by another program stays, ours go
            const appended = Buffer.concat([two, Buffer.from('later\n')])
            expect(withoutOurs(appended).toString('latin1')).toBe(`${text.toString('latin1')}${text.length && text[text.length - 1] !== 10 ? '\n' : ''}later\n`)
        }
    })

    test('the file: made 0600, a link stays a link, a mode stays; unreadable, a folder, a broken link or binary is refused', () => {
        const file = path.join(dir, 'ssh', 'authorized_keys')
        expect(setOurLines(file, [line('mac-1')])).toBe(true)
        expect([fs.statSync(file).mode & 0o777, fs.statSync(path.dirname(file)).mode & 0o777]).toEqual([0o600, 0o700])
        expect(setOurLines(file, [line('mac-1')])).toBe(false)
        const real = path.join(dir, 'dotfiles-keys')
        fs.writeFileSync(real, 'mine\n', { mode: 0o644 })
        const link = path.join(dir, 'link')
        fs.symlinkSync(real, link)
        setOurLines(link, [line('mac-1')])
        expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
        expect(fs.readFileSync(real, 'utf8')).toBe(`mine\n${line('mac-1')}\n`)
        expect(fs.statSync(real).mode & 0o777).toBe(0o644)
        const refused = (at: string): void => expect(() => setOurLines(at, [line('mac-1')]), at).toThrow(KeysFileError)
        fs.mkdirSync(path.join(dir, 'folder'))
        refused(path.join(dir, 'folder'))
        fs.symlinkSync(path.join(dir, 'nothing'), path.join(dir, 'broken'))
        refused(path.join(dir, 'broken'))
        expect(fs.existsSync(path.join(dir, 'nothing'))).toBe(false)
        fs.writeFileSync(path.join(dir, 'binary'), Buffer.from([1, 0, 2]))
        refused(path.join(dir, 'binary'))
        fs.writeFileSync(path.join(dir, 'locked'), 'mine\n', { mode: 0o000 })
        refused(path.join(dir, 'locked'))
        fs.linkSync(real, path.join(dir, 'second-name'))
        refused(real)
        fs.rmSync(path.join(dir, 'second-name'))
        // its ACL and extended attributes stay with it
        execFileSync('/bin/chmod', ['+a', 'everyone deny delete_child', real])
        execFileSync('/usr/bin/xattr', ['-w', 'user.note', 'mine', real])
        expect(setOurLines(real, [line('mac-1'), line('mac-2')])).toBe(true)
        expect(execFileSync('/bin/ls', ['-le', real], { encoding: 'utf8' })).toContain('everyone deny')
        expect(execFileSync('/usr/bin/xattr', ['-p', 'user.note', real], { encoding: 'utf8' })).toBe('mine\n')
        // an ACL that forbids putting another file in its place: left as it is, and no copy stays behind
        execFileSync('/bin/chmod', ['+a', 'everyone deny delete', real])
        const kept = fs.readFileSync(real)
        expect(() => setOurLines(real, [line('mac-1')])).toThrow(KeysFileError)
        expect(fs.readFileSync(real).equals(kept)).toBe(true)
        execFileSync('/bin/chmod', ['-N', real])
        expect(() => setOurLines(file, ['ssh-ed25519 AAAA anyone'])).toThrow(KeysFileError)
        expect(fs.readdirSync(dir).filter((name) => name.includes('climanager'))).toEqual([])
    })

    test('names, addresses and keys that could say more than they should are not taken', () => {
        const card: GroupCard = { rev: 1, user: 'june', port: 22, hosts: ['studio.tail1.ts.net', 'studio.local', '100.1.2.3'], hostKey: KEY, key: KEY }
        expect(readGroupCard(card)).toEqual(card)
        const bad: Array<Partial<Record<keyof GroupCard, unknown>>> = [
            { user: 'june\n  ProxyCommand x' }, { user: '-oProxyCommand=x' }, { user: 'a b' }, { user: '' }, { port: 0 }, { port: 70_000 }, { port: '22' }, { hosts: [] },
            { hosts: ['-oProxyCommand=x'] }, { hosts: ['a\nHost *'] }, { hosts: ['a b'] }, { hosts: ['$(x)'] }, { hosts: ['a', 'b', 'c', 'd', 'e'] }, { hostKey: `${KEY}\nother ${KEY}` },
            { hostKey: undefined }, { hostKey: undefined, hosts: [], key: undefined }, { hosts: [], hostKey: KEY }, { hostKey: KEY.replace('ed25519', 'rsa') }, { key: `command="x" ${KEY}` }, { key: `${KEY} comment` }, { key: KEY.slice(0, -1) }, { rev: -1 }
        ]
        for (const over of bad) expect(readGroupCard({ ...card, ...over }), JSON.stringify(over)).toBeNull()
        // no host key and no name: it lets nobody in, and its key is known
        expect(readGroupCard({ rev: 1, user: 'june', port: 22, hosts: [], key: KEY })).toEqual({ rev: 1, user: 'june', port: 22, hosts: [], key: KEY })
        const row = { id: 'mac-11111', name: 'M', version: 1, at: 1, by: 'mac-11111' }
        expect(readGroupData({ id: 'group-11', rows: [row], cards: { 'mac-other': card } })).toBeNull()
        expect(readGroupTold({ id: 'group-11', rows: [row], from: 'mac-11111', to: 'mac-22222', entries: { 'mac-11111': { defaultCwd: 5, account: 'x' }, '../x': {} }, seen: { host: 'a b', port: 1 } })).toEqual({ id: 'group-11', rows: [row], from: 'mac-11111', to: 'mac-22222', entries: { 'mac-11111': { account: 'x' } } })
        expect(gateLine('group-1', 'mac-1', KEY, '/Users/x "y"/g')).toBeNull()
        expect(gateLine('group-1', 'mac-1', `${KEY} x`, '/g')).toBeNull()
        expect([aliasMac('climanager-1234abcd'), aliasMac('climanager-'), aliasMac('climanager-x y zzzzzz'), aliasMac('macmini'), aliasMac('me@climanager-1234abcd')]).toEqual(['1234abcd', null, null, null, null])
        expect(groupSshArgs('macmini', '/g')).toEqual([])
        expect(groupSshArgs('climanager-1234abcd', '/g')).toEqual(['-F', '/g/config'])
    })

    test('whose word counts about a Mac: its own, and the first one of anyone', () => {
        const card = (host: string, rev: number): GroupCard => ({ rev, user: 'june', port: 22, hosts: [host], hostKey: KEY })
        const mine = { me: card('me', 2), a: card('a', 3), added: card('added', 0) }
        const said = { me: card('x', 9), a: card('x', 9), b: card('x', 9), added: card('x', 1), late: card('late', 4) }
        const taken = heardCards(mine, said, 'b', 'me')
        expect(Object.fromEntries(Object.entries(taken).map(([id, entry]) => [id, entry.hosts[0]]))).toEqual({ me: 'me', a: 'a', added: 'x', b: 'x', late: 'late' })
        // its own newest word, also when a store that was lost starts to count again
        expect(heardCards(mine, { a: card('moved', 1) }, 'a', 'me').a.hosts).toEqual(['moved'])
        expect(heardCards({}, { me: card('me', 5) }, 'b', 'me').me.rev).toBe(5)
    })

    test('which directions the app makes: none between Macs that had their own, all of a new one but the one signed in with a key', () => {
        const row = (id: string, hasLogin?: { to: string[]; from: string[] }): GroupData['rows'][number] => ({ id, name: id, version: 1, at: 1, by: 'a', ...(hasLogin ? { hasLogin } : {}) })
        const group: GroupData = { id: 'group-11', rows: [row('a'), row('b'), row('n', { to: [], from: ['a'] }), row('d', { to: [], from: [] }), { ...row('gone', { to: [], from: [] }), removed: true }] }
        const made = ['a', 'b', 'n', 'd', 'gone'].flatMap((from) => ['a', 'b', 'n', 'd', 'gone'].filter((to) => appLogin(group, from, to)).map((to) => `${from}>${to}`))
        expect(made).toEqual(['a>d', 'b>n', 'b>d', 'n>a', 'n>b', 'n>d', 'd>a', 'd>b', 'd>n'])
    })

    test('a member is called by its entry\'s name wherever a session on it is shown', () => {
        try {
            setRemoteHostNames([{ target: 'climanager-1234abcd', name: 'Studio' }, { target: 'june@mini.local', name: 'Mini' }])
            expect(['climanager-1234abcd', 'climanager-99999999', 'june@mini.local', 'climanager-x'].map(remoteHostLabel)).toEqual(['Studio', 'another Mac', 'mini.local', 'climanager-x'])
        } finally {
            setRemoteHostNames([])
        }
    })

    test('one key per Mac, made once; ssh\'s config names the one that answered', async () => {
        const [a, b] = await Promise.all([ensureGroupKey(dir), ensureGroupKey(dir)])
        expect(a).toBe(b)
        expect(await ensureGroupKey(dir)).toBe(a)
        const key = keygen(path.join(dir, 'x'))
        const group: GroupData = {
            id: 'group-11', rows: ['me-1111111', 'n-22222222'].map((id) => ({ id, name: id, version: 1, at: 1, by: 'me-1111111', hasLogin: { to: [], from: [] } })),
            cards: { 'n-22222222': { rev: 1, user: 'june', port: 2222, hosts: ['studio.ts.net', 'studio.local'], hostKey: key } }
        }
        const host = (): string => /HostName (.*)/.exec(fs.readFileSync(path.join(dir, 'config'), 'utf8'))![1]
        writeSshConfig(group, 'me-1111111', {}, dir)
        expect(host()).toBe('studio.ts.net')
        writeSshConfig(group, 'me-1111111', { 'n-22222222': 'studio.local' }, dir)
        expect(host()).toBe('studio.local')
        writeSshConfig(group, 'me-1111111', { 'n-22222222': 'evil.example' }, dir)
        expect(host()).toBe('studio.ts.net')
        writeSshConfig(null, 'me-1111111', {}, dir)
        expect(fs.readFileSync(path.join(dir, 'config'), 'utf8')).not.toContain('Host climanager-')
        expect(fs.readFileSync(path.join(dir, 'known_hosts'), 'utf8')).toBe('')
    })

    test('the words of a Mac that is being set up', () => {
        const mac = (over: Partial<GroupMacView>): GroupMacView => ({ id: 'm', name: 'M', hostIds: ['h'], off: null, appClosed: false, update: false, bothWith: [], without: [{ name: 'A', off: false }], notTold: [], otherGroup: null, setting: true, signIn: null, problems: [], sameNetwork: false, missing: [], ...over })
        expect(groupMacWords(mac({ off: { asOf: null } }), String)).toEqual({ chip: { tone: 'wait', text: 'Registering · 0 of 1' }, notes: [], warnings: ['It has not answered under its new login yet.'] })
        expect(groupMacWords(mac({ bothWith: ['A', 'B'], without: [{ name: 'C', off: true }, { name: 'D', off: true }] }), String).warnings).toEqual(['C and D are off — they register by themselves when they are on.'])
    })
})
