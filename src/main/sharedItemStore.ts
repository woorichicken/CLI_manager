import { HOST_CATALOG_PURGE_EVERY_MS, HOST_CATALOG_TOMBSTONE_MS } from '../shared/hostCatalog'
import { readStoredItem, SHARED_ITEMS_MAX, SHARED_KINDS, type MaskText, type SharedRecord, type StoredItem, type StoredKind } from '../shared/sharedWork'
import { isCount, MAC_ID, MAX_CLAIMED_COUNT, MAX_MACS } from './hostCatalogStore'

const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/
/** An owner drops its oldest «gone» marks early past this many; another Mac sending more is not believed. */
const GONE_MARKS_MAX = 2 * SHARED_ITEMS_MAX
/** What one owner can have here between two pages: all it had before and all it has now, as the marks of the first can come after the second. */
const LIVE_MAX = 2 * SHARED_ITEMS_MAX

/** How far one owner's items are known. */
export interface OwnerMark {
    /** Every change of that owner's items up to this version is held. */
    upTo: number
    /** Its «gone» marks up to this version are dropped: an item not newer than this has ended. */
    floor: number
}

/** Every change of an owner's items after `after`, up to `upTo`. */
export interface OwnerChanges extends OwnerMark {
    after: number
}

export interface SharedBatch {
    owners: Record<string, OwnerChanges>
    items: SharedRecord[]
}

/** Owner → the version its items are held up to. */
export type HeldUpTo = Record<string, number>

export interface SharedItemsData {
    owners: Record<string, OwnerMark>
    items: SharedRecord[]
    kinds: StoredKind[]
    purgedAt: number
}

/** The counter of `CatalogStore`: it never goes back, not even when the items' file is lost. */
export interface VersionCounter {
    readonly me: { id: string }
    readonly seq: number
    bump(): number
}

const keyOf = (record: { owner: string; kind: string; id: string }): string => `${record.owner}\n${record.kind}\n${record.id}`

/** Both sides were made by `readStoredItem`, which writes the fields in one order. */
function sameItem(kept: SharedRecord, item: StoredItem): boolean {
    const { owner: _o, version: _v, ...rest } = kept
    return JSON.stringify(rest) === JSON.stringify(item)
}

/** An item another Mac sent — or its «gone» mark — or null when it does not read. */
export function readSharedRecord(value: unknown, mask?: MaskText, kinds: readonly StoredKind[] = SHARED_KINDS): SharedRecord | null {
    if (!value || typeof value !== 'object') return null
    const raw = value as Record<string, unknown>
    const kind = kinds.find((known) => known === raw.kind)
    if (!kind) return null
    if (typeof raw.owner !== 'string' || !MAC_ID.test(raw.owner) || !isCount(raw.version) || raw.version < 1) return null
    if (raw.deleted === true) {
        if (typeof raw.id !== 'string' || !ITEM_ID.test(raw.id) || !isCount(raw.at)) return null
        return { owner: raw.owner, kind, id: raw.id, version: raw.version, deleted: true, at: raw.at }
    }
    const item = readStoredItem(raw, mask)
    return item ? { ...item, owner: raw.owner, version: raw.version } : null
}

function readPerMac<T>(value: unknown, read: (entry: unknown) => T | null): Record<string, T> {
    if (!value || typeof value !== 'object') return {}
    const entries = Object.entries(value).slice(0, MAX_MACS).flatMap(([id, raw]): Array<[string, T]> => {
        const entry = MAC_ID.test(id) ? read(raw) : null
        return entry === null ? [] : [[id, entry]]
    })
    return Object.fromEntries(entries)
}

const isClaim = (value: unknown): value is number => isCount(value) && value <= MAX_CLAIMED_COUNT

export const readHeldUpTo = (value: unknown): HeldUpTo => readPerMac(value, (raw) => (isClaim(raw) ? raw : null))

export function readSharedBatch(value: unknown, mask?: MaskText, kinds?: readonly StoredKind[]): SharedBatch {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const owners = readPerMac(raw.owners, (entry) => {
        const mark = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
        return isClaim(mark.upTo) && isClaim(mark.floor) && isClaim(mark.after ?? 0) ? { after: (mark.after as number | undefined) ?? 0, upTo: mark.upTo, floor: mark.floor } : null
    })
    const items = Array.isArray(raw.items) ? raw.items.slice(0, MAX_MACS * SHARED_ITEMS_MAX) : []
    return { owners, items: items.map((item) => readSharedRecord(item, mask, kinds)).filter((item): item is SharedRecord => !!item) }
}

/** The items' file, or undefined when it is not one. One written before this app knew a kind does not count as holding it. */
export function readSharedItemsData(value: unknown, mask?: MaskText, kinds: readonly StoredKind[] = SHARED_KINDS): SharedItemsData | undefined {
    if (!value || typeof value !== 'object') return undefined
    const raw = value as Record<string, unknown>
    if (!raw.owners || !Array.isArray(raw.items)) return undefined
    const held = Array.isArray(raw.kinds) ? raw.kinds : []
    return { kinds: kinds.filter((kind) => held.includes(kind)), purgedAt: isCount(raw.purgedAt) ? raw.purgedAt : 0, ...readSharedBatch(raw, mask, kinds) }
}

/**
 * Every Mac's jobs, checklists, loops and inbox requests — or, in one of its own, the deadlines of items — as this Mac knows
 * them (decision 0034), each versioned by its owner. Session rows are passed on by everyone to everyone; ten Macs that all
 * list each other would send these ten times over (measured: 70 MB at the start). So a Mac asks an owner it reaches for
 * that owner's items, and asks the others only for owners it does not reach — in both cases for what is newer than it
 * holds.
 */
export class SharedItemStore {
    private readonly owners = new Map<string, OwnerMark>()
    private readonly items = new Map<string, SharedRecord>()
    private purgedAt: number

    /** `data` undefined: this Mac's own items may have been shared before and are not known any more — none of those lives on. */
    constructor(private readonly counter: VersionCounter, data?: SharedItemsData, private readonly kinds: readonly StoredKind[] = SHARED_KINDS) {
        this.purgedAt = data?.purgedAt ?? 0
        for (const record of data?.items ?? []) this.items.set(keyOf(record), record)
        const everyKind = kinds.every((kind) => data?.kinds.includes(kind))
        for (const [owner, { upTo, floor }] of Object.entries(data?.owners ?? {})) this.owners.set(owner, { upTo: owner === counter.me.id || everyKind ? upTo : 0, floor })
        if (!data && counter.seq > 0) this.owners.set(counter.me.id, { upTo: counter.seq, floor: counter.seq })
    }

    private mark(owner: string): OwnerMark {
        return this.owners.get(owner) ?? { upTo: 0, floor: 0 }
    }

    upTo(owner: string): number {
        return this.mark(owner).upTo
    }

    heldForOwner(owner: string, tags = true, stars = false): number {
        let held = this.upTo(owner)
        for (const row of this.items.values()) {
            if (row.owner !== owner || row.kind !== 'checklist' || 'deleted' in row) continue
            if ((tags && (!row.tags || row.tagsPending)) || (stars && (row.starred === undefined || row.starPending))) {
                held = Math.min(held, row.version - 1)
            }
        }
        return held
    }

    live(owner: string): StoredItem[] {
        const items: StoredItem[] = []
        for (const record of this.items.values()) {
            if (record.owner !== owner || 'deleted' in record) continue
            const { owner: _o, version: _v, ...item } = record
            items.push(item as StoredItem)
        }
        return items
    }

    /** This Mac's own items as they are now: a changed one gets the next version, one that is gone leaves a mark for seven days. */
    setOwn(current: StoredItem[], now: number): boolean {
        const owner = this.counter.me.id
        const seen = new Set<string>()
        let changed = false
        const put = (record: SharedRecord): void => {
            this.items.set(keyOf(record), record)
            this.owners.set(owner, { ...this.mark(owner), upTo: record.version })
            changed = true
        }
        for (const source of current) {
            const item = source.kind === 'checklist' ? { ...source, tags: source.tags ?? [], starred: source.starred ?? false } : source
            const k = keyOf({ ...item, owner })
            if (seen.has(k)) continue
            seen.add(k)
            const kept = this.items.get(k)
            if (!kept || 'deleted' in kept || !sameItem(kept, item)) put({ ...item, owner, version: this.counter.bump() })
        }
        for (const [k, record] of [...this.items]) {
            if (record.owner !== owner || 'deleted' in record || seen.has(k)) continue
            put({ owner, kind: record.kind, id: record.id, version: this.counter.bump(), deleted: true, at: now })
        }
        if (now - this.purgedAt >= HOST_CATALOG_PURGE_EVERY_MS) {
            this.purgedAt = now
            if (this.purgeOwn(now, put)) changed = true
        } else if (changed && this.items.size > GONE_MARKS_MAX && this.purgeOwn(now, put)) changed = true
        return changed
    }

    /** Drops marks past seven days, and the oldest past `GONE_MARKS_MAX`. What is live and older than the newest dropped one gets a new version, so it stays above the floor. */
    private purgeOwn(now: number, put: (record: SharedRecord) => void): boolean {
        const own = [...this.items.values()].filter((record) => record.owner === this.counter.me.id)
        const gone = own.filter((record) => 'deleted' in record).sort((a, b) => a.version - b.version)
        const tooMany = gone.length - GONE_MARKS_MAX
        const floor = gone.reduce((max, record, index) => (index < tooMany || ('deleted' in record && now - record.at >= HOST_CATALOG_TOMBSTONE_MS) ? record.version : max), 0)
        if (floor === 0) return false
        for (const record of own) {
            if (record.version > floor) continue
            if ('deleted' in record) this.items.delete(keyOf(record))
            else put({ ...record, version: this.counter.bump() })
        }
        this.owners.set(this.counter.me.id, { ...this.mark(this.counter.me.id), floor })
        return true
    }

    /**
     * What is newer here than another Mac holds, for the owners it names, of the kinds it reads. At most
     * `SHARED_ITEMS_MAX` items: an owner's go oldest change first, and `upTo` says how far they went.
     */
    newerThan(held: HeldUpTo, kinds: readonly StoredKind[]): SharedBatch {
        const batch: SharedBatch = { owners: {}, items: [] }
        // a mark without its items would say they are held
        if (!kinds.length) return batch
        for (const [owner, after] of Object.entries(held)) {
            const mark = this.owners.get(owner)
            const room = SHARED_ITEMS_MAX - batch.items.length
            if (!mark || mark.upTo <= after || room <= 0) continue
            const newer = [...this.items.values()].filter((record) => record.owner === owner && record.version > after).sort((a, b) => a.version - b.version)
            const sent = newer.slice(0, room)
            batch.owners[owner] = { ...mark, after, upTo: sent.length < newer.length ? sent[sent.length - 1].version : mark.upTo }
            batch.items.push(...sent.filter((record) => kinds.includes(record.kind)))
        }
        return batch
    }

    private restoreChecklistFields(batch: SharedBatch, owner: string): boolean {
        const mark = batch.owners[owner]
        if (!mark || mark.after > this.upTo(owner)) return false
        let changed = false
        for (const row of batch.items) {
            if (row.owner !== owner || row.kind !== 'checklist' || 'deleted' in row) continue
            if (row.version <= mark.after || row.version <= mark.floor || row.version > mark.upTo) continue
            const kept = this.items.get(keyOf(row))
            if (!kept || kept.kind !== 'checklist' || 'deleted' in kept || kept.version !== row.version || kept.rev !== row.rev) continue
            const restoreTags = (!kept.tags || kept.tagsPending) && row.tags && !row.tagsPending
            const restoreStar = (kept.starred === undefined || kept.starPending) && row.starred !== undefined && !row.starPending
            if (!restoreTags && !restoreStar) continue
            const complete = { ...kept }
            if (restoreTags) {
                complete.tags = row.tags
                delete complete.tagsPending
                if (row.cut) complete.cut = true
            }
            if (restoreStar) {
                complete.starred = row.starred
                delete complete.starPending
            }
            this.items.set(keyOf(row), complete)
            changed = true
        }
        return changed
    }

    /**
     * Takes what another Mac sent, for owners in `known`. A batch that starts after what is held here is left: what lies
     * between would be missed for good. Up to an owner's `upTo` everything is held, so an item not newer than that is an
     * old copy: it is not taken, also when it is not here — then it has ended.
     */
    take(batch: SharedBatch, known: ReadonlySet<string>, from?: string): boolean {
        const restored = !!from && from !== this.counter.me.id && known.has(from) && this.restoreChecklistFields(batch, from)
        const before = new Map<string, number>()
        for (const [owner, { after, upTo, floor }] of Object.entries(batch.owners)) {
            const held = this.mark(owner)
            if (owner === this.counter.me.id || !known.has(owner) || upTo <= held.upTo || after > held.upTo) continue
            before.set(owner, held.upTo)
            this.owners.set(owner, { upTo, floor: Math.max(floor, held.floor) })
        }
        if (!before.size) return restored
        const count = new Map<string, { live: number; gone: number }>()
        const counted = (owner: string): { live: number; gone: number } => {
            const kept = count.get(owner) ?? { live: 0, gone: 0 }
            count.set(owner, kept)
            return kept
        }
        for (const [k, record] of [...this.items]) {
            if (!before.has(record.owner)) continue
            if (record.version <= this.mark(record.owner).floor) this.items.delete(k)
            else counted(record.owner)['deleted' in record ? 'gone' : 'live'] += 1
        }
        // the «gone» marks first: they make the room the others may need
        const inOrder = [...batch.items.filter((record) => 'deleted' in record), ...batch.items.filter((record) => !('deleted' in record))]
        for (const record of inOrder) {
            const { upTo, floor } = this.mark(record.owner)
            if (!before.has(record.owner) || record.version <= before.get(record.owner)! || record.version <= floor || record.version > upTo) continue
            const kept = this.items.get(keyOf(record))
            if (kept && record.version <= kept.version) continue
            const kind = 'deleted' in record ? 'gone' : 'live'
            const keptKind = kept && ('deleted' in kept ? 'gone' : 'live')
            const counts = counted(record.owner)
            if (kind !== keptKind) {
                if (counts[kind] >= (kind === 'live' ? LIVE_MAX : GONE_MARKS_MAX)) continue
                counts[kind] += 1
                if (keptKind) counts[keptKind] -= 1
            }
            if (record.kind === 'checklist' && !('deleted' in record) && kept?.kind === 'checklist' && !('deleted' in kept)) {
                this.items.set(keyOf(record), {
                    ...record,
                    ...((!record.tags || record.tagsPending) && kept.tags && { tags: kept.tags, tagsPending: true }),
                    ...((record.starred === undefined || record.starPending) && kept.starred !== undefined && { starred: kept.starred, starPending: true })
                })
            } else {
                this.items.set(keyOf(record), record)
            }
        }
        return true
    }

    /** That Mac's app shares nothing (any more): what is here of it is no longer true. */
    forget(owner: string): boolean {
        if (!this.owners.delete(owner)) return false
        for (const [k, record] of [...this.items]) if (record.owner === owner) this.items.delete(k)
        return true
    }

    /** Drops the items of Macs the catalog no longer knows. */
    retain(known: ReadonlySet<string>): boolean {
        let changed = false
        for (const owner of [...this.owners.keys()]) {
            if (!known.has(owner) && this.forget(owner)) changed = true
        }
        return changed
    }

    toJSON(): SharedItemsData {
        return { kinds: [...this.kinds], purgedAt: this.purgedAt, owners: Object.fromEntries(this.owners), items: [...this.items.values()] }
    }
}
