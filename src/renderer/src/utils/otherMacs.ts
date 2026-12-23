import type { SessionRelation } from '../../../shared/types'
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

/**
 * This Mac's sessions and the other Macs' list rows as one set of trees, by the sidebar Tree's own rules
 * (`sessionForestFor`): a list row sits under the session above it, whichever Mac runs that one. A session here keeps
 * the parent it has here; it goes under another Mac's row only when it has none.
 */
export function mergedForest<E extends ForestEntry>(relations: SessionRelation[], entries: E[], hosts: readonly HostReachView[]): MergedForest<E> {
    const own = new Map(entries.map((entry) => [entry.session.id, entry]))
    const others = new Map<string, OtherMacSession>()
    for (const host of hosts) for (const row of host.rows) if (!own.has(row.id) && !others.has(row.id)) others.set(row.id, { row, host })

    const hasParent = new Set(splitTreeRelations(relations, (id) => own.has(id)).tree.map((relation) => relation.to))
    const wanted: Array<{ from: string; to: string }> = []
    for (const { row } of others.values()) if (row.openedBy) wanted.push({ from: row.openedBy, to: row.id })
    for (const host of hosts) for (const { id, under } of host.placed) wanted.push({ from: under, to: id })
    for (const entry of entries) {
        const opener = (entry.session as { fromOtherMac?: { openedBy?: { id: string } } }).fromOtherMac?.openedBy?.id
        if (opener) wanted.push({ from: opener, to: entry.session.id })
    }
    const present = (id: string): boolean => own.has(id) || others.has(id)
    const linked = new Set<string>()
    const links: SessionRelation[] = []
    for (const { from, to } of wanted) {
        // two sessions here are related (or taken apart) by this Mac's own relations
        if (!present(from) || !present(to) || (own.has(from) && own.has(to)) || hasParent.has(to) || linked.has(to)) continue
        linked.add(to)
        // after this Mac's own children, in the order that Mac listed them
        links.push({ from, to, kind: 'opened', at: Number.MAX_SAFE_INTEGER - wanted.length + links.length, source: 'other-mac' })
    }

    const leaves: Leaf<E>[] = [
        ...entries.map((entry): Leaf<E> => ({ session: { id: entry.session.id }, own: entry })),
        ...[...others].map(([id, other]): Leaf<E> => ({ session: { id }, other }))
    ]
    const forest = sessionForestFor([...relations, ...links], leaves)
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
