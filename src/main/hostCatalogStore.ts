import {
    HOST_CATALOG_FORGET_MAC_MS,
    HOST_CATALOG_PULSE_MS,
    HOST_CATALOG_TOMBSTONE_MS,
    readHostCatalogRows,
    type CatalogMac,
    type CatalogRecord,
    type HostCatalogRow
} from '../shared/hostCatalog'

const MAC_ID = /^[A-Za-z0-9-]{1,64}$/
const SESSION_ID = /^[A-Za-z0-9-]{1,64}$/
const MAX_MACS = 50
const MAX_ROWS_PER_OWNER = 2000
/** On a restart the counter jumps this far: more than it can move between two saves (a save at least once a minute). */
const SEQ_RESERVE = 1000

export interface StoredMac extends CatalogMac {
    /** This store's counter when the entry last changed here. */
    seq: number
}

export type StoredRecord = CatalogRecord & { seq: number; via: string | null }

export interface CatalogBatch {
    macs: CatalogMac[]
    rows: CatalogRecord[]
}

export interface MergeResult {
    /** A row or a Mac entry changed (the store must be saved and sent on). */
    changed: boolean
    rowsChanged: boolean
    /** Macs whose pulse went up — they answered someone since. */
    rose: string[]
    /** Macs this store is further behind than their dropped tombstones: read them whole from that Mac. */
    behind: string[]
}

export interface CatalogStoreData {
    me: { id: string; name: string }
    seq: number
    macs: StoredMac[]
    rows: StoredRecord[]
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

function text(value: unknown, max: number): string {
    return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : ''
}

/** A Mac entry another Mac sent, or null when it does not read. */
export function readCatalogMac(value: unknown): CatalogMac | null {
    if (!value || typeof value !== 'object') return null
    const mac = value as Record<string, unknown>
    if (typeof mac.id !== 'string' || !MAC_ID.test(mac.id)) return null
    if (!isCount(mac.pulse) || !isTime(mac.answeredAt) || !isCount(mac.purgedUpTo ?? 0)) return null
    const name = text(mac.name, 64) || mac.id.slice(0, 8)
    return { id: mac.id, name, pulse: mac.pulse, answeredAt: mac.answeredAt, purgedUpTo: (mac.purgedUpTo as number | undefined) ?? 0 }
}

/** A row another Mac sent — a session or a «gone» mark — or null when it does not read. */
export function readCatalogRecord(value: unknown, mask?: (line: string) => string): CatalogRecord | null {
    if (!value || typeof value !== 'object') return null
    const raw = value as Record<string, unknown>
    if (typeof raw.owner !== 'string' || !MAC_ID.test(raw.owner) || !isCount(raw.version) || raw.version < 1) return null
    if (typeof raw.id !== 'string' || !SESSION_ID.test(raw.id)) return null
    if (raw.deleted === true) {
        return isTime(raw.at) ? { owner: raw.owner, id: raw.id, version: raw.version, deleted: true, at: raw.at } : null
    }
    const [row] = readHostCatalogRows([raw], mask)
    return row ? { ...row, owner: raw.owner, version: raw.version } : null
}

function sameRow(a: HostCatalogRow, b: HostCatalogRow): boolean {
    return a.name === b.name && a.workspaceName === b.workspaceName && a.sessionFolder === b.sessionFolder && a.role === b.role &&
        a.tags.join('\n') === b.tags.join('\n') && a.openedBy === b.openedBy && a.from === b.from && a.state === b.state &&
        a.awaitingInput === b.awaitingInput && a.lastLine === b.lastLine && a.lastOutputAt === b.lastOutputAt && a.bot === b.bot
}

const key = (owner: string, id: string): string => `${owner}\n${id}`

/**
 * Every Mac's session rows as this Mac knows them (decision 0030 slice 5): each row is keyed by (owner Mac, session id)
 * and carries the version its owner gave it; a received row replaces the kept one only when its version is higher.
 * One counter (`seq`) only goes up: it versions this Mac's own rows, stamps every change kept here, and is what another
 * Mac's `since` counts in. Pure — the caller reads, saves and sends it.
 */
export class CatalogStore {
    readonly me: { id: string; name: string }
    seq: number
    private readonly macs = new Map<string, StoredMac>()
    private readonly rows = new Map<string, StoredRecord>()

    constructor(data: CatalogStoreData, options: { restarted?: boolean } = {}) {
        this.me = { id: data.me.id, name: data.me.name }
        this.seq = data.seq + (options.restarted ? SEQ_RESERVE : 0)
        for (const mac of data.macs) this.macs.set(mac.id, { ...mac })
        for (const record of data.rows) this.rows.set(key(record.owner, record.id), { ...record })
        if (!this.macs.has(this.me.id)) this.macs.set(this.me.id, { id: this.me.id, name: this.me.name, pulse: 0, answeredAt: 1, purgedUpTo: 0, seq: 0 })
        const own = this.macs.get(this.me.id)!
        own.name = this.me.name
    }

    private bump(): number {
        this.seq += 1
        return this.seq
    }

    get ownMac(): CatalogMac {
        const { seq: _seq, ...mac } = this.macs.get(this.me.id)!
        return mac
    }

    mac(id: string): CatalogMac | undefined {
        const stored = this.macs.get(id)
        if (!stored) return undefined
        const { seq: _seq, ...mac } = stored
        return mac
    }

    macIds(): string[] {
        return [...this.macs.keys()]
    }

    /** The live rows of one Mac, as a list shows them. */
    liveRows(owner: string): HostCatalogRow[] {
        const rows: HostCatalogRow[] = []
        for (const record of this.rows.values()) {
            if (record.owner !== owner || 'deleted' in record) continue
            const { owner: _o, version: _v, seq: _s, via: _via, ...row } = record
            rows.push(row)
        }
        return rows
    }

    countRows(): number {
        return this.rows.size
    }

    /**
     * This Mac's own sessions as they are now: a row that changed gets the next version, one that is gone becomes a
     * «gone» mark. Marks older than seven days are dropped, and `purgedUpTo` says up to which version.
     */
    setOwn(current: HostCatalogRow[], now: number): boolean {
        let changed = false
        const seen = new Set<string>()
        for (const row of current) {
            if (seen.has(row.id)) continue
            seen.add(row.id)
            const k = key(this.me.id, row.id)
            const kept = this.rows.get(k)
            if (kept && !('deleted' in kept) && sameRow(kept, row)) continue
            const version = this.bump()
            this.rows.set(k, { ...row, owner: this.me.id, version, seq: version, via: null })
            changed = true
        }
        const own = this.macs.get(this.me.id)!
        for (const [k, record] of [...this.rows]) {
            if (record.owner !== this.me.id) continue
            if ('deleted' in record) {
                if (now - record.at >= HOST_CATALOG_TOMBSTONE_MS) {
                    this.rows.delete(k)
                    own.purgedUpTo = Math.max(own.purgedUpTo, record.version)
                    changed = true
                }
                continue
            }
            if (seen.has(record.id)) continue
            const version = this.bump()
            this.rows.set(k, { owner: this.me.id, id: record.id, version, deleted: true, at: now, seq: version, via: null })
            changed = true
        }
        if (changed) this.pulse(now, true)
        return changed
    }

    /** This Mac answers: its pulse goes up (at most every few seconds unless its rows changed) with its own clock. */
    pulse(now: number, force = false): void {
        const own = this.macs.get(this.me.id)!
        if (!force && own.pulse > 0 && now - own.answeredAt < HOST_CATALOG_PULSE_MS) return
        own.pulse = this.bump()
        own.seq = own.pulse
        own.answeredAt = now
        own.name = this.me.name
    }

    /**
     * What changed here after `since`, for another Mac — every owner except `peer` (it owns its rows) and nothing that came
     * from `peer` (it has it). The entry of each owner whose rows are in it comes along.
     */
    delta(since: number, peer: string | null): CatalogBatch {
        const rows: CatalogRecord[] = []
        const owners = new Set<string>()
        // a whole answer leaves nothing out but the peer's own: it drops what is not in it
        const skipVia = since > 0 ? peer : null
        for (const record of this.rows.values()) {
            if (record.seq <= since || record.owner === peer || (skipVia !== null && record.via === skipVia)) continue
            const { seq: _s, via: _v, ...plain } = record
            rows.push(plain)
            owners.add(record.owner)
        }
        const macs: CatalogMac[] = []
        for (const mac of this.macs.values()) {
            if (mac.id === peer) continue
            if (mac.seq > since || owners.has(mac.id)) {
                const { seq: _s, ...plain } = mac
                macs.push(plain)
            }
        }
        return { macs, rows }
    }

    /**
     * Takes what another Mac (`via`) sent. A Mac entry wins with a higher pulse; a row wins with a higher version. A row
     * this store does not have is taken only above what it already knew of that owner — it knows every live row up to
     * that pulse, so an older unknown row is one that was ended (its «gone» mark already dropped). `full`: the sender
     * sent all it has; a kept row of an owner it sent that it no longer has is dropped.
     */
    merge(batch: CatalogBatch, via: string | null, now: number, options: { full?: boolean } = {}): MergeResult {
        const result: MergeResult = { changed: false, rowsChanged: false, rose: [], behind: [] }
        const floor = new Map<string, number>()
        const sent = new Map<string, CatalogMac>()
        for (const mac of batch.macs) {
            if (mac.id === this.me.id || now - mac.answeredAt > HOST_CATALOG_FORGET_MAC_MS) continue
            const kept = this.macs.get(mac.id)
            if (!kept && this.macs.size >= MAX_MACS) continue
            floor.set(mac.id, kept?.pulse ?? 0)
            sent.set(mac.id, mac)
            if (kept && mac.pulse <= kept.pulse) continue
            if (kept && kept.pulse > 0 && mac.purgedUpTo > kept.pulse) result.behind.push(mac.id)
            this.macs.set(mac.id, { ...mac, seq: this.bump() })
            result.rose.push(mac.id)
            result.changed = true
        }
        const counts = new Map<string, number>()
        for (const record of this.rows.values()) counts.set(record.owner, (counts.get(record.owner) ?? 0) + 1)
        for (const record of batch.rows) {
            if (record.owner === this.me.id || !this.macs.has(record.owner)) continue
            const k = key(record.owner, record.id)
            const kept = this.rows.get(k)
            if (kept) {
                if (record.version <= kept.version) continue
            } else {
                const known = floor.get(record.owner) ?? this.macs.get(record.owner)!.pulse
                if (record.version <= known) continue
                if ((counts.get(record.owner) ?? 0) >= MAX_ROWS_PER_OWNER) continue
                counts.set(record.owner, (counts.get(record.owner) ?? 0) + 1)
            }
            this.rows.set(k, { ...record, seq: this.bump(), via })
            result.changed = true
            result.rowsChanged = true
        }
        if (options.full) {
            const present = new Set(batch.rows.map((record) => key(record.owner, record.id)))
            for (const [k, record] of [...this.rows]) {
                const mac = sent.get(record.owner)
                if (!mac || present.has(k) || record.version > mac.pulse) continue
                this.rows.delete(k)
                result.changed = true
                result.rowsChanged = true
            }
        }
        if (this.dropPurged()) result.rowsChanged = result.changed = true
        return result
    }

    /** «Gone» marks the owner itself dropped, and Macs nobody has heard from in thirty days with their rows. */
    forget(now: number): boolean {
        let changed = false
        for (const mac of [...this.macs.values()]) {
            if (mac.id === this.me.id || now - mac.answeredAt <= HOST_CATALOG_FORGET_MAC_MS) continue
            this.macs.delete(mac.id)
            for (const [k, record] of [...this.rows]) if (record.owner === mac.id) this.rows.delete(k)
            changed = true
        }
        return this.dropPurged() || changed
    }

    /** Drops one Mac and its rows (its Remote hosts entry was removed); it comes back only if another Mac still passes it on. */
    forgetMac(id: string): boolean {
        if (id === this.me.id || !this.macs.delete(id)) return false
        for (const [k, record] of [...this.rows]) if (record.owner === id) this.rows.delete(k)
        return true
    }

    private dropPurged(): boolean {
        let changed = false
        for (const [k, record] of [...this.rows]) {
            if (!('deleted' in record) || record.owner === this.me.id) continue
            const owner = this.macs.get(record.owner)
            if (owner && record.version <= owner.purgedUpTo) {
                this.rows.delete(k)
                changed = true
            }
        }
        return changed
    }

    toJSON(): CatalogStoreData {
        return { me: this.me, seq: this.seq, macs: [...this.macs.values()], rows: [...this.rows.values()] }
    }
}

/** A store read back from disk, or null when the file is not one (then a new one starts). */
export function readCatalogStoreData(value: unknown, mask?: (line: string) => string): CatalogStoreData | null {
    if (!value || typeof value !== 'object') return null
    const data = value as Record<string, unknown>
    const me = data.me as Record<string, unknown> | undefined
    if (!me || typeof me.id !== 'string' || !MAC_ID.test(me.id) || !isCount(data.seq)) return null
    const seqOf = (raw: unknown): number => {
        const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).seq : undefined
        return isCount(value) && value <= (data.seq as number) ? value : 0
    }
    const viaOf = (raw: unknown): string | null => {
        const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).via : undefined
        return typeof value === 'string' && MAC_ID.test(value) ? value : null
    }
    const macs: StoredMac[] = []
    for (const raw of Array.isArray(data.macs) ? data.macs : []) {
        const mac = readCatalogMac(raw)
        if (mac) macs.push({ ...mac, seq: seqOf(raw) })
    }
    const rows: StoredRecord[] = []
    for (const raw of Array.isArray(data.rows) ? data.rows : []) {
        const record = readCatalogRecord(raw, mask)
        if (record) rows.push({ ...record, seq: seqOf(raw), via: viaOf(raw) })
    }
    return { me: { id: me.id, name: text(me.name, 64) || me.id.slice(0, 8) }, seq: data.seq, macs, rows }
}

/** A batch another Mac sent, read field by field (rows that do not read are left out, not guessed). */
export function readCatalogBatch(value: unknown, mask?: (line: string) => string): CatalogBatch {
    const data = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const macs = Array.isArray(data.macs) ? data.macs.slice(0, MAX_MACS).map(readCatalogMac).filter((mac): mac is CatalogMac => !!mac) : []
    const rows = Array.isArray(data.rows)
        ? data.rows.slice(0, MAX_MACS * MAX_ROWS_PER_OWNER).map((row) => readCatalogRecord(row, mask)).filter((row): row is CatalogRecord => !!row)
        : []
    return { macs, rows }
}
