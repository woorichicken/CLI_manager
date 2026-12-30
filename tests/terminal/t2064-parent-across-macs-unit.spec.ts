import { expect, test } from '@playwright/test'
import { SessionRelations } from '../../src/main/SessionRelations'
import { hostListRows, readHostCatalogRows, type HostReachView } from '../../src/shared/hostCatalog'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'
import { mergedForest, withHostParents } from '../../src/renderer/src/utils/otherMacs'

const entries = ['opener', 'lead', 'next', 'child'].map(id => {
    const session: TerminalSession = { id, name: id, cwd: '/', type: 'regular' }
    if (id === 'child') session.remote = { host: 'owner', via: 'daemon', hostOwned: true }
    return { session }
})
const here = new Set(entries.map(entry => entry.session.id))
const opener: SessionRelation = { from: 'opener', to: 'child', kind: 'opened', at: 1, source: 'other-mac' }

function catalog(under?: string | null, middle?: string): HostReachView {
    const rows = readHostCatalogRows(['child', ...(middle ? [middle] : [])].map(id => ({
        id, name: id, state: 'idle', workspaceName: 'Project',
        ...(under === undefined ? {} : { openedBy: id === middle ? under : middle ?? under })
    })))
    return {
        hostId: 'owner', name: 'Owner', target: 'owner', unreachable: false, asOf: null, refusal: null,
        sessionIds: rows.map(r => r.id), ...hostListRows(rows, here)
    }
}

function recorded() {
    const data = new Map<string, unknown>()
    const pairs = new SessionRelations(data)
    const workspaces: Workspace[] = [{ id: 'w', name: 'Project', path: '/', createdAt: 1, sessions: entries.map(e => e.session) }]
    expect(pairs.recordOpenedElsewhere('opener', 'child', workspaces, 1)).toBe('added')
    expect(pairs.all()).toEqual([opener])
    return pairs
}

test('T2064 the owner can move a child twice while its recorded opener stays visible', () => {
    const pairs = recorded()
    for (const from of ['lead', 'next']) {
        const hosts = [catalog(from)]
        expect(hosts[0].placed).toEqual([{ id: 'child', under: from }])
        expect(mergedForest(pairs.all(), entries, hosts).rows.map(row => row.id)).toEqual([from, 'child'])
        expect(withHostParents(pairs.all(), entries, hosts)).toMatchObject([{ from, to: 'child' }])
        expect(pairs.all()).toEqual([opener])
    }
})

test('T2064 removing the drawn parent here leaves the opener and blocks only that pair', () => {
    const pairs = recorded()
    const drawn = (stored: SessionRelation[]) => withHostParents(stored, entries, [catalog('lead')])
    expect(pairs.remove('child', 'lead', drawn)).toBe(true)
    expect(pairs.all()).toMatchObject([opener, { from: 'lead', to: 'child', dismissed: true }])
    expect(drawn(pairs.all()).filter(r => !r.dismissed)).toEqual([opener])
    expect(withHostParents(pairs.all(), entries, [catalog('next')]).filter(r => !r.dismissed))
        .toMatchObject([{ from: 'next', to: 'child' }])
})

test('T2064 only an owner placement can override the opener, including the last known placement', () => {
    const host = catalog('lead')
    expect(catalog(null).placed).toEqual([])
    expect(catalog().placed).toEqual([])
    for (const hosts of [[], [catalog()], [catalog(null)], [catalog('missing')], [{ ...host, target: 'other' }]]) {
        expect(withHostParents([opener], entries, hosts)).toEqual([opener])
    }
    expect(withHostParents([opener], entries, [{ ...host, unreachable: true, asOf: 1 }]))
        .toMatchObject([{ from: 'lead', to: 'child' }])
    const guest = { id: 'child', fromOtherMac: { from: 'Other', openedBy: { id: 'outside', name: 'Other' } } }
    const local = [...entries.slice(0, -1), { session: guest }]
    const fallback = { ...catalog('lead', 'outside'), placed: [] }
    expect(withHostParents([opener], local, [fallback])).toEqual([opener])
})

test('T2064 a local parent, a removed pair or a loop prevents replacement', () => {
    const local: SessionRelation = { from: 'next', to: 'child', kind: 'manual', at: 2 }
    for (const pair of [
        local, { ...local, source: 'api' as const }, { ...local, kind: 'opened' as const },
        { ...local, standIn: true as const }, { ...local, from: 'lead', dismissed: true },
        { ...local, from: 'child', to: 'lead', dismissed: true }, { ...local, from: 'child', to: 'lead' }
    ]) {
        expect(withHostParents([opener, pair], entries, [catalog('lead')])).toEqual([opener, pair])
    }
})

test('T2064 All shows the catalog row and Around follows it to the nearest visible parent', () => {
    const hosts = [catalog('lead', 'middle')]
    expect(mergedForest([opener], entries, hosts).rows.map(r => r.id)).toEqual(['lead', 'middle', 'child'])
    expect(withHostParents([opener], entries, hosts)).toMatchObject([{ from: 'lead', to: 'child' }])
    const removed = { ...opener, from: 'lead', dismissed: true }
    expect(withHostParents([opener, removed], entries, hosts)).toEqual([opener, removed])
})

test('T2064 a bot handover keeps the local parent and an imported stand-in survives a temporary override', () => {
    const pairs = recorded()
    pairs.noteBotSession('lead', 'bot:helper', here)
    pairs.add('lead', 'child')
    pairs.forget('lead', { present: here })
    const remaining = entries.filter(e => e.session.id !== 'lead')
    pairs.noteBotSession('next', 'bot:helper', new Set(remaining.map(e => e.session.id)))
    expect(withHostParents(pairs.all(), remaining, [catalog('opener')])).toContainEqual(
        expect.objectContaining({ from: 'next', to: 'child', kind: 'manual' })
    )
    const standIn = { ...opener, standIn: true as const }
    expect(withHostParents([standIn], entries, [catalog('next')])).toMatchObject([{ from: 'next', to: 'child' }])
    expect(withHostParents([standIn], entries, [catalog()])).toEqual([standIn])
})

test('T2064 reversing an imported opener chain keeps every child in every catalog order', () => {
    const remote = { host: 'owner', via: 'daemon' as const, hostOwned: true as const }
    const sessions = ['lead', 'old', 'worker', 'last'].map(id => ({ session: { id, remote } }))
    const first = { ...opener, from: 'old', to: 'worker' }
    const second = { ...opener, from: 'worker', to: 'last' }
    const check = (stored: SessionRelation[], under: Record<string, string>, order: string[]) => {
        const placed = order.map(id => ({ id, under: under[id] }))
        const host = { ...catalog(), sessionIds: order, placed }
        const pairs = withHostParents(stored, sessions, [host]).map(r => r.from + '>' + r.to).sort()
        expect.soft(pairs, order.join(',')).toEqual(placed.map(p => p.under + '>' + p.id).sort())
    }
    for (const [a, b] of [['old', 'worker'], ['worker', 'old']]) {
        check([first], { worker: 'lead', old: 'worker' }, [a, b])
        for (const order of [['last', a, b], [a, 'last', b], [a, b, 'last']]) {
            check([first, second], { last: 'lead', worker: 'last', old: 'worker' }, order)
        }
    }
})
