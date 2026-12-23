import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { aliasMac, appLogin, groupAlias, groupMacWords, readGroupCard, readGroupData, readGroupTold, type GroupCard, type GroupData, type GroupMacView } from '../../src/shared/macGroup'
import { KeysFileError, setOurLines, withOurs, withoutOurs } from '../../src/main/group/authorizedKeys'
import { ensureGroupKey, gateLine, groupSshArgs, writeSshConfig } from '../../src/main/group/groupFiles'
import { TELL_AGAIN_MS } from '../../src/main/group/MacGroup'
import { GroupSshNet } from './fixtures/group-ssh-net'
import { keygen, ownLogin, sshRun } from './fixtures/ssh-box'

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
            expect(lines.filter((entry) => entry === line('mac-1'))).toHaveLength(1)
            // a line added after ours by another program stays, ours go
            const appended = Buffer.concat([two, Buffer.from(two.length && two[two.length - 1] !== 10 ? '\nlater\n' : 'later\n')])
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
        expect(() => setOurLines(file, ['ssh-ed25519 AAAA anyone'])).toThrow(KeysFileError)
        expect(fs.readdirSync(dir).filter((name) => name.includes('climanager'))).toEqual([])
    })

    test('names, addresses and keys that could say more than they should are not taken', () => {
        const card: GroupCard = { rev: 1, user: 'june', port: 22, hosts: ['studio.tail1.ts.net', 'studio.local', '100.1.2.3'], hostKey: KEY, key: KEY }
        expect(readGroupCard(card)).toEqual(card)
        const bad: Array<Partial<Record<keyof GroupCard, unknown>>> = [
            { user: 'june\n  ProxyCommand x' }, { user: '-oProxyCommand=x' }, { user: 'a b' }, { user: '' }, { port: 0 }, { port: 70_000 }, { port: '22' }, { hosts: [] },
            { hosts: ['-oProxyCommand=x'] }, { hosts: ['a\nHost *'] }, { hosts: ['a b'] }, { hosts: ['$(x)'] }, { hosts: ['a', 'b', 'c', 'd', 'e'] }, { hostKey: `${KEY}\nother ${KEY}` },
            { hostKey: KEY.replace('ed25519', 'rsa') }, { key: `command="x" ${KEY}` }, { key: `${KEY} comment` }, { key: KEY.slice(0, -1) }, { rev: -1 }
        ]
        for (const over of bad) expect(readGroupCard({ ...card, ...over }), JSON.stringify(over)).toBeNull()
        const row = { id: 'mac-11111', name: 'M', version: 1, at: 1, by: 'mac-11111' }
        expect(readGroupData({ id: 'group-11', rows: [row], cards: { 'mac-other': card } })).toBeNull()
        expect(readGroupTold({ id: 'group-11', rows: [row], from: 'mac-11111', to: 'mac-2', entries: { 'mac-11111': { defaultCwd: 5, account: 'x' }, '../x': {} }, seen: { host: 'a b', port: 1 } })).toEqual({ id: 'group-11', rows: [row], from: 'mac-11111', to: 'mac-2', entries: { 'mac-11111': { account: 'x' } } })
        expect(gateLine('group-1', 'mac-1', KEY, '/Users/x "y"/g')).toBeNull()
        expect(gateLine('group-1', 'mac-1', `${KEY} x`, '/g')).toBeNull()
        expect([aliasMac('climanager-1234abcd'), aliasMac('climanager-'), aliasMac('climanager-x y zzzzzz'), aliasMac('macmini'), aliasMac('me@climanager-1234abcd')]).toEqual(['1234abcd', null, null, null, null])
        expect(groupSshArgs('macmini', '/g')).toEqual([])
        expect(groupSshArgs('climanager-1234abcd', '/g')).toEqual(['-F', '/g/config'])
    })

    test('which directions the app makes: none between Macs that had their own, all of a new one but the one signed in with a key', () => {
        const row = (id: string, hasLogin?: { to: string[]; from: string[] }): GroupData['rows'][number] => ({ id, name: id, version: 1, at: 1, by: 'a', ...(hasLogin ? { hasLogin } : {}) })
        const group: GroupData = { id: 'group-11', rows: [row('a'), row('b'), row('n', { to: [], from: ['a'] }), row('d', { to: [], from: [] }), { ...row('gone', { to: [], from: [] }), removed: true }] }
        const made = ['a', 'b', 'n', 'd', 'gone'].flatMap((from) => ['a', 'b', 'n', 'd', 'gone'].filter((to) => appLogin(group, from, to)).map((to) => `${from}>${to}`))
        expect(made).toEqual(['a>d', 'b>n', 'b>d', 'n>a', 'n>b', 'n>d', 'd>a', 'd>b', 'd>n'])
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
        const mac = (over: Partial<GroupMacView>): GroupMacView => ({ id: 'm', name: 'M', hostIds: ['h'], off: null, appClosed: false, update: false, bothWith: [], without: [{ name: 'A', off: false }], notTold: [], otherGroup: null, setting: true, signIn: null, problems: [], sameNetwork: false, ...over })
        expect(groupMacWords(mac({ off: { asOf: null } }), String)).toEqual({ chip: { tone: 'wait', text: 'Registering · 0 of 1' }, notes: [], warnings: ['It has not answered under its new login yet.'] })
        expect(groupMacWords(mac({ bothWith: ['A', 'B'], without: [{ name: 'C', off: true }, { name: 'D', off: true }] }), String).warnings).toEqual(['C and D are off — they register by themselves when they are on.'])
    })
})
