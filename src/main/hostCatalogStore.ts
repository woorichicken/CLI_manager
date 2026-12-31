import { normalizePhoneMacUrl } from './phone/phoneMacOrder'
import {
    HOST_CATALOG_FORGET_MAC_MS,
    HOST_CATALOG_PULSE_MS,
    HOST_CATALOG_PURGE_EVERY_MS,
    HOST_CATALOG_TOMBSTONE_MS,
    readHostCatalogRows,
    type CatalogMac,
    type CatalogRecord,
    type HostCatalogRow
} from '../shared/hostCatalog'

export const MAC_ID = /^[A-Za-z0-9-]{1,64}$/
const SESSION_ID = /^[A-Za-z0-9-]{1,64}$/
export const MAX_MACS = 50
/** Live rows kept per owner (an owner lists at most 500); «gone» marks do not count — they expire. */
const MAX_LIVE_ROWS_PER_OWNER = 1000
const MAX_FORMER_IDS = 8
/** A Mac's own clock more than this ahead of this Mac's is not believed (it would never be forgotten). */
const MAX_CLOCK_AHEAD_MS = 24 * 60 * 60 * 1000
/** A counter another Mac claims is believed up to here: a wild one must not push this Mac's own past what a number holds. */
export const MAX_CLAIMED_COUNT = 2 ** 49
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
    /** Macs whose every row this batch carries (a Mac new to the receiver needs no whole read then). */
    whole?: string[]
}

export interface MergeResult {
    /** A row or a Mac entry changed (the store must be saved and sent on). */
    changed: boolean
    rowsChanged: boolean
    /** Macs whose pulse went up — they answered someone since. */
    rose: string[]
    /** Macs new to this store that came without all their rows: read them whole from the sender. */
    unknown: string[]
}

export interface CatalogStoreData {
    me: { id: string; name: string }
    seq: number
    /** Ids a Mac left (its `formerIds`), with that Mac's clock then: an entry of one no newer than that is refused. */
    retired?: Record<string, number>
    /** When this Mac last dropped its old «gone» marks (its own clock). */
    purgedAt?: number
    macs: StoredMac[]
    rows: StoredRecord[]
}

export const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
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
    const read: CatalogMac = { id: mac.id, name, pulse: mac.pulse, answeredAt: mac.answeredAt, purgedUpTo: (mac.purgedUpTo as number | undefined) ?? 0 }
    if (mac.resting === true) read.resting = true
    // an address that does not read counts as none, not as «does not say»
    if (typeof mac.phoneUrl === 'string') read.phoneUrl = normalizePhoneMacUrl(mac.phoneUrl) ?? ''
    if (Array.isArray(mac.formerIds)) {
        const former = mac.formerIds.filter((id): id is string => typeof id === 'string' && MAC_ID.test(id) && id !== mac.id).slice(0, MAX_FORMER_IDS)
        if (former.length) read.formerIds = former
    }
    return read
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
        a.awaitingInput === b.awaitingInput && a.agentsRun === b.agentsRun && a.lastLine === b.lastLine && a.lastOutputAt === b.lastOutputAt && a.bot === b.bot
}

const key = (owner: string, id: string): string => `${owner}\n${id}`

/**
 * Every Mac's session rows as this Mac knows them (decision 0030 slice 5): each row is keyed by (owner Mac, session id)
 * and carries the version its owner gave it; a received row replaces the kept one only when its version is higher.
 * One counter (`seq`) only goes up: it versions this Mac's own rows, stamps every change kept here, and is what another
 * Mac's `since` counts in.
 *
 * Old rows cannot come back: an owner keeps every live row of its own newer than its `purgedUpTo` (when it drops old
 * «gone» marks it gives its live rows new versions), so a row at or below an owner's `purgedUpTo` is an ended one —
 * refused when it arrives, dropped when the mark arrives. Pure — the caller reads, saves and sends it.
 */
export class CatalogStore {
    readonly me: { id: string; name: string }
    seq: number
    private purgedAt: number
    private readonly retired = new Map<string, number>()
    private readonly macs = new Map<string, StoredMac>()
    private readonly rows = new Map<string, StoredRecord>()

    constructor(data: CatalogStoreData, options: { restarted?: boolean } = {}) {
        this.me = { id: data.me.id, name: data.me.name }
        this.seq = data.seq + (options.restarted ? SEQ_RESERVE : 0)
        this.purgedAt = data.purgedAt ?? 0
        for (const [id, at] of Object.entries(data.retired ?? {})) this.retired.set(id, at)
        for (const mac of data.macs) this.macs.set(mac.id, { ...mac })
        for (const record of data.rows) this.rows.set(key(record.owner, record.id), { ...record })
        this.ensureOwn()
    }

    private ensureOwn(): StoredMac {
        let own = this.macs.get(this.me.id)
        if (!own) {
            own = { id: this.me.id, name: this.me.name, pulse: 0, answeredAt: 1, purgedUpTo: 0, seq: 0 }
            this.macs.set(this.me.id, own)
        }
        own.name = this.me.name
        return own
    }

    /** The next number of the one counter this Mac versions everything it owns with. */
    bump(): number {
        this.seq += 1
        return this.seq
    }

    get ownMac(): CatalogMac {
        const { seq: _seq, ...mac } = this.ensureOwn()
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
     * «gone» mark. Once a day the marks older than seven days are dropped; `purgedUpTo` says up to which version, and the
     * live rows at or below it get new versions so every live row stays newer than it.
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
        for (const [k, record] of [...this.rows]) {
            if (record.owner !== this.me.id || 'deleted' in record || seen.has(record.id)) continue
            const version = this.bump()
            this.rows.set(k, { owner: this.me.id, id: record.id, version, deleted: true, at: now, seq: version, via: null })
            changed = true
        }
        if (now - this.purgedAt >= HOST_CATALOG_PURGE_EVERY_MS) {
            this.purgedAt = now
            if (this.purgeOwn(now)) changed = true
        }
        if (changed) this.pulse(now, true)
        return changed
    }

    private purgeOwn(now: number): boolean {
        const own = this.ensureOwn()
        let upTo = own.purgedUpTo
        for (const [k, record] of [...this.rows]) {
            if (record.owner !== this.me.id || !('deleted' in record) || now - record.at < HOST_CATALOG_TOMBSTONE_MS) continue
            this.rows.delete(k)
            upTo = Math.max(upTo, record.version)
        }
        if (upTo === own.purgedUpTo) return false
        own.purgedUpTo = upTo
        for (const [k, record] of [...this.rows]) {
            if (record.owner !== this.me.id || record.version > upTo) continue
            if ('deleted' in record) {
                this.rows.delete(k)
                continue
            }
            const version = this.bump()
            this.rows.set(k, { ...record, version, seq: version })
        }
        return true
    }

    /** This Mac answers: its pulse goes up (at most every few seconds unless its rows changed) with its own clock. */
    pulse(now: number, force = false, resting = false): void {
        const own = this.ensureOwn()
        if (!force && own.pulse > 0 && now >= own.answeredAt && now - own.answeredAt < HOST_CATALOG_PULSE_MS && !!own.resting === resting) return
        own.pulse = this.bump()
        own.seq = own.pulse
        own.answeredAt = now
        if (resting) own.resting = true
        else delete own.resting
    }

    setPhoneUrl(url: string, now: number): boolean {
        const own = this.ensureOwn()
        if (own.phoneUrl === url) return false
        own.phoneUrl = url
        this.pulse(now, true, !!own.resting)
        return true
    }

    /**
     * Another Mac knows this Mac at a pulse it never gave — its counter went back (a store restored or not saved) or
     * another Mac uses its id (a copied userData). It takes a new id; the old one is passed on to be forgotten.
     */
    renew(newId: string, knownPulse: number, now: number): void {
        const old = this.ensureOwn()
        const former = [old.id, ...(old.formerIds ?? [])].filter((id) => id !== newId).slice(0, MAX_FORMER_IDS)
        this.macs.delete(old.id)
        for (const [k, record] of [...this.rows]) if (record.owner === old.id) this.rows.delete(k)
        ;(this.me as { id: string }).id = newId
        this.seq = Math.max(this.seq, knownPulse) + SEQ_RESERVE
        const own = this.ensureOwn()
        own.formerIds = former
        this.pulse(now, true)
    }

    /**
     * What changed here after `since`, for another Mac — every owner except `peer` (it owns its rows) and, in a change
     * list, nothing that came from `peer` (it has it). The entry of each owner whose rows are in it comes along.
     */
    delta(since: number, peer: string | null): CatalogBatch {
        const rows: CatalogRecord[] = []
        const owners = new Set<string>()
        const left = new Set<string>()
        const skipVia = since > 0 ? peer : null
        for (const record of this.rows.values()) {
            if (record.owner === peer) continue
            if (record.seq <= since || (skipVia !== null && record.via === skipVia)) {
                left.add(record.owner)
                continue
            }
            const { seq: _s, via: _v, ...plain } = record
            rows.push(plain)
            owners.add(record.owner)
        }
        const macs: CatalogMac[] = []
        const whole: string[] = []
        for (const mac of this.macs.values()) {
            if (mac.id === peer) continue
            if (mac.seq > since || owners.has(mac.id)) {
                const { seq: _s, ...plain } = mac
                macs.push(plain)
                if (!left.has(mac.id)) whole.push(mac.id)
            }
        }
        return { macs, rows, whole }
    }

    /**
     * Takes what another Mac (`via`) sent. A Mac entry wins with a higher pulse; a row wins with a higher version, and a
     * row this store does not have is taken when it is newer than its owner's `purgedUpTo`. Rows at or below that are
     * ended ones and are dropped. A Mac's former ids are forgotten.
     */
    merge(batch: CatalogBatch, via: string | null, now: number): MergeResult {
        const result: MergeResult = { changed: false, rowsChanged: false, rose: [], unknown: [] }
        for (const mac of batch.macs) {
            if (mac.id === this.me.id || now - mac.answeredAt > HOST_CATALOG_FORGET_MAC_MS || mac.answeredAt - now > MAX_CLOCK_AHEAD_MS) continue
            // a copy of an id a Mac left, from before it left (a Mac still using that id answers later than that)
            if (mac.answeredAt <= (this.retired.get(mac.id) ?? 0)) continue
            const kept = this.macs.get(mac.id)
            if (!kept && this.macs.size >= MAX_MACS) continue
            if (kept && mac.pulse <= kept.pulse) continue
            if (!kept && !(batch.whole ?? []).includes(mac.id)) result.unknown.push(mac.id)
            // passed on by an app that does not know the field: not a word about it
            this.macs.set(mac.id, { ...mac, phoneUrl: mac.phoneUrl ?? kept?.phoneUrl, seq: this.bump() })
            result.rose.push(mac.id)
            result.changed = true
            if (kept) continue
            for (const former of mac.formerIds ?? []) {
                if (this.retire(former, mac.answeredAt)) result.rowsChanged = true
            }
        }
        const live = new Map<string, number>()
        for (const record of this.rows.values()) if (!('deleted' in record)) live.set(record.owner, (live.get(record.owner) ?? 0) + 1)
        for (const record of batch.rows) {
            const owner = this.macs.get(record.owner)
            if (record.owner === this.me.id || !owner || record.version <= owner.purgedUpTo) continue
            const k = key(record.owner, record.id)
            const kept = this.rows.get(k)
            if (kept && record.version <= kept.version) continue
            const wasLive = !!kept && !('deleted' in kept)
            const isLive = !('deleted' in record)
            if (isLive && !wasLive && (live.get(record.owner) ?? 0) >= MAX_LIVE_ROWS_PER_OWNER) continue
            if (isLive !== wasLive) live.set(record.owner, (live.get(record.owner) ?? 0) + (isLive ? 1 : -1))
            this.rows.set(k, { ...record, seq: this.bump(), via })
            result.changed = true
            result.rowsChanged = true
        }
        if (this.dropPurged()) result.rowsChanged = result.changed = true
        return result
    }

    /** Macs nobody has heard from in thirty days, with their rows. */
    forget(now: number): boolean {
        let changed = false
        for (const [id, at] of [...this.retired]) if (now - at > HOST_CATALOG_FORGET_MAC_MS) this.retired.delete(id)
        for (const mac of [...this.macs.values()]) {
            if (mac.id === this.me.id || now - mac.answeredAt <= HOST_CATALOG_FORGET_MAC_MS) continue
            this.forgetMac(mac.id)
            changed = true
        }
        return changed
    }

    /** A Mac left this id by `at` (its own clock): copies from until then are not taken again. True when rows went with it. */
    retire(id: string, at: number): boolean {
        if (id === this.me.id) return false
        this.retired.set(id, Math.max(this.retired.get(id) ?? 0, at))
        return (this.macs.get(id)?.answeredAt ?? 0) <= at && this.forgetMac(id)
    }

    /** Drops one Mac and its rows; it comes back (read whole) only if another Mac still passes it on. */
    forgetMac(id: string): boolean {
        if (id === this.me.id || !this.macs.delete(id)) return false
        for (const [k, record] of [...this.rows]) if (record.owner === id) this.rows.delete(k)
        return true
    }

    /** An app from before that mark answers there: it keeps a row it reads back without the mark at the version it had, so no newer row takes it away. */
    dropAgentsRun(owner: string): void {
        for (const record of this.rows.values()) if (record.owner === owner && !('deleted' in record)) delete record.agentsRun
    }

    private dropPurged(): boolean {
        let changed = false
        for (const [k, record] of [...this.rows]) {
            if (record.owner === this.me.id) continue
            const owner = this.macs.get(record.owner)
            if (owner && record.version <= owner.purgedUpTo) {
                this.rows.delete(k)
                changed = true
            }
        }
        return changed
    }

    toJSON(): CatalogStoreData {
        return { me: { ...this.me }, seq: this.seq, purgedAt: this.purgedAt, retired: Object.fromEntries(this.retired), macs: [...this.macs.values()], rows: [...this.rows.values()] }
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
    const purgedAt = isTime(data.purgedAt) ? data.purgedAt : 0
    const retired: Record<string, number> = {}
    if (data.retired && typeof data.retired === 'object') {
        for (const [id, at] of Object.entries(data.retired as Record<string, unknown>).slice(0, 256)) if (MAC_ID.test(id) && isTime(at)) retired[id] = at
    }
    return { me: { id: me.id, name: text(me.name, 64) || me.id.slice(0, 8) }, seq: data.seq, purgedAt, retired, macs, rows }
}

/** A batch another Mac sent, read field by field (rows that do not read are left out, not guessed). */
export function readCatalogBatch(value: unknown, mask?: (line: string) => string): CatalogBatch {
    const data = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const macs = Array.isArray(data.macs) ? data.macs.slice(0, MAX_MACS).map(readCatalogMac).filter((mac): mac is CatalogMac => !!mac) : []
    const rows = Array.isArray(data.rows)
        ? data.rows.slice(0, MAX_MACS * MAX_LIVE_ROWS_PER_OWNER).map((row) => readCatalogRecord(row, mask)).filter((row): row is CatalogRecord => !!row)
        : []
    const whole = Array.isArray(data.whole) ? data.whole.filter((id): id is string => typeof id === 'string' && MAC_ID.test(id)).slice(0, MAX_MACS) : []
    return { macs, rows, whole }
}
