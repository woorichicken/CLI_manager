import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { GROUP_MACS_MAX, groupMacWords, mergeRows, newerRow, readGroupData, readGroupTold, type GroupMacView, type GroupRow, type GroupTold } from '../../src/shared/macGroup'
import { TELL_AGAIN_MS } from '../../src/main/group/MacGroup'
import { askOverSsh, tellCommand, tellOverSsh } from '../../src/main/group/groupOverSsh'
import { privateFolder } from '../../src/main/group/groupFiles'
import { ToldFolder } from '../../src/main/group/toldFolder'
import { NoticeShare } from '../../src/main/NoticeShare'
import { NoticeStore, type NoticeFromMac, type NoticeOrigin } from '../../src/main/NoticeStore'
import { sandbox } from './fixtures/fake-ssh-host'
import { GroupNet } from './fixtures/group-net'
import { sharedItems } from './fixtures/host-catalog-net'

/** T1001 — decision 0035 slice 1: the Macs already registered become one group (no Electron). */

const roundsPastTellAgain = Math.ceil(TELL_AGAIN_MS / 10_000) + 2

test.describe('T1001 one group of the Macs already registered', () => {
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
    }

    test('confirmed on one Mac, it is on all three; one Mac under two names counts once and keeps both', async () => {
        await three()
        const names = JSON.stringify(net.macs.get('Book')!.names)
        const offer = net.view('Book')
        expect(offer.macs).toBeNull()
        expect(offer.candidates.map((mac) => [mac.name, mac.otherNames, mac.reachesBack])).toEqual([['June', [], true], ['Office', ['Office client'], true]].sort((a, b) => (offer.candidates[0].name === a[0] ? -1 : 1)))
        expect(net.members('June')).toBeNull()

        expect(await net.confirm('Book', 'Office', 'June')).toEqual({ ok: true })
        await net.round(3)
        for (const name of ['Book', 'Office', 'June']) {
            expect(net.members(name), name).toEqual(['Book', 'June', 'Office'])
            const macs = net.view(name).macs!
            expect(macs).toHaveLength(2)
            expect(macs.map((mac) => groupMacWords(mac, String).chip.text), name).toEqual(['Registered both ways', 'Registered both ways'])
        }
        expect(new Set(['Book', 'Office', 'June'].map((name) => net.macs.get(name)!.group.group!.id)).size).toBe(1)
        expect(net.view('Book').macs!.find((mac) => mac.name === 'Office')!.hostIds).toEqual(['h-Office', 'h-Office-2'])
        expect(JSON.stringify(net.macs.get('Book')!.names)).toBe(names)
        // each other Mac was told by the one it was confirmed on, once
        expect(net.tells).toEqual(expect.arrayContaining([{ from: 'Book', to: 'Office' }, { from: 'Book', to: 'June' }]))
        expect(net.tells).toHaveLength(2)
    })

    test('a token alone adds nobody: rows and claims in the exchange, a file for another Mac, one from outside', async () => {
        await three()
        net.add('Thief')
        net.link('Thief', 'Book')
        await net.confirm('Book', 'Office', 'June')
        await net.round(3)
        const book = net.macs.get('Book')!
        const before = JSON.stringify(book.group.group)
        const row = (id: string): GroupRow => ({ id, name: 'Thief', version: 99, at: 1, by: net.id('Office') })
        const forged = { id: book.group.group!.id, rows: [...book.group.group!.rows, row(net.id('Thief'))] }
        const answer = net.catalog('Book').answer({
            mac: { id: net.id('Office'), name: 'Office' }, since: 0, group: { mark: 'x', ...forged }, macs: [{ id: net.id('Thief'), name: 'Thief', pulse: 9, answeredAt: 1, resting: false }],
            shared: { kinds: ['cron'], holds: {}, group: forged }
        })
        expect(JSON.stringify(answer)).not.toContain('Thief session')
        await net.round(3)
        expect(JSON.stringify(book.group.group)).toBe(before)
        expect(net.members('June')).toEqual(['Book', 'June', 'Office'])
        // over ssh too: only for this Mac, only from a Mac of the group it names, and never over another group
        const told = (over: Partial<GroupTold>): GroupTold => ({ ...forged, from: net.id('Office'), to: net.id('Book'), ...over })
        book.group.take(told({ to: net.id('June') }))
        book.group.take(told({ from: 'mac-nobody' }))
        book.group.take(told({ id: 'group-of-thieves', rows: [row(net.id('Thief')), { ...row(net.id('Book')), name: 'Book' }], from: net.id('Thief') }))
        expect(JSON.stringify(book.group.group)).toBe(before)
        expect(net.shown('Thief')).toEqual(['Thief'])
        expect(net.shown('Book')).toEqual(['Book', 'June', 'Office'])
    })

    test('a Mac that is off is told when it answers — also after the confirming app was closed, or the file was lost on the way', async () => {
        await three()
        net.macs.get('June')!.sim.down = true
        await net.round(3)
        expect(net.view('Book').candidates.find((mac) => mac.name === 'June')!.off).toBe(true)
        await net.confirm('Book', 'Office', 'June')
        await net.round(3)
        expect(net.members('Office')).toEqual(['Book', 'June', 'Office'])
        const words = (viewer: string, of: string): ReturnType<typeof groupMacWords> => groupMacWords(net.view(viewer).macs!.find((mac) => mac.name === of)!, () => '3:22 PM')
        expect(words('Book', 'June')).toEqual({ chip: { tone: 'off', text: 'Off · as of 3:22 PM' }, notes: ['Has not been told about Book and Office yet. It hears of it when it is on.'], warnings: [] })
        expect(words('Book', 'Office').chip.text).toBe('Registered both ways')

        await net.restart('Book')
        net.macs.get('June')!.sim.down = false
        net.cutTells = true
        await net.round(3)
        expect(net.members('June')).toBeNull()
        net.cutTells = false
        await net.round(roundsPastTellAgain)
        expect(net.members('June')).toEqual(['Book', 'June', 'Office'])
        expect(words('Book', 'June').chip.text).toBe('Registered both ways')
    })

    test('written while its app was closed, it is read when the app starts', async () => {
        await three()
        await net.confirm('Book', 'Office', 'June')
        net.macs.get('June')!.sim.appClosed = true
        // the look that was under way had already seen it
        await net.macs.get('Book')!.group.look()
        expect(net.macs.get('June')!.waiting.length).toBeGreaterThan(0)
        net.readTold()
        expect(net.members('June')).toBeNull()
        net.macs.get('June')!.sim.appClosed = false
        net.readTold()
        expect(net.members('June')).toEqual(['Book', 'June', 'Office'])
    })

    test('0034 stays inside the group: a listed Mac that is not in it neither gives nor gets, both ways, and what was shared goes', async () => {
        await three()
        net.add('Studio')
        net.link('Book', 'Studio')
        net.link('Studio', 'Book')
        await net.round(3)
        expect(net.shown('Studio')).toEqual(['Book', 'June', 'Office', 'Studio'])
        expect(net.shown('Book')).toEqual(['Book', 'June', 'Office', 'Studio'])
        const notice = (id: string, from: string): Parameters<NoticeStore['receive']> => [
            { id, text: 'hello', target: { all: true }, until: null, createdAt: 1, updatedAt: 1, reached: [] } as never, { id: net.id(from), name: from, former: [] }, new Set()
        ]
        const notices = (): NoticeStore => {
            const kept = new Map<string, unknown>()
            return new NoticeStore({ get: (key: string) => kept.get(key), set: (key: string, value: unknown) => void kept.set(key, value) } as never, () => undefined)
        }
        for (const name of ['Book', 'Studio']) net.macs.get(name)!.notices = notices()
        net.macs.get('Studio')!.notices!.receive(...notice('n-book', 'Book'))
        net.macs.get('Book')!.notices!.receive(...notice('n-studio', 'Studio'))
        net.macs.get('Book')!.notices!.receive(...notice('n-june', 'June'))

        await net.confirm('Book', 'Office', 'June')
        await net.round(4)
        expect(net.shown('Book')).toEqual(['Book', 'June', 'Office'])
        expect(net.shown('Studio')).toEqual(['Studio'])
        expect(net.macs.get('Studio')!.notices!.list().map((n) => n.id)).toEqual([])
        expect(net.macs.get('Book')!.notices!.list().map((n) => n.id)).toEqual(['n-june'])
        // sessions are not part of it: they go on as before
        expect(net.net.view('Studio', 'Book')!.unreachable).toBe(false)
        net.net.wire.length = 0
        await net.round(2)
        const between = net.net.wire.filter((call) => [call.from, call.to].includes('Studio'))
        expect(between.length).toBeGreaterThan(0)
        for (const call of between) expect(JSON.stringify(call), 'nothing of a job goes either way').not.toContain('job 0 of the morning')
        // taken in later, it is as if it had always been: everything comes, both ways
        expect(net.view('Book').candidates.map((mac) => mac.name)).toEqual(['Studio'])
        expect(await net.confirm('Book', 'Studio')).toEqual({ ok: true })
        await net.round(5)
        expect(net.members('Studio')).toEqual(['Book', 'June', 'Office', 'Studio'])
        expect(net.shown('Studio')).toEqual(['Book', 'June', 'Office', 'Studio'])
        expect(net.shown('Office')).toContain('Studio')
    })

    test('an app from before: a member marked «Update needed», shared with as before, told once it is updated', async () => {
        await three()
        net.macs.get('June')!.before35 = true
        await net.round(3)
        await net.confirm('Book', 'Office', 'June')
        await net.round(3)
        const june = (): GroupMacView => net.view('Book').macs!.find((mac) => mac.name === 'June')!
        expect(groupMacWords(june(), String).chip.text).toBe('Update needed')
        expect(net.tells.filter((tell) => tell.to === 'June')).toEqual([])
        expect(net.shown('Book')).toEqual(['Book', 'June', 'Office'])
        expect(net.shown('June')).toEqual(['Book', 'June', 'Office'])
        net.macs.get('June')!.before35 = false
        await net.round(4)
        expect(net.members('June')).toEqual(['Book', 'June', 'Office'])
        expect(groupMacWords(june(), String).chip.text).toBe('Registered both ways')
    })

    test('confirmed on two Macs at about the same time: one group in the end; a Mac of another group is refused by its Macs\' names', async () => {
        await three()
        await Promise.all([net.confirm('Book', 'Office', 'June'), net.confirm('June', 'Book', 'Office')])
        await net.round(roundsPastTellAgain)
        const groups = ['Book', 'Office', 'June'].map((name) => net.macs.get(name)!.group.group!)
        expect(new Set(groups.map((group) => JSON.stringify(group))).size).toBe(1)
        expect(net.members('Office')).toEqual(['Book', 'June', 'Office'])

        net.add('Home')
        net.add('Air')
        net.linkAll('Home', 'Air')
        net.link('Home', 'June')
        await net.round(2)
        await net.confirm('Home', 'Air')
        await net.round(2)
        const refused = await net.confirm('Home', 'June')
        expect(refused).toEqual({ ok: false, message: 'June is in a group with Book and Office. Take it out there first — nothing was changed.' })
        expect(net.members('Home')).toEqual(['Air', 'Home'])
        expect(net.members('June')).toEqual(['Book', 'June', 'Office'])
        expect(net.view('Home').candidates.find((mac) => mac.name === 'June')!.otherGroup).toEqual(['Book', 'Office'])
    })

    test('a member whose own id changed stays that member for all — also one that nobody lists, or that adds a Mac first; a copied disk does not', async () => {
        for (const name of ['Book', 'Office', 'June', 'Studio']) net.add(name)
        // nobody lists Book, the laptop the person sits at
        net.link('Book', 'Office')
        net.link('Book', 'June')
        net.link('Book', 'Studio')
        net.linkAll('Office', 'June')
        await net.round(2)
        await net.confirm('Book', 'Office', 'June')
        await net.round(3)
        const was = net.id('Book')
        await net.restart('Book', { lose: true })
        net.macs.get('Office')!.sim.down = true
        await net.round(1)
        expect(net.id('Book')).not.toBe(was)
        expect(await net.confirm('Book', 'Studio')).toEqual({ ok: true })
        net.macs.get('Office')!.sim.down = false
        await net.round(roundsPastTellAgain)
        for (const name of ['Book', 'Office', 'June', 'Studio']) {
            expect(net.members(name), name).toEqual(['Book', 'June', 'Office', 'Studio'])
            expect(net.macs.get(name)!.group.group!.rows.find((row) => row.id === was), name).toMatchObject({ removed: true, now: net.id('Book') })
        }
        expect(net.shown('Office')).toEqual(expect.arrayContaining(['Book', 'June', 'Office']))

        // Migration Assistant: the same config.json on another machine
        const copy = net.macs.get('June')!
        copy.machine = 'another machine'
        await net.restart('June', { lose: true })
        expect(copy.group.group).toBeNull()
        await net.round(3)
        expect(net.members('June')).toBeNull()
        expect(net.members('Book')).toHaveLength(4)
        expect(net.shown('June')).not.toContain('Book')
    })

    test('another Mac that claims to have been a member does not become one', async () => {
        await three()
        await net.confirm('Book', 'Office', 'June')
        await net.round(3)
        const thief = net.add('Thief')
        net.link('Book', 'Thief')
        const group = net.macs.get('Book')!.group.group!
        const forged = { ...group.rows.find((row) => row.name === 'June')!, version: 9, removed: true as const, now: net.id('Thief') }
        thief.config.set('macGroup', { group: { id: group.id, rows: [...group.rows.filter((row) => row.name !== 'June'), forged, { id: net.id('Thief'), name: 'Thief', version: 9, at: 1, by: net.id('Thief') }] }, me: net.id('Thief') })
        await net.restart('Thief')
        net.macs.get('June')!.sim.down = true
        await net.round(4)
        expect(net.members('Book')).toEqual(['Book', 'June', 'Office'])
        expect(net.members('Office')).toEqual(['Book', 'June', 'Office'])
        expect(net.shown('Book')).not.toContain('Thief')
    })

    test('a Mac outside the group cannot talk a member out of it, and an old word does not go round', async () => {
        for (const name of ['Book', 'June', 'Air']) net.add(name)
        net.link('Book', 'June')
        net.linkAll('June', 'Air')
        await net.round(3)
        await net.confirm('Book', 'June')
        await net.round(6)
        expect(net.shown('June')).toEqual(['Book', 'June'])
        expect(net.shown('Air')).toEqual(['Air'])
        net.catalog('June').answer({ mac: { id: 'mac-made-up', name: 'x' }, since: 0, shared: { kinds: [], holds: {}, away: [net.id('Book'), 'mac-made-up'] } })
        await net.round(1)
        expect(net.shown('June')).toEqual(['Book', 'June'])

        // two that list each other, left out and taken in later
        net.add('Studio')
        net.link('Book', 'Air')
        net.link('Book', 'Studio')
        net.linkAll('Air', 'Studio')
        await net.round(4)
        expect(net.shown('Studio')).toEqual(['Air', 'Studio'])
        expect(await net.confirm('Book', 'Air', 'Studio')).toEqual({ ok: true })
        await net.round(6)
        for (const name of ['Air', 'Studio']) expect(net.shown(name), name).toEqual(expect.arrayContaining(['Air', 'Book', 'Studio']))
    })

    test('a member the confirming Mac has no way to hears of the change from a member it asks itself', async () => {
        for (const name of ['Book', 'Office', 'Studio']) net.add(name)
        net.link('Book', 'Office')
        net.link('Office', 'Studio')
        await net.round(2)
        await net.confirm('Book', 'Office')
        await net.round(3)
        expect(await net.confirm('Office', 'Studio')).toEqual({ ok: true })
        await net.round(4)
        for (const name of ['Book', 'Office', 'Studio']) expect(net.members(name), name).toEqual(['Book', 'Office', 'Studio'])
        const row = net.view('Office').macs!.find((mac) => mac.name === 'Book')!
        expect(groupMacWords(row, String)).toMatchObject({ chip: { text: 'Not registered here' }, warnings: ['This Mac has no entry for it, so it is not reached from here.'] })
    })

    test('two Macs each confirm with a third that is off: it takes one, and the other group ends instead of holding its Mac', async () => {
        await three()
        net.macs.get('Office')!.sim.down = true
        await net.round(2)
        expect(await net.confirm('Book', 'Office')).toEqual({ ok: true })
        expect(await net.confirm('June', 'Office')).toEqual({ ok: true })
        net.macs.get('Office')!.sim.down = false
        await net.round(roundsPastTellAgain)
        const taken = net.members('Office')!.includes('Book') ? 'Book' : 'June'
        const other = taken === 'Book' ? 'June' : 'Book'
        expect(net.members(taken)).toEqual([taken, 'Office'].sort())
        expect(net.members(other)).toBeNull()
        expect(await net.confirm('Office', other)).toEqual({ ok: true })
        await net.round(4)
        for (const name of ['Book', 'June', 'Office']) expect(net.members(name), name).toEqual(['Book', 'June', 'Office'])
    })

    test('a notice a Mac was given before it was left out still ends there', async () => {
        await three()
        net.add('Studio')
        net.link('Book', 'Studio')
        net.link('Studio', 'Book')
        await net.round(3)
        const store = (): NoticeStore => {
            const kept = new Map<string, unknown>()
            return new NoticeStore({ get: (key: string) => kept.get(key), set: (key: string, value: unknown) => void kept.set(key, value) } as never, () => undefined)
        }
        const [mine, theirs] = [store(), store()]
        net.macs.get('Studio')!.notices = theirs
        const inside = (id: string): boolean => net.catalog('Studio').inRange(id)
        const received: Array<{ keep?: string[]; released?: boolean }> = []
        const share = new NoticeShare({
            store: mine, me: () => net.catalog('Book').me, now: () => net.net.now,
            macs: () => net.catalog('Book').listedMacs().filter((mac) => mac.name === 'Studio').map((mac) => ({ ...mac, outside: !net.catalog('Book').inRange(mac.id!) })),
            call: async (_host, _path, raw) => {
                const body = raw as { origin: NoticeOrigin; keep?: string[]; notice?: NoticeFromMac }
                const answer = (status: number, value: unknown): { status: number; body: Buffer } => ({ status, body: Buffer.from(JSON.stringify(value)) })
                received.push(body.keep ? { keep: body.keep } : { released: body.notice!.releasedAt !== undefined })
                if (body.keep) return answer(200, { copies: theirs.keepCopies(body.origin, new Set(body.keep)).map((n) => ({ id: n.id, version: n.updatedAt, sessions: [] })) })
                if (!inside(body.origin.id) && !(body.notice!.releasedAt !== undefined && theirs.hadCopy(body.notice!.id, body.origin))) return answer(409, { error: { code: 'not_in_group', message: 'no' } })
                theirs.receive(body.notice!, body.origin, new Set(['s-studio']))
                return answer(200, { sessions: [] })
            }
        })
        const told = mine.create({ text: 'do not push', target: { all: true }, until: null, client: 'app', macs: 'all' }, net.net.now)!
        const quiet = mine.create({ text: 'something else', target: { all: true }, until: null, client: 'app', macs: 'all' }, net.net.now)!
        await share.tick()
        expect(theirs.list().map((n) => n.text).sort()).toEqual(['do not push', 'something else'])

        await net.confirm('Book', 'Office', 'June')
        await net.round(3)
        expect(theirs.list()).toEqual([])
        received.length = 0
        await share.tick()
        expect(received).toEqual([{ keep: [] }])
        mine.release(told.id, { to: ['s-studio'], here: [], text: 'push again' }, net.net.now)
        await share.tick()
        const end = theirs.list().find((n) => n.id === told.id)!
        expect(end).toMatchObject({ releaseText: 'push again', releaseTo: ['s-studio'] })
        expect(end.sessions['s-studio'].release).toEqual({})
        // nothing new goes there
        mine.update(quiet.id, { text: 'edited' }, net.net.now)
        mine.create({ text: 'for the group', target: { all: true }, until: null, client: 'app', macs: 'all' }, net.net.now)
        await share.tick()
        expect(theirs.list().map((n) => n.id)).toEqual([told.id])
        expect(share.macs().map((mac) => mac.outside)).toEqual([true])
    })

    test(`at most ${GROUP_MACS_MAX} Macs also when several are added at the same moment`, async () => {
        const names = Array.from({ length: GROUP_MACS_MAX + 2 }, (_, i) => `M${i}`)
        for (const name of names) net.add(name)
        net.linkAll(...names)
        await net.round(2)
        expect(await net.confirm('M0', ...names.slice(1, GROUP_MACS_MAX - 1))).toEqual({ ok: true })
        const { group } = net.macs.get('M0')!
        const answers = await Promise.all(names.slice(GROUP_MACS_MAX - 1).map((name) => group.confirm([net.catalog(name).me.id])))
        expect(answers.filter((answer) => answer.ok)).toHaveLength(1)
        expect(group.members()).toHaveLength(GROUP_MACS_MAX)
    })

    test(`at most ${GROUP_MACS_MAX} Macs, and a group that rests costs no request`, async () => {
        const names = Array.from({ length: GROUP_MACS_MAX + 1 }, (_, i) => `M${i}`)
        for (const name of names) net.add(name, { items: sharedItems(name, { crons: 2, items: 3 }) })
        net.linkAll(...names)
        await net.round(2)
        expect(await net.confirm('M0', ...names.slice(1))).toEqual({ ok: false, message: `A group holds at most ${GROUP_MACS_MAX} Macs. Nothing was changed.` })
        expect(net.members('M0')).toBeNull()
        expect(await net.confirm('M0', ...names.slice(1, GROUP_MACS_MAX))).toEqual({ ok: true })
        await net.round(3)
        for (const name of names.slice(0, GROUP_MACS_MAX)) expect(net.members(name), name).toHaveLength(GROUP_MACS_MAX)
        expect(await net.confirm('M0', 'M10')).toMatchObject({ ok: false })
        await net.round(2)
        net.asks = 0
        net.tells = []
        net.net.resetStats()
        await net.round(6)
        expect({ asks: net.asks, tells: net.tells.length }).toEqual({ asks: 0, tells: 0 })
        // the exchanges are the same ones as before the group
        expect(net.net.stats.requests).toBe(6 * names.length * (names.length - 1))
    })

    test('«Not now» holds for these Macs, and another one asks again', async () => {
        await three()
        net.macs.get('Book')!.group.notNow()
        expect(net.view('Book').dismissed).toBe(true)
        await net.restart('Book')
        expect(net.view('Book').dismissed).toBe(true)
        net.add('Studio')
        net.link('Book', 'Studio')
        await net.round(2)
        expect(net.view('Book').dismissed).toBe(false)
    })
})

test.describe('T1001 what one Mac writes on another', () => {
    const told: GroupTold = {
        id: 'group-of-Book', from: 'mac-Book', to: 'mac-Mini',
        rows: [{ id: 'mac-Book', name: 'Book', version: 1, at: 5, by: 'mac-Book' }, { id: 'mac-Mini', name: '미니 $(touch x) \'"', version: 1, at: 5, by: 'mac-Book' }]
    }
    const files = (dir: string): string[] => fs.readdirSync(dir, { recursive: true }).map(String).sort()

    test('over ssh, whole or not at all, for the owner\'s eyes, and nothing in ~/.ssh', async () => {
        const box = sandbox({ tmux: false, apiForward: true })
        try {
            fs.mkdirSync(path.join(box.home, '.ssh'), { mode: 0o700 })
            fs.writeFileSync(path.join(box.home, '.ssh', 'authorized_keys'), '# mine\n', { mode: 0o600 })
            const options = { sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'control') }
            await tellOverSsh('mini', told, options)
            const dir = path.join(box.home, '.climanager', 'group', 'told')
            const file = path.join(dir, 'mac-Book.json')
            expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(told)
            expect([fs.statSync(file).mode & 0o777, fs.statSync(dir).mode & 0o777]).toEqual([0o600, 0o700])
            // a connection cut half-way: the file of before stays, and nothing half-written is left
            const command = tellCommand('mac-Book', 500)
            expect(() => execFileSync('/bin/sh', ['-c', command], { input: 'only a part', env: { HOME: box.home, PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'pipe'] })).toThrow()
            expect(files(dir)).toEqual(['mac-Book.json'])
            expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(told)
            expect(files(path.join(box.home, '.ssh'))).toEqual(['authorized_keys'])
            expect(fs.readFileSync(path.join(box.home, '.ssh', 'authorized_keys'), 'utf8')).toBe('# mine\n')
            fs.writeFileSync(path.join(box.root, 'fail-hosts'), 'mini\n')
            await expect(tellOverSsh('mini', told, options)).rejects.toThrow()
            await expect(tellOverSsh('-oProxyCommand=x', told, options)).rejects.toThrow('valid ssh destination')
            fs.rmSync(path.join(box.root, 'fail-hosts'))
            // asked, a Mac answers from the file of its own user, whatever its shell prints first
            await expect(askOverSsh('mini', options)).rejects.toThrow('nothing about groups')
            fs.writeFileSync(path.join(path.dirname(dir), 'info.json'), JSON.stringify({ mac: { id: 'mac-Mini', name: '미니' } }))
            expect(await askOverSsh('mini', options)).toEqual({ mac: { id: 'mac-Mini', name: '미니' } })
            // the folder of the kept connections is this user's, or nothing goes through it
            fs.symlinkSync(box.home, path.join(box.root, 'planted'))
            await expect(askOverSsh('mini', { ...options, controlDir: path.join(box.root, 'planted') })).rejects.toThrow('own folder')
            fs.mkdirSync(path.join(box.root, 'loose'), { mode: 0o777 })
            fs.chmodSync(path.join(box.root, 'loose'), 0o777)
            expect(fs.statSync(privateFolder(path.join(box.root, 'loose'))).mode & 0o777).toBe(0o700)
            expect(() => tellCommand('a; rm -rf ~', 1)).toThrow()
        } finally {
            fs.rmSync(box.root, { recursive: true, force: true })
        }
    })

    test('the folder is read once each; what is not such a file is left out', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-told-'))
        try {
            const dir = path.join(root, 'told')
            fs.mkdirSync(dir)
            const taken: GroupTold[] = []
            const folder = new ToldFolder(dir, (value) => taken.push(value))
            fs.writeFileSync(path.join(dir, 'mac-Book.json'), JSON.stringify(told))
            fs.writeFileSync(path.join(dir, 'mac-Other.json'), JSON.stringify(told))
            fs.writeFileSync(path.join(dir, 'mac-Bad.json'), '{"id":')
            fs.writeFileSync(path.join(dir, 'mac-Big.json'), JSON.stringify({ ...told, from: 'mac-Big', pad: 'x'.repeat(70_000) }))
            fs.writeFileSync(path.join(root, 'secret.json'), JSON.stringify({ ...told, from: 'mac-Link' }))
            fs.symlinkSync(path.join(root, 'secret.json'), path.join(dir, 'mac-Link.json'))
            execFileSync('/usr/bin/mkfifo', [path.join(dir, 'mac-Pipe.json')])
            fs.writeFileSync(path.join(dir, '.mac-Half.123'), 'half')
            folder.read()
            expect(taken).toEqual([told])
            expect(files(dir)).toEqual(['.mac-Half.123'])
            expect(fs.existsSync(path.join(root, 'secret.json'))).toBe(true)
            folder.read()
            expect(taken).toHaveLength(1)
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })

    test('half a group is not one; names are one line; the same rows win on every Mac', () => {
        expect(readGroupTold(told)).toEqual(told)
        expect(readGroupTold({ ...told, rows: [...told.rows, { id: 'x y', name: 'n', version: 1, at: 1, by: 'mac-Book' }] })).toBeNull()
        expect(readGroupTold({ ...told, rows: [told.rows[0], told.rows[0]] })).toBeNull()
        expect(readGroupTold({ ...told, from: '../../etc' })).toBeNull()
        // too short to be told from an alias of the person's: the app's own ssh config would be passed by
        expect(readGroupTold({ ...told, rows: [...told.rows, { id: 'mac', name: 'n', version: 1, at: 1, by: 'mac-Book' }] })).toBeNull()
        expect(readGroupData({ id: 'group-1', rows: Array.from({ length: 41 }, (_, i) => ({ id: `mac-000${i}`, name: 'n', version: 1, at: 1, by: 'mac-0000' })) })).toBeNull()
        expect(readGroupData({ id: 'group-12', rows: [{ id: 'mac-0001', name: 'a\u0000\n b\u2028c', version: 1, at: 1, by: 'mac-0001' }] })!.rows[0].name).toBe('a b c')
        const row = (over: Partial<GroupRow>): GroupRow => ({ id: 'm', name: 'M', version: 2, at: 1, by: 'a', ...over })
        const pairs: Array<[GroupRow, GroupRow, GroupRow]> = [
            [row({}), row({ version: 3 }), row({ version: 3 })],
            [row({}), row({ removed: true }), row({ removed: true })],
            [row({ version: 3 }), row({ removed: true }), row({ version: 3 })],
            [row({ by: 'b' }), row({}), row({})]
        ]
        for (const [a, b, wins] of pairs) {
            expect(newerRow(a, b)).toEqual(wins)
            expect(newerRow(b, a)).toEqual(wins)
            expect(mergeRows([a], [b])).toEqual(mergeRows([b], [a]))
        }
    })

    test('what a build that does not know them dropped of a row is still true: the same change keeps both marks', () => {
        const row: GroupRow = { id: 'mac-11111', name: 'M', version: 2, at: 5, by: 'mac-22222', hasLogin: { to: ['mac-22222'], from: [], over: ['mac-33333'] }, noLogins: true }
        const { noLogins: _mark, ...rest } = row
        const dropped: GroupRow = { ...rest, hasLogin: { to: ['mac-22222'], from: [] } }
        for (const rows of [mergeRows([row], [dropped]), mergeRows([dropped], [row])]) expect(rows).toEqual([row])
        // another change of the same number is another word, not half of this one
        for (const other of [{ ...dropped, at: 6 }, { ...dropped, by: 'mac-44444' }]) expect([row, other]).toContainEqual(newerRow(row, other))
        expect(newerRow(row, { ...dropped, version: 3 }).noLogins).toBeUndefined()
    })

    test('the words of a row', () => {
        const mac = (over: Partial<GroupMacView>): GroupMacView => ({ id: 'm', name: 'M', hostIds: ['h'], off: null, appClosed: false, update: false, bothWith: ['A', 'B'], without: [], notTold: [], otherGroup: null, setting: false, signIn: null, problems: [], sameNetwork: false, missing: [], ...over })
        const words = (over: Partial<GroupMacView>): ReturnType<typeof groupMacWords> => groupMacWords(mac(over), () => '3:22 PM')
        expect(words({})).toEqual({ chip: { tone: 'ok', text: 'Registered both ways' }, notes: [], warnings: [] })
        expect(words({ without: [{ name: 'C', off: true }] })).toEqual({ chip: { tone: 'wait', text: 'Registered · 2 of 3' }, notes: ['Registered both ways with A and B.'], warnings: ['C is off.'] })
        expect(words({ bothWith: ['A'], without: [{ name: 'B', off: false }] }).warnings).toEqual(['Not registered both ways with B.'])
        expect(words({ off: { asOf: null } }).chip).toEqual({ tone: 'off', text: 'Off' })
        expect(words({ update: true }).chip.text).toBe('Update needed')
        expect(words({ appClosed: true }).chip).toEqual({ tone: 'off', text: 'CLI Manager closed' })
        expect(words({ hostIds: [] }).chip.text).toBe('Not registered here')
        expect(words({ notTold: ['C'] }).warnings).toEqual(['It has not been told about C yet.'])
        expect(words({ otherGroup: ['X'] }).warnings).toEqual(['It is in a group with X. Take it out there first.'])
    })
})
