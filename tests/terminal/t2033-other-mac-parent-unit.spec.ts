import { expect, test } from '@playwright/test'
import type { HostReachView } from '../../src/shared/hostCatalog'
import { hostListRows, readHostCatalogRows } from '../../src/shared/hostCatalog'
import { ownTree } from '../../src/renderer/src/phone/sessionListLines'
import type { PhoneSessionsResponse } from '../../src/shared/phone'
import type { SessionRelation } from '../../src/shared/types'
import { mergedForest, withHostParents } from '../../src/renderer/src/utils/otherMacs'
import { withoutParentsOf } from '../../src/renderer/src/utils/sessionMap'
import { bridgedRelations } from '../../src/renderer/src/components/Map/mapHidden'

const entry = (id: string, host?: string) => ({ session: { id, remote: host ? { host, via: 'daemon' as const, hostOwned: true as const } : undefined } })
const pair = (from: string, to: string): SessionRelation => ({ from, to, kind: 'manual', at: 1 })
const host = (target: string, parents: Record<string, string>): HostReachView => ({
    name: target, target, hostId: target, unreachable: false, asOf: null, refusal: null, rows: [],
    sessionIds: Object.keys(parents), placed: Object.entries(parents).map(([id, under]) => ({ id, under }))
})
const entries = [entry('a'), entry('b', 'owner'), entry('c')]
const owner = host('owner', { b: 'a' })
const tree = (relations: SessionRelation[], hosts = [owner]) =>
    mergedForest(relations, entries, hosts).rows.map(row => [row.id, row.depth])

test('T2033 a missing parent is drawn from the owner, even from its last copy, without saving', () => {
    const stored: SessionRelation[] = []
    expect(tree(stored, [{ ...owner, unreachable: true, asOf: 1 }])).toEqual([['a', 0], ['b', 1]])
    expect(stored).toEqual([])
})

test('T2033 a local parent or a pair taken apart here wins in either direction', () => {
    expect(tree([pair('c', 'b')])).toEqual([['c', 0], ['b', 1]])
    for (const relation of [pair('a', 'b'), pair('b', 'a')]) {
        expect(tree([{ ...relation, dismissed: true }])).toEqual([])
    }
})

test('T2033 only the owner places a session, in either catalog order', () => {
    const stale = host('stale', { b: 'c' })
    for (const hosts of [[stale, owner], [owner, stale]]) {
        expect(tree([], hosts)).toEqual([['a', 0], ['b', 1]])
    }
    expect(tree([], [stale])).toEqual([])
})

test('T2033 two and three Macs cannot close a loop, including through a local pair', () => {
    const all = [entry('a', 'one'), entry('b', 'two'), entry('c', 'three')]
    const one = host('one', { a: 'b' })
    const two = host('two', { b: 'a' })
    const three = host('three', { c: 'b' })
    const ring = [two, three, host('one', { a: 'c' })]
    expect(withHostParents([], all, [one, two])).toHaveLength(1)
    expect(withHostParents([], all, ring)).toHaveLength(2)
    expect(withHostParents([pair('c', 'a')], all, [two, three])).toHaveLength(2)
})

test('T2033 a closed middle session is skipped and an older catalog supplies no parent', () => {
    const rows = readHostCatalogRows(['middle', 'b', 'old'].map((id, i) => ({
        id, name: id, workspaceName: 'Project', state: 'idle', openedBy: ['a', 'middle'][i]
    })))
    const here = new Set(['a', 'b', 'old'])
    const catalog = { ...owner, ...hostListRows(rows, here, ['middle']), sessionIds: ['b', 'old'] }
    const forest = mergedForest([], [...entries, entry('old', 'owner')], [catalog])
    expect(forest.rows.map(r => r.id)).toEqual(['a', 'b'])
    expect(forest.unlinked.map(r => r.id)).toContain('old')
})

test('T2033 Mac Map All separates bots and bridges hidden sessions, Around keeps the reply under its parent', () => {
    const thread: SessionRelation = { ...pair('b', 'c'), kind: 'opened', anchor: { turnTs: '1' } }
    const links = withHostParents([thread], entries, [owner])
    expect(links).toContainEqual(thread)
    expect(links).toHaveLength(2)
    expect(withoutParentsOf(links, new Set(['b']))).toEqual([thread])
    expect(bridgedRelations(links, new Set(['b']), new Set(['a', 'b', 'c']))).toEqual([{ ...thread, from: 'a' }])
    expect(mergedForest([thread], entries.slice(0, 2), [owner]).rows.map(r => r.id)).toEqual(['a', 'b'])
})

test('T2033 Around goes above a read-only parent while Tree keeps its row', () => {
    const rows = readHostCatalogRows([{ id: 'middle', name: 'Other', state: 'idle', workspaceName: 'Project', openedBy: 'a' }])
    const hosts = [{ ...host('owner', { b: 'middle' }), rows }]
    expect(tree([], hosts)).toEqual([['a', 0], ['middle', 1], ['b', 2]])
    expect(withHostParents([], entries, hosts)).toMatchObject([{ from: 'a', to: 'b' }])
    expect(withHostParents([{ ...pair('a', 'b'), dismissed: true }], entries, hosts)).toHaveLength(1)
})

test('T2033 phone Map All keeps a bot under its parent', () => {
    const data: PhoneSessionsResponse = {
        sessions: ['lead', 'bot'].map(id => ({
            id, name: id, workspaceId: 'w', workspaceName: 'Project', agent: null, state: 'idle',
            ...(id === 'bot' ? { bot: { name: 'bot' } } : {})
        })),
        sessionFolders: [],
        tree: { rows: [{ id: 'lead', depth: 0 }, { id: 'bot', depth: 1 }], unlinked: [] }
    }
    expect(ownTree(data)?.rows).toEqual([{ id: 'lead', depth: 0 }, { id: 'bot', depth: 1 }])
})

test('T2033 measure 300 sessions with one owner', () => {
    const children = Array.from({ length: 299 }, (_, i) => 'worker-' + i)
    const items = [entry('root'), ...children.map(id => entry(id, 'owner'))]
    const hosts = [host('owner', Object.fromEntries(children.map(id => [id, 'root'])))]
    const run = () => mergedForest([], items, hosts)
    for (let i = 0; i < 20; i++) run()
    const samples = Array.from({ length: 101 }, () => {
        const start = performance.now()
        run()
        return performance.now() - start
    }).sort((a, b) => a - b)
    console.log('mergedForest 300 sessions, median ms', samples[50].toFixed(3), 'p95', samples[95].toFixed(3))
    expect(run().rows).toHaveLength(items.length)
})
