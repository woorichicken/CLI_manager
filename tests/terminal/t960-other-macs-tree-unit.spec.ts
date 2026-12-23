import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import {
    hostListRows,
    readHostCatalogRows,
    refusalLabel,
    whyNotOpened,
    type HostCatalogRow,
    type HostReachView
} from '../../src/shared/hostCatalog'
import { CatalogStore, readCatalogMac } from '../../src/main/hostCatalogStore'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { SessionFolders } from '../../src/main/SessionFolders'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { SessionRelations } from '../../src/main/SessionRelations'
import { phoneAddressOf, phoneOtherMacs } from '../../src/main/phone/phoneOtherMacs'
import { hostRefusalOf, remoteDaemonRefusalLine } from '../../src/main/ptyDaemon/remoteTransport'
import { parseRemoteHostCheck } from '../../src/main/RemoteHostCheck'
import { mergedForest, openableRows, withoutRowsUnder, type MergedRow } from '../../src/renderer/src/utils/otherMacs'
import { foldTreeLines, listLines, macPart, ownTree, searchLines, treeLines, type ListLine } from '../../src/renderer/src/phone/sessionListLines'
import type { PhoneSessionsResponse } from '../../src/shared/phone'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T960 — the person (2026-12-23): «on another Mac every session under the lead is missing — show them dark rather than
 * not at all». Another Mac's list rows carry the session they sit under and are drawn there, dimmed, on the Mac and on
 * the phone, with why they do not open. No Electron. Fails on the code before: the copy carried the opener only while
 * the app that opened the session kept running, and the rows were a flat list.
 */

const row = (id: string, under: string | null = null, extra: Partial<HostCatalogRow> = {}): HostCatalogRow => ({
    id, name: `session ${id}`, workspaceName: 'proj', sessionFolder: null, role: null, tags: [], openedBy: under, from: null,
    state: 'idle', awaitingInput: false, lastLine: '', lastOutputAt: 0, bot: null, ...extra
})
const mac = (name: string, rows: HostCatalogRow[], extra: Partial<HostReachView> = {}): HostReachView => ({
    hostId: `h-${name}`, target: name, name, unreachable: false, asOf: null, rows, sessionIds: [], refusal: null, placed: [], ...extra
})
const here = (id: string, extra: object = {}): { session: { id: string } } => ({ session: { id, ...extra } })
const pair = (from: string, to: string, extra: Partial<SessionRelation> = {}): SessionRelation => ({ from, to, kind: 'opened', at: 1, ...extra })
const drawn = (rows: MergedRow<{ session: { id: string } }>[]): string[] => rows.map((r) => `${'-'.repeat(r.depth)}${r.id}${r.other ? '*' : ''}`)

test.describe('T960 what a Mac says of its own sessions', () => {
    function service(sessions: object[], relations: SessionRelation[]) {
        const data: Record<string, unknown> = {
            workspaces: [{ id: 'w', name: 'proj', path: '/tmp/proj', createdAt: 1, sessions: sessions.map((s) => ({ name: 'n', cwd: '/tmp', type: 'regular', ...s })) }],
            sessionRelations: relations
        }
        const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } }
        const terminals = { events: new EventEmitter(), hasTerminal: () => true, getSize: () => ({ cols: 100, rows: 24 }), writeInput: () => true, killTerminal() {} }
        const deps = {
            store,
            relations: new SessionRelations(store),
            sessionFolders: new SessionFolders(store as never),
            terminals,
            mirror: new TerminalMirror(terminals as never),
            hookStatus: () => null
        } as unknown as ControlApiDeps
        return new ControlApiService(deps).listCatalog()
    }

    test('each session with the one it sits under in the stored relations; pairs taken apart and threads left out', () => {
        const rows = service(
            [{ id: 'lead' }, { id: 'worker' }, { id: 'helper' }, { id: 'apart' }, { id: 'thread' }, { id: 'hidden', hidden: true }],
            [
                pair('lead', 'worker', { at: 1 }),
                pair('worker', 'helper', { at: 2, kind: 'manual' }),
                pair('lead', 'apart', { at: 3, dismissed: true }),
                pair('lead', 'thread', { at: 4, anchor: { turnTs: 1 } as never }),
                pair('lead', 'hidden', { at: 5 })
            ]
        )
        expect(Object.fromEntries(rows.map((r) => [r.id, r.openedBy]))).toEqual({ lead: null, worker: 'lead', helper: 'worker', apart: null })
    })

    test('in the order its Tree draws them, so the Mac that gets them draws the same', () => {
        const rows = service([{ id: 'late' }, { id: 'early' }, { id: 'loose' }, { id: 'lead' }], [pair('lead', 'late', { at: 9 }), pair('lead', 'early', { at: 2 })])
        expect(rows.map((r) => r.id)).toEqual(['lead', 'early', 'late', 'loose'])
    })

    test('a session of ours that runs elsewhere holds the place of what hangs under it; one opened from another Mac names its opener', () => {
        const rows = service(
            [{ id: 'lead' }, { id: 'away', remote: { host: 'mini', via: 'daemon' } }, { id: 'under-away' }, { id: 'guest', fromOtherMac: { from: 'MacBook', openedBy: { id: 'book-lead', name: 'x' } } }],
            [pair('lead', 'away'), pair('away', 'under-away')]
        )
        expect(Object.fromEntries(rows.map((r) => [r.id, r.openedBy]))).toEqual({ lead: null, 'under-away': 'away', guest: 'book-lead' })
    })
})

test.describe('T960 where another Mac’s rows go', () => {
    test('two levels under their lead, under that Mac’s name; an older app’s rows without a parent are roots', () => {
        const forest = mergedForest([], [here('mine')], [mac('MacBook', [row('lead'), row('a', 'lead'), row('a1', 'a'), row('b', 'lead'), row('old')])])
        expect(drawn(forest.unlinked)).toEqual(['mine'])
        expect(forest.macs.map((g) => [g.host.name, drawn(g.rows)])).toEqual([['MacBook', ['lead*', '-a*', '--a1*', '-b*', 'old*']]])
    })

    test('a row under a session here sits in this Mac’s tree, after the children here', () => {
        const forest = mergedForest([pair('lead', 'kid', { at: Date.now() })], [here('lead'), here('kid')], [mac('Mini', [row('there', 'lead'), row('deep', 'there')])])
        expect(drawn(forest.rows)).toEqual(['lead', '-kid', '-there*', '--deep*'])
        expect(forest.macs).toEqual([])
    })

    test('a session here under another Mac’s lead goes under it — unless it has a parent here', () => {
        const guest = here('guest', { fromOtherMac: { from: 'MacBook', openedBy: { id: 'lead' } } })
        const book = mac('MacBook', [row('lead'), row('w', 'lead')])
        expect(drawn(mergedForest([], [guest], [book]).macs[0].rows)).toEqual(['lead*', '-w*', '-guest'])
        const moved = mergedForest([pair('mine', 'guest', { kind: 'manual' })], [here('mine'), guest], [book])
        expect(drawn(moved.rows)).toEqual(['mine', '-guest'])
        expect(drawn(moved.macs[0].rows)).toEqual(['lead*', '-w*'])
    })

    test('two sessions here are never related by another Mac’s word: the person may have taken them apart', () => {
        const forest = mergedForest([], [here('a'), here('b', { fromOtherMac: { openedBy: { id: 'a' } } })], [mac('Mini', [], { placed: [{ id: 'b', under: 'a' }] })])
        expect(drawn(forest.unlinked)).toEqual(['a', 'b'])
    })

    test('a tree across three Macs, a ring and one id on two Macs each draw every session once', () => {
        const across = mergedForest([], [], [mac('A', [row('a')]), mac('B', [row('b', 'a')]), mac('C', [row('c', 'b')])])
        expect(across.macs.map((g) => drawn(g.rows))).toEqual([['a*', '-b*', '--c*']])
        const ring = mergedForest([], [], [mac('A', [row('x', 'y'), row('y', 'x')]), mac('B', [row('x')])])
        expect(ring.macs.flatMap((g) => g.rows.map((r) => r.id)).sort()).toEqual(['x', 'y'])
    })

    test('the Map: a session hidden there takes the rows under it along', () => {
        const hosts = withoutRowsUnder([mac('Mini', [row('b', 'a'), row('a', 'mine'), row('free')])], new Set(['mine']))
        expect(hosts[0].rows.map((r) => r.id)).toEqual(['free'])
    })

    test('a Mac that does not answer keeps its heading with no rows; folded, the sessions here stay', () => {
        expect(mergedForest([], [], [mac('Off', [], { unreachable: true }), mac('On', [])]).macs.map((g) => g.host.name)).toEqual(['Off'])
        const guest = here('guest', { fromOtherMac: { openedBy: { id: 'w' } } })
        const group = mergedForest([], [guest], [mac('MacBook', [row('lead'), row('w', 'lead')])]).macs[0]
        expect(drawn(group.rows)).toEqual(['lead*', '-w*', '--guest'])
        expect(drawn(openableRows(group.rows))).toEqual(['guest'])
    })
})

test.describe('T960 a host’s list rows', () => {
    test('what hung under a session closed here moves up; a bot keeps its row only while something hangs under it', () => {
        const sessions = [row('lead'), row('closed', 'lead'), row('w', 'closed'), row('event', 'lead', { bot: 'event' }), row('job', 'event'), row('idle-bot', null, { bot: 'idle' })]
        const { rows, placed } = hostListRows(sessions, new Set(['lead']), ['closed'])
        expect(rows.map((r) => [r.id, r.openedBy])).toEqual([['w', 'lead'], ['event', 'lead'], ['job', 'event']])
        expect(placed).toEqual([])
        expect(hostListRows(sessions, new Set(['job'])).placed).toEqual([{ id: 'job', under: 'event' }])
    })

    test('a ring ends; a parent on yet another Mac is kept as it is', () => {
        expect(hostListRows([row('x', 'gone'), row('gone', 'x')], new Set(), ['gone']).rows.map((r) => r.openedBy)).toEqual([null])
        expect(hostListRows([row('x', 'elsewhere')], new Set()).rows[0].openedBy).toBe('elsewhere')
    })

    test('rows an older app sent still read', () => {
        const rows = readHostCatalogRows([{ id: 'aa', name: 'old', workspaceName: 'w', state: 'busy' }])
        expect(rows).toHaveLength(1)
        expect(rows[0].openedBy).toBeNull()
    })
})

test.describe('T960 why it does not open', () => {
    test('the bridge’s refusals: an app newer than the daemon it left running is not «update it»', () => {
        expect(hostRefusalOf('Error: pty daemon refused: daemon-too-old')).toBe('daemon-too-old')
        expect(hostRefusalOf('pty daemon refused: protocol')).toBe('daemon-too-old')
        expect(hostRefusalOf('pty daemon refused: no-daemon')).toBe('no-daemon')
        expect(hostRefusalOf('pty daemon refused: token')).toBe('refused')
        expect(hostRefusalOf('ssh: Operation timed out')).toBeNull()
        const said = whyNotOpened(null, mac('MacBook', [], { refusal: 'daemon-too-old' }))
        expect(said.why).toContain('CLI Manager on MacBook was updated')
        expect(said.why).toContain('older version')
        expect(said.fix).toContain('When its sessions can end')
        const line = remoteDaemonRefusalLine(new Error('pty daemon refused: daemon-too-old'), 'macbook')
        expect(line).toContain('was updated')
        expect(line).not.toContain('update it there')
    })

    test('the Check reads a protocol refusal as the same thing', () => {
        const answer = (word: string) => parseRemoteHostCheck(`__CLIM_HOST_CHECK__\ncliManager=1.60.0\ncliManagerSessions=${word}\n`)
        expect(answer('protocol')?.cliManagerSessions).toBe('daemon-too-old')
        expect(answer('daemon-too-old')?.cliManagerSessions).toBe('daemon-too-old')
        expect(answer('')?.cliManagerSessions).toBe('unknown')
    })

    test('one reason at a time, the one that stands in the way first', () => {
        const at = new Date(2026, 11, 23, 18, 0).getTime()
        expect(whyNotOpened(null, mac('M', [], { unreachable: true, asOf: at, refusal: 'daemon-too-old' }), at).why).toContain("Can't reach M")
        expect(whyNotOpened(null, mac('M', [], { passedOn: true })).fix).toContain('Remote hosts')
        expect(whyNotOpened(row('x', null, { from: 'Studio' }), mac('M', [])).why).toContain('Studio opened this one on M')
        expect(refusalLabel(mac('M', []))).toBeNull()
        expect(refusalLabel(mac('M', [], { unreachable: true, refusal: 'no-daemon' }))).toBeNull()
    })
})

test.describe('T960 the phone', () => {
    const URL = 'https://macbook.tail.ts.net/'
    const order = [{ url: URL, name: 'MacBook', enabled: true, self: false, fromTailscale: true }]

    test('a tap goes only to an address the Mac order has switched on; otherwise it says what to do', () => {
        expect(phoneAddressOf({ name: 'MacBook', phoneUrl: URL }, order)).toEqual({ url: URL })
        expect(phoneAddressOf({ name: 'MacBook', phoneUrl: URL }, [{ ...order[0], enabled: false }])).toMatchObject({ url: null, why: expect.stringContaining('Mac order') })
        expect(phoneAddressOf({ name: 'MacBook', phoneUrl: 'https://evil.example/' }, order).url).toBeNull()
        expect(phoneAddressOf({ name: 'MacBook', phoneUrl: '' }, order)).toMatchObject({ why: expect.stringContaining('Turn on Phone') })
        expect(phoneAddressOf({ name: 'MacBook' }, order)).toMatchObject({ why: expect.stringContaining('Update CLI Manager') })
    })

    test('a Mac tells the others its phone address; one that does not read is none, one passed on by an older app is kept', () => {
        const entry = { id: 'book', name: 'MacBook', pulse: 5, answeredAt: 1000, purgedUpTo: 0 }
        expect(readCatalogMac({ ...entry, phoneUrl: URL })?.phoneUrl).toBe(URL)
        expect(readCatalogMac({ ...entry, phoneUrl: 'javascript:alert(1)' })?.phoneUrl).toBe('')
        expect(readCatalogMac(entry)?.phoneUrl).toBeUndefined()
        const store = new CatalogStore({ me: { id: 'june', name: 'June' }, seq: 0, macs: [], rows: [] })
        store.merge({ macs: [{ ...entry, phoneUrl: URL }], rows: [], whole: ['book'] }, 'book', 2000)
        store.merge({ macs: [{ ...entry, pulse: 6 }], rows: [], whole: ['book'] }, 'old', 2000)
        expect(store.mac('book')?.phoneUrl).toBe(URL)
        store.merge({ macs: [{ ...entry, pulse: 7, phoneUrl: '' }], rows: [], whole: ['book'] }, 'book', 2000)
        expect(store.mac('book')?.phoneUrl).toBe('')
        const before = store.ownMac.pulse
        expect(store.setPhoneUrl(URL, 3000)).toBe(true)
        expect(store.setPhoneUrl(URL, 3000)).toBe(false)
        expect(store.delta(before, null).macs.find((m) => m.id === 'june')?.phoneUrl).toBe(URL)
    })

    const response = (): PhoneSessionsResponse => {
        const hosts = [mac('MacBook', [row('lead', null, { role: 'lead' }), row('w', 'lead', { awaitingInput: true, lastLine: 'KEY' })], { phoneUrl: URL, refusal: 'daemon-too-old' }), mac('Mini', [row('there', 'mine')])]
        const guest = here('guest', { fromOtherMac: { openedBy: { id: 'w' } } })
        const forest = mergedForest([], [here('mine'), guest], hosts)
        const own = (id: string) => ({ id, name: `own ${id}`, workspaceId: 'w', workspaceName: 'proj', agent: null, state: 'idle' as const })
        return {
            sessions: [own('mine'), own('guest')],
            sessionFolders: [],
            tree: { rows: forest.rows.map(({ id, depth }) => ({ id, depth })), unlinked: forest.unlinked.map(({ id }) => id) },
            otherMacs: phoneOtherMacs({ hosts, forest, macs: order, maskLine: (line) => line.replace('KEY', '[masked]') })
        }
    }
    const said = (lines: ListLine[]): string[] => lines.map((l) => l.kind === 'mac' ? `[${l.mac.name}]` : l.kind === 'row' ? `${'-'.repeat(l.depth ?? 0)}${l.session.id}` : l.kind === 'other' ? `${'-'.repeat(l.depth)}${l.session.id}*` : l.kind)

    test('Tree is the Mac’s: rows in their places, the other Mac’s own trees under its name', () => {
        const data = response()
        expect(said(treeLines(data)!)).toEqual(['mine', '-there*', '[MacBook]', 'lead*', '-w*', '--guest'])
        expect(data.otherMacs![0]).toMatchObject({ url: URL, note: 'A tap opens it on MacBook.' })
        expect(data.otherMacs![1]).toMatchObject({ url: null, note: expect.stringContaining('Update CLI Manager on Mini') })
        expect(data.otherMacs![0].sessions[1]).toMatchObject({ state: 'waiting', line: '[masked]' })
        expect(said(foldTreeLines(treeLines(data)!, new Set(['lead'])))).toEqual(['mine', '-there*', '[MacBook]', 'lead*'])
        expect(said(treeLines(data, null, new Set([macPart('h-MacBook')]))!)).toEqual(['mine', '-there*', '[MacBook]', 'guest'])
        expect(said(treeLines(data, 'waiting')!)).toEqual([])
        const asks = { ...data, sessions: data.sessions.map((session) => (session.id === 'guest' ? { ...session, state: 'waiting' as const } : session)) }
        expect(said(treeLines(asks, 'waiting')!), 'this Mac’s session under another Mac’s row').toEqual(['guest'])
    })

    test('List has them after this Mac’s sessions, search finds them, and the phone’s map loses none of this Mac’s', () => {
        const data = response()
        expect(said(listLines(data))).toEqual(['mine', 'guest', '[MacBook]', 'lead*', '-w*', '[Mini]', 'there*'])
        expect(said(searchLines(data, 'macbook')!)).toEqual(['lead*', 'w*'])
        expect(ownTree(data)).toEqual({ rows: [{ id: 'mine', depth: 0 }, { id: 'guest', depth: 0 }], unlinked: [] })
    })
})
