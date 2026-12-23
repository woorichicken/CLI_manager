import { HOST_CATALOG_PURGE_EVERY_MS, HOST_CATALOG_TOMBSTONE_MS } from '../shared/hostCatalog'
import { isSharedKind, readSharedItem, readSharedKinds, SHARED_ITEMS_MAX, SHARED_KINDS, type MaskText, type SharedItem, type SharedKind, type SharedRecord } from '../shared/sharedWork'
import { isCount, MAC_ID, MAX_MACS } from './hostCatalogStore'

const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/

/** How far one owner's items are known. */
export interface OwnerMark {
    /** Every change of that owner's items up to this version is held. */
    upTo: number
    /** Its «gone» marks up to this version are dropped: an item not newer than this has ended. */
    floor: number
}

export interface SharedBatch {
    /** Whose items this carries, and how far: with what the receiver said it holds, it then holds all up to `upTo`. */
    owners: Record<string, OwnerMark>
    items: SharedRecord[]
}

/** Owner → the version its items are held up to. */
export type HeldUpTo = Record<string, number>

export interface SharedItemsData extends SharedBatch {
    kinds: SharedKind[]
    purgedAt: number
}

/** The counter of `CatalogStore`: it never goes back, not even when the items' file is lost. */
export interface VersionCounter {
    readonly me: { id: string }
    readonly seq: number
    bump(): number
}

const keyOf = (record: { owner: string; kind: string; id: string }): string => `${record.owner}\n${record.kind}\n${record.id}`

/** Both sides were made by `readSharedItem`, which writes the fields in one order. */
function sameItem(kept: SharedRecord, item: SharedItem): boolean {
    const { owner: _o, version: _v, ...rest } = kept
    return JSON.stringify(rest) === JSON.stringify(item)
}

/** An item another Mac sent — or its «gone» mark — or null when it does not read. */
export function readSharedRecord(value: unknown, mask?: MaskText): SharedRecord | null {
    if (!value || typeof value !== 'object') return null
    const raw = value as Record<string, unknown>
    if (typeof raw.owner !== 'string' || !MAC_ID.test(raw.owner) || !isCount(raw.version) || raw.version < 1) return null
    if (raw.deleted === true) {
        if (!isSharedKind(raw.kind) || typeof raw.id !== 'string' || !ITEM_ID.test(raw.id) || !isCount(raw.at)) return null
        return { owner: raw.owner, kind: raw.kind, id: raw.id, version: raw.version, deleted: true, at: raw.at }
    }
    const item = readSharedItem(raw, mask)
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

export const readHeldUpTo = (value: unknown): HeldUpTo => readPerMac(value, (raw) => (isCount(raw) ? raw : null))

export function readSharedBatch(value: unknown, mask?: MaskText): SharedBatch {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const owners = readPerMac(raw.owners, (entry) => {
        const mark = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
        return isCount(mark.upTo) && isCount(mark.floor) ? { upTo: mark.upTo, floor: mark.floor } : null
    })
    const items = Array.isArray(raw.items) ? raw.items.slice(0, MAX_MACS * SHARED_ITEMS_MAX) : []
    return { owners, items: items.map((item) => readSharedRecord(item, mask)).filter((item): item is SharedRecord => !!item) }
}

/** The items' file, or undefined when it is not one. One written before this app knew a kind does not count as holding it. */
export function readSharedItemsData(value: unknown, mask?: MaskText): SharedItemsData | undefined {
    if (!value || typeof value !== 'object') return undefined
    const raw = value as Record<string, unknown>
    if (!raw.owners || !Array.isArray(raw.items)) return undefined
    return { kinds: readSharedKinds(raw.kinds), purgedAt: isCount(raw.purgedAt) ? raw.purgedAt : 0, ...readSharedBatch(raw, mask) }
}

/**
 * Every Mac's jobs, checklists, loops and inbox requests as this Mac knows them (decision 0034), each versioned by its
 * owner. Session rows are passed on by everyone to everyone; ten Macs that all list each other would send these ten
 * times over (measured: 70 MB at the start). So a Mac asks an owner it reaches for that owner's items, and asks the
 * others only for owners it does not reach — in both cases for what is newer than it holds.
 */
export class SharedItemStore {
    private readonly owners = new Map<string, OwnerMark>()
    private readonly items = new Map<string, SharedRecord>()
    private purgedAt: number

    /** `data` undefined: this Mac's own items may have been shared before and are not known any more — none of those lives on. */
    constructor(private readonly counter: VersionCounter, data?: SharedItemsData) {
        this.purgedAt = data?.purgedAt ?? 0
        for (const record of data?.items ?? []) this.items.set(keyOf(record), record)
        const everyKind = SHARED_KINDS.every((kind) => data?.kinds.includes(kind))
        for (const [owner, mark] of Object.entries(data?.owners ?? {})) this.owners.set(owner, owner === counter.me.id || everyKind ? mark : { ...mark, upTo: 0 })
        if (!data && counter.seq > 0) this.owners.set(counter.me.id, { upTo: counter.seq, floor: counter.seq })
    }

    private mark(owner: string): OwnerMark {
        return this.owners.get(owner) ?? { upTo: 0, floor: 0 }
    }

    upTo(owner: string): number {
        return this.mark(owner).upTo
    }

    live(owner: string): SharedItem[] {
        const items: SharedItem[] = []
        for (const record of this.items.values()) {
            if (record.owner !== owner || 'deleted' in record) continue
            const { owner: _o, version: _v, ...item } = record
            items.push(item as SharedItem)
        }
        return items
    }

    /** This Mac's own items as they are now: a changed one gets the next version, one that is gone leaves a mark for seven days. */
    setOwn(current: SharedItem[], now: number): boolean {
        const owner = this.counter.me.id
        const seen = new Set<string>()
        let changed = false
        const put = (record: SharedRecord): void => {
            this.items.set(keyOf(record), record)
            this.owners.set(owner, { ...this.mark(owner), upTo: record.version })
            changed = true
        }
        for (const item of current) {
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
        }
        return changed
    }

    /** Drops marks past seven days. What is live and older than the newest dropped one gets a new version, so it stays above the floor. */
    private purgeOwn(now: number, put: (record: SharedRecord) => void): boolean {
        const own = [...this.items.values()].filter((record) => record.owner === this.counter.me.id)
        const floor = Math.max(0, ...own.map((record) => ('deleted' in record && now - record.at >= HOST_CATALOG_TOMBSTONE_MS ? record.version : 0)))
        if (floor === 0) return false
        for (const record of own) {
            if (record.version > floor) continue
            if ('deleted' in record) this.items.delete(keyOf(record))
            else put({ ...record, version: this.counter.bump() })
        }
        this.owners.set(this.counter.me.id, { ...this.mark(this.counter.me.id), floor })
        return true
    }

    /** What is newer here than another Mac holds, for the owners it names, of the kinds it reads. */
    newerThan(held: HeldUpTo, kinds: readonly SharedKind[]): SharedBatch {
        const batch: SharedBatch = { owners: {}, items: [] }
        for (const [owner, upTo] of Object.entries(held)) {
            const mark = this.owners.get(owner)
            if (mark && mark.upTo > upTo) batch.owners[owner] = mark
        }
        for (const record of this.items.values()) {
            if (batch.owners[record.owner] && record.version > held[record.owner] && kinds.includes(record.kind)) batch.items.push(record)
        }
        return batch
    }

    /**
     * Takes what another Mac sent, for owners in `known`. Up to an owner's `upTo` everything is held, so an item not
     * newer than that is an old copy: it is not taken, also when it is not here — then it has ended.
     */
    take(batch: SharedBatch, known: ReadonlySet<string>): boolean {
        const before = new Map<string, OwnerMark>()
        const live = new Map<string, number>()
        for (const [owner, mark] of Object.entries(batch.owners)) {
            if (owner === this.counter.me.id || !known.has(owner) || mark.upTo <= this.upTo(owner)) continue
            before.set(owner, this.mark(owner))
            this.owners.set(owner, { upTo: mark.upTo, floor: Math.max(mark.floor, this.mark(owner).floor) })
        }
        if (!before.size) return false
        for (const [k, record] of [...this.items]) {
            if (!before.has(record.owner)) continue
            if (record.version <= this.mark(record.owner).floor) {
                this.items.delete(k)
            } else if (!('deleted' in record)) live.set(record.owner, (live.get(record.owner) ?? 0) + 1)
        }
        for (const record of batch.items) {
            const held = before.get(record.owner)
            const { upTo, floor } = this.mark(record.owner)
            if (!held || record.version <= held.upTo || record.version <= floor || record.version > upTo) continue
            const kept = this.items.get(keyOf(record))
            if (kept && record.version <= kept.version) continue
            const delta = Number(!('deleted' in record)) - Number(!!kept && !('deleted' in kept))
            const count = (live.get(record.owner) ?? 0) + delta
            if (delta > 0 && count > SHARED_ITEMS_MAX) continue
            live.set(record.owner, count)
            this.items.set(keyOf(record), record)
        }
        return true
    }

    /** Drops the items of Macs the catalog no longer knows. */
    retain(known: ReadonlySet<string>): boolean {
        let changed = false
        for (const owner of [...this.owners.keys()]) {
            if (known.has(owner)) continue
            this.owners.delete(owner)
            changed = true
        }
        for (const [k, record] of [...this.items]) if (!known.has(record.owner)) this.items.delete(k)
        return changed
    }

    toJSON(): SharedItemsData {
        return { kinds: [...SHARED_KINDS], purgedAt: this.purgedAt, owners: Object.fromEntries(this.owners), items: [...this.items.values()] }
    }
}
