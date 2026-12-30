import type { SessionRelation, TerminalSession } from '../../../shared/types'
import type { HostCatalogRow, HostReachView } from '../../../shared/hostCatalog'
import { sessionForestFor, splitTreeRelations, type ForestEntry } from './relatedSessions'

/** A session of another Mac this Mac cannot open: a list row, read only (decision 0030). */
export interface OtherMacSession {
    row: HostCatalogRow
    host: HostReachView
}

/** One row of the merged tree: a session here (`own`) or another Mac's list row (`other`). */
export interface MergedRow<E extends ForestEntry> {
    id: string
    depth: number
    own?: E
    other?: OtherMacSession
}

export interface OtherMacGroup<E extends ForestEntry> {
    host: HostReachView
    /** Its trees, then its sessions in no tree. A session here that hangs under one of its rows is among them. */
    rows: MergedRow<E>[]
}

export interface MergedForest<E extends ForestEntry> {
    /** The trees that start at a session here, another Mac's rows in their places. */
    rows: MergedRow<E>[]
    unlinked: MergedRow<E>[]
    /** One per other Mac that has a tree or row of its own, or does not answer. */
    macs: OtherMacGroup<E>[]
}

type Leaf<E> = ForestEntry & { own?: E; other?: OtherMacSession }

type TreeSession = Pick<TerminalSession, 'id' | 'remote' | 'fromOtherMac'>

export function withHostParents(
    relations: SessionRelation[],
    entries: readonly { session: TreeSession }[],
    hosts: readonly HostReachView[],
    scope: 'around' | 'all' = 'around'
): SessionRelation[] {
    if (!hosts.length) return relations
    const own = new Map(entries.map(({ session }) => [session.id, session]))
    const present = new Set(own.keys())
    const wanted = new Map<string, string>()
    const placedByOwner = new Set<string>()
    for (const host of hosts) {
        for (const row of host.rows) {
            if (own.has(row.id)) continue
            if (scope === 'all') present.add(row.id)
            if (row.openedBy && !wanted.has(row.id)) wanted.set(row.id, row.openedBy)
        }
    }
    for (const host of hosts) {
        const runsOnHost = new Set(host.sessionIds)
        for (const { id, under } of host.placed) {
            const remote = own.get(id)?.remote
            const owner = remote ? remote.host === host.target : runsOnHost.has(id)
            if (!owner) continue
            wanted.set(id, under)
            placedByOwner.add(id)
        }
    }
    for (const { session } of entries) {
        const opener = session.fromOtherMac?.openedBy?.id
        if (opener && !own.has(opener) && !wanted.has(session.id)) wanted.set(session.id, opener)
    }
    if (!wanted.size) return relations
    const parents = new Map<string, SessionRelation[]>()
    for (const pair of splitTreeRelations(relations, id => present.has(id)).tree) {
        parents.set(pair.to, [...(parents.get(pair.to) ?? []), pair])
    }
    const dismissed = new Set<string>()
    for (const { from, to, dismissed: removed } of relations) {
        if (!removed) continue
        dismissed.add(from + '>' + to)
        dismissed.add(to + '>' + from)
        if (wanted.get(to) === from) wanted.delete(to)
        if (wanted.get(from) === to) wanted.delete(from)
    }
    const pending = new Set<SessionRelation>()
    for (const [to, parent] of wanted) {
        if (!present.has(to)) continue
        const current = parents.get(to) ?? []
        if (current.length && (!placedByOwner.has(to) || current.some(pair => pair.source !== 'other-mac'))) continue
        let from: string | undefined = parent
        const seen = new Set<string>()
        while (from && !present.has(from) && !seen.has(from)) {
            seen.add(from)
            from = wanted.get(from)
        }
        if (!from || !present.has(from) || dismissed.has(from + '>' + to)) continue
        if (current.length === 1 && current[0].from === from) continue
        pending.add({ from, to, kind: 'opened', at: Number.MAX_SAFE_INTEGER - wanted.size + pending.size, source: 'other-mac' })
    }
    const links: SessionRelation[] = []
    const replaced = new Set<SessionRelation>()
    for (let before = -1; pending.size > 0 && pending.size !== before; ) {
        before = pending.size
        for (const link of pending) {
            const above = new Set([link.from])
            for (const id of above) {
                if (id === link.to) break
                for (const ancestor of parents.get(id) ?? []) above.add(ancestor.from)
            }
            if (above.has(link.to)) continue
            for (const pair of parents.get(link.to) ?? []) replaced.add(pair)
            parents.set(link.to, [link])
            links.push(link)
            pending.delete(link)
        }
    }
    return links.length ? [...relations.filter(pair => !replaced.has(pair)), ...links] : relations
}

export function mergedForest<E extends ForestEntry>(relations: SessionRelation[], entries: E[], hosts: readonly HostReachView[]): MergedForest<E> {
    return groupForestByMac(withHostParents(relations, entries, hosts, 'all'), entries, hosts)
}

export function groupForestByMac<E extends ForestEntry>(relations: SessionRelation[], entries: E[], hosts: readonly HostReachView[]): MergedForest<E> {
    const own = new Set(entries.map(entry => entry.session.id))
    const others = new Map<string, OtherMacSession>()
    for (const host of hosts) for (const row of host.rows) if (!own.has(row.id) && !others.has(row.id)) others.set(row.id, { row, host })

    const leaves: Leaf<E>[] = [
        ...entries.map((entry): Leaf<E> => ({ session: { id: entry.session.id }, own: entry })),
        ...[...others].map(([id, other]): Leaf<E> => ({ session: { id }, other }))
    ]
    const forest = sessionForestFor(relations, leaves)
    const merged = ({ session, own: entry, other }: Leaf<E>, depth: number): MergedRow<E> => ({ id: session.id, depth, ...(entry ? { own: entry } : {}), ...(other ? { other } : {}) })

    const result: MergedForest<E> = { rows: [], unlinked: [], macs: hosts.map((host) => ({ host, rows: [] })) }
    const groupOf = new Map(result.macs.map((group) => [group.host.hostId, group]))
    let target = result.rows
    for (const row of forest.rows) {
        if (row.depth === 0) target = row.other ? groupOf.get(row.other.host.hostId)!.rows : result.rows
        target.push(merged(row, row.depth))
    }
    for (const leaf of forest.unlinked) (leaf.other ? groupOf.get(leaf.other.host.hostId)!.rows : result.unlinked).push(merged(leaf, 0))
    result.macs = result.macs.filter((group) => group.rows.length > 0 || group.host.unreachable)
    return result
}

/** The rows a folded Mac keeps on screen: the sessions here among them, which this Mac can open. */
export function openableRows<E extends ForestEntry>(rows: readonly MergedRow<E>[]): MergedRow<E>[] {
    const open: Array<{ depth: number; kept: boolean }> = []
    return rows.flatMap((row) => {
        while (open.length > 0 && open[open.length - 1].depth >= row.depth) open.pop()
        const depth = open.filter((level) => level.kept).length
        open.push({ depth: row.depth, kept: !!row.own })
        return row.own ? [{ ...row, depth }] : []
    })
}

/** The hosts without the list rows that hang, at any depth, under one of `ids` (sessions hidden from the Map). */
export function withoutRowsUnder(hosts: readonly HostReachView[], ids: ReadonlySet<string>): readonly HostReachView[] {
    if (ids.size === 0) return hosts
    const gone = new Set(ids)
    const rows = hosts.flatMap((host) => host.rows)
    for (let before = -1; before !== gone.size; ) {
        before = gone.size
        for (const row of rows) if (row.openedBy && gone.has(row.openedBy)) gone.add(row.id)
    }
    return hosts.map((host) => ({ ...host, rows: host.rows.filter((row) => !gone.has(row.id)) }))
}
