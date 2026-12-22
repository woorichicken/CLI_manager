import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { maskSecretLines } from './maskSecrets'
import {
    HOST_CATALOG_ASKED_MS,
    HOST_CATALOG_FORWARD_STALE_MS,
    HOST_CATALOG_POLL_MS,
    cannotReachWords,
    catalogOnlyRows,
    hostUnreachable,
    readHostCatalogRows,
    type CatalogMac,
    type CatalogRecord,
    type HostCatalogCopy,
    type HostCatalogRow,
    type HostCatalogState,
    type HostReachView
} from '../shared/hostCatalog'
import { CatalogStore, readCatalogBatch, readCatalogStoreData, type MergeResult } from './hostCatalogStore'
import type { HostSessionsHost } from './HostSessions'

/** A host on a build before slice 5 has no exchange: its list is read whole, as in slice 1, and not passed on. */
export const HOST_CATALOG_PATH = '/v1/sessions?scope=all&view=catalog'
export const HOST_CATALOG_EXCHANGE_PATH = '/v1/host-catalog'
const HOST_CATALOG_CLIENT = 'host-catalog'
const STORE_FILE = 'store.json'
/** An unchanged list (only pulses moved) is written again only this often — enough for «as of» after a restart. */
const HOST_CATALOG_SAVE_MS = 60_000
/** This Mac's own rows are listed again at most this often (an answer and a look close together share one listing). */
const OWN_ROWS_MS = 2_000
const HOST_ID = /^[A-Za-z0-9_-]{1,64}$/
const MAC_ID = /^[A-Za-z0-9-]{1,64}$/

export type DaemonLook = 'ok' | 'down' | 'unsupported'

interface HostEntry {
    /** The Mac at that address, once it answered an exchange. */
    macId: string | null
    /** The host's counter in its last answer: what it is asked after next time. */
    since: number
    /** This Mac's counter when it last pushed to that host. */
    pushed: number
    /** Ask everything next time (its counter went back, or this Mac is behind its dropped «gone» marks). */
    needFull: boolean
    /** A host on an older build: its whole list, kept here only. */
    legacy: HostCatalogCopy | null
    readAt: number | null
    savedAt: number
    daemon: DaemonLook | 'unknown'
    daemonAt: number
    daemonOkAt: number | null
    catalog: 'ok' | 'down' | 'unknown'
    catalogAt: number
}

/** A session here, as far as this class needs it. */
export interface HostCatalogSessionHere {
    id: string
    remote?: { host: string; via?: string }
}

export interface HostCatalogRequest {
    method: 'GET' | 'POST'
    path: string
    body?: Buffer
}

export interface HostCatalogDeps {
    dir: string
    hosts(): HostSessionsHost[]
    call(host: HostSessionsHost, request: HostCatalogRequest, client: string): Promise<{ status: number; body: Buffer }>
    /** A window shows: only then (or while another Mac asks) are the hosts asked (decision 0030). */
    visible(): boolean
    sessionsHere(): HostCatalogSessionHere[]
    /** This Mac's own sessions as another Mac keeps them (the Control API's `catalog` view). */
    ownRows(): HostCatalogRow[]
    /** This Mac's name, as the others show it. */
    macName(): string
    dismissed(target: string): string[]
    onChange(state: HostCatalogState): void
    pollMs?: number
    now?: () => number
    newMacId?: () => string
}

/** Three looks: a verdict is kept through two that did not run (window hidden, a slow ssh). */
const HOST_CATALOG_STALE_MS = 3 * HOST_CATALOG_POLL_MS + 5_000

function removeQuietly(file: string): void {
    try {
        fs.rmSync(file, { force: true })
    } catch (error) {
        console.warn('[host-catalog] could not remove', file, error)
    }
}

const maskLine = (line: string): string => maskSecretLines([line], { joinLines: false }).lines[0] ?? ''

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

interface ExchangeAnswer {
    mac: { id: string; name: string }
    seq: number
    full: boolean
    macs: CatalogMac[]
    rows: CatalogRecord[]
}

/**
 * Every Mac's sessions as this Mac knows them (decision 0030): its own rows versioned by its own counter, the others'
 * rows as received — from the hosts it asks and from the Macs that ask it — merged by version and passed on (slice 5),
 * kept in `<dir>/store.json` (0600, folder 0700); and how each Mac stands, so one that stopped answering still shows
 * its sessions, as of its last answer.
 */
export class HostCatalog {
    private readonly entries = new Map<string, HostEntry>()
    private store: CatalogStore
    private timer: ReturnType<typeof setInterval> | null = null
    private ticking: Promise<void> | null = null
    private lastSent = ''
    private ownAt = 0
    private dirty = false
    private rowsDirty = false
    private savedAt = 0
    private askedAt = 0
    private lookingSince: number | null = null
    /** This Mac's clock when a Mac's pulse last went up here — the others' clocks never decide reachability. */
    private readonly riseAt = new Map<string, number>()
    /** Macs the last state sent showed as unreachable (by Mac id, when known). */
    private shownUnreachable = new Set<string>()

    constructor(private readonly deps: HostCatalogDeps) {
        this.store = this.freshStore()
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    private freshStore(): CatalogStore {
        const id = this.deps.newMacId?.() ?? randomUUID()
        return new CatalogStore({ me: { id, name: this.deps.macName() }, seq: 0, macs: [], rows: [] })
    }

    /** This Mac's id among the Macs (kept in the store). */
    get macId(): string {
        return this.store.me.id
    }

    start(): void {
        if (this.timer) return
        this.load()
        this.timer = setInterval(() => void this.tick(), this.deps.pollMs ?? HOST_CATALOG_POLL_MS)
        void this.tick()
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
        if (this.dirty) this.save()
    }

    /** What the store on disk says, before any host is asked. Slice 1's per-host copies are removed. */
    load(): void {
        const hosts = new Set(this.deps.hosts().map((host) => host.hostId))
        let names: string[] = []
        try {
            names = fs.readdirSync(this.deps.dir)
        } catch {
            names = []
        }
        for (const name of names) {
            if (name !== STORE_FILE && name.endsWith('.json')) removeQuietly(path.join(this.deps.dir, name))
        }
        try {
            const raw = JSON.parse(fs.readFileSync(path.join(this.deps.dir, STORE_FILE), 'utf8')) as Record<string, unknown>
            const data = readCatalogStoreData(raw.store, maskLine)
            if (data) {
                data.me.name = this.deps.macName()
                this.store = new CatalogStore(data, { restarted: true })
            }
            const peers = raw.peers && typeof raw.peers === 'object' ? (raw.peers as Record<string, Record<string, unknown>>) : {}
            for (const [hostId, peer] of Object.entries(peers)) {
                if (!HOST_ID.test(hostId) || !hosts.has(hostId) || !peer || typeof peer !== 'object') continue
                const entry = this.entry(hostId)
                entry.macId = typeof peer.macId === 'string' && MAC_ID.test(peer.macId) ? peer.macId : null
                entry.since = isCount(peer.since) ? peer.since : 0
                entry.pushed = isCount(peer.pushed) && peer.pushed <= this.store.seq ? peer.pushed : 0
            }
        } catch {
            // no store yet, or one that does not read: a new one starts
        }
        this.emit()
    }

    /** HostSessions looked at the host's daemon. */
    noteDaemon(hostId: string, look: DaemonLook): void {
        const entry = this.entry(hostId)
        entry.daemon = look
        entry.daemonAt = this.now()
        if (look === 'ok') entry.daemonOkAt = entry.daemonAt
        this.emit()
    }

    /** Ask every host now, a window showing or not (Retry) — after a look under way, which may predate the press. */
    async retry(): Promise<void> {
        if (this.ticking) await this.ticking
        await this.tick(true)
    }

    tick(force = false): Promise<void> {
        if (this.ticking) return this.ticking
        this.ticking = this.look(force).catch((error) => console.warn('[host-catalog] look failed:', error)).finally(() => {
            this.ticking = null
        })
        return this.ticking
    }

    private looking(now: number): boolean {
        return this.deps.visible() || now - this.askedAt < HOST_CATALOG_ASKED_MS
    }

    private async look(force: boolean): Promise<void> {
        const hosts = this.deps.hosts()
        this.forgetGone(new Set(hosts.map((host) => host.hostId)))
        const now = this.now()
        if (this.store.forget(now)) this.markDirty(true)
        if (force || this.looking(now)) {
            if (this.lookingSince === null) this.lookingSince = now
            this.refreshOwn(now)
            await Promise.all(hosts.filter((host) => HOST_ID.test(host.hostId)).map((host) => this.read(host)))
        } else {
            this.lookingSince = null
        }
        this.saveIfDue()
        this.emit()
    }

    private refreshOwn(now: number): void {
        if (now - this.ownAt < OWN_ROWS_MS) return
        this.ownAt = now
        let rows: HostCatalogRow[]
        try {
            rows = this.deps.ownRows()
        } catch (error) {
            console.warn('[host-catalog] could not list this Mac\'s sessions:', error)
            return
        }
        if (this.store.setOwn(rows, now)) this.markDirty(true)
    }

    private markDirty(rows: boolean): void {
        this.dirty = true
        if (rows) this.rowsDirty = true
    }

    private noteMerge(result: MergeResult, now: number): void {
        for (const id of result.rose) this.riseAt.set(id, now)
        if (result.changed) this.markDirty(result.rowsChanged)
    }

    private async read(host: HostSessionsHost): Promise<void> {
        const entry = this.entry(host.hostId)
        const failed = (): void => {
            entry.catalog = 'down'
            entry.catalogAt = this.now()
        }
        this.store.pulse(this.now())
        const pushedSeq = this.store.seq
        const since = entry.needFull ? 0 : entry.since
        const push = this.store.delta(entry.pushed, entry.macId)
        const body = Buffer.from(JSON.stringify({ mac: { id: this.store.me.id, name: this.store.me.name }, since, macs: push.macs, rows: push.rows }))
        let answer: { status: number; body: Buffer }
        try {
            answer = await this.deps.call(host, { method: 'POST', path: HOST_CATALOG_EXCHANGE_PATH, body }, HOST_CATALOG_CLIENT)
        } catch {
            failed()
            return
        }
        if (answer.status === 404) return this.readLegacy(host, entry)
        if (answer.status !== 200) {
            failed()
            return
        }
        let parsed: ExchangeAnswer | null
        try {
            parsed = readExchangeAnswer(JSON.parse(answer.body.toString('utf8')))
        } catch {
            parsed = null
        }
        if (!parsed) {
            failed()
            return
        }
        // removed from Remote hosts while asked: nothing of it is kept
        if (this.entries.get(host.hostId) !== entry) return
        const now = this.now()
        if (entry.macId !== parsed.mac.id) {
            // another Mac at that address (or the first answer): start over with it
            entry.macId = parsed.mac.id
            entry.pushed = 0
        }
        const result = this.store.merge({ macs: parsed.macs, rows: parsed.rows }, parsed.mac.id, now, { full: parsed.full })
        this.noteMerge(result, now)
        entry.needFull = result.behind.length > 0 || parsed.seq < since
        entry.since = parsed.seq
        entry.pushed = Math.max(entry.pushed, pushedSeq)
        entry.legacy = null
        entry.readAt = now
        entry.catalog = 'ok'
        entry.catalogAt = now
        this.dirty = true
    }

    private async readLegacy(host: HostSessionsHost, entry: HostEntry): Promise<void> {
        const failed = (): void => {
            entry.catalog = 'down'
            entry.catalogAt = this.now()
        }
        let answer: { status: number; body: Buffer }
        try {
            answer = await this.deps.call(host, { method: 'GET', path: HOST_CATALOG_PATH }, HOST_CATALOG_CLIENT)
        } catch {
            failed()
            return
        }
        if (answer.status !== 200) return failed()
        let rows: HostCatalogRow[]
        try {
            rows = readHostCatalogRows(JSON.parse(answer.body.toString('utf8')), maskLine)
        } catch {
            return failed()
        }
        if (this.entries.get(host.hostId) !== entry) return
        const now = this.now()
        entry.legacy = { readAt: now, sessions: rows }
        entry.readAt = now
        entry.catalog = 'ok'
        entry.catalogAt = now
    }

    /**
     * Another Mac's exchange (`POST /v1/host-catalog`): what changed here since its `since` goes back, then what it
     * pushed is taken. Its own rows and what came from it are not sent back.
     */
    answer(body: unknown): ExchangeAnswer {
        const raw = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
        const from = raw.mac && typeof raw.mac === 'object' ? (raw.mac as Record<string, unknown>).id : undefined
        const peer = typeof from === 'string' && MAC_ID.test(from) && from !== this.store.me.id ? from : null
        const now = this.now()
        this.askedAt = now
        this.refreshOwn(now)
        this.store.pulse(now)
        const since = isCount(raw.since) ? raw.since : 0
        const full = since === 0 || since > this.store.seq
        const out = this.store.delta(full ? 0 : since, peer)
        let shows = false
        if (peer) {
            const result = this.store.merge(readCatalogBatch(raw, maskLine), peer, now)
            this.noteMerge(result, now)
            // only pulses moved: the windows see nothing new unless a Mac shown unreachable answered again
            shows = result.rowsChanged || result.rose.some((id) => this.shownUnreachable.has(id))
        }
        this.saveIfDue()
        if (shows) this.emit()
        return { mac: { id: this.store.me.id, name: this.store.me.name }, seq: this.store.seq, full, macs: out.macs, rows: out.rows }
    }

    private saveIfDue(): void {
        if (!this.dirty) return
        const now = this.now()
        if (!this.rowsDirty && now - this.savedAt < HOST_CATALOG_SAVE_MS) return
        this.save()
    }

    private save(): void {
        const peers: Record<string, { macId: string | null; since: number; pushed: number }> = {}
        for (const [hostId, entry] of this.entries) peers[hostId] = { macId: entry.macId, since: entry.since, pushed: entry.pushed }
        try {
            fs.mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 })
            fs.chmodSync(this.deps.dir, 0o700)
            const file = path.join(this.deps.dir, STORE_FILE)
            const temp = `${file}.${process.pid}.tmp`
            fs.writeFileSync(temp, JSON.stringify({ store: this.store.toJSON(), peers }), { mode: 0o600 })
            fs.chmodSync(temp, 0o600)
            fs.renameSync(temp, file)
            this.dirty = false
            this.rowsDirty = false
            this.savedAt = this.now()
        } catch (error) {
            console.warn('[host-catalog] could not keep the store:', error)
        }
    }

    private forgetGone(hostIds: Set<string>): void {
        for (const hostId of [...this.entries.keys()]) {
            if (hostIds.has(hostId)) continue
            const macId = this.entries.get(hostId)!.macId
            this.entries.delete(hostId)
            if (macId && this.store.forgetMac(macId)) this.markDirty(true)
            this.dirty = true
        }
    }

    private entry(hostId: string): HostEntry {
        let entry = this.entries.get(hostId)
        if (!entry) {
            entry = {
                macId: null, since: 0, pushed: 0, needFull: false, legacy: null, readAt: null, savedAt: 0,
                daemon: 'unknown', daemonAt: 0, daemonOkAt: null, catalog: 'unknown', catalogAt: 0
            }
            this.entries.set(hostId, entry)
        }
        return entry
    }

    state(): HostCatalogState {
        const sessions = this.deps.sessionsHere()
        const here = new Set(sessions.map((session) => session.id))
        const now = this.now()
        // a verdict older than a few looks (no window asking the API, a daemon look stuck) says nothing any more
        const fresh = <T extends string>(value: T | 'unknown', at: number): T | 'unknown' =>
            now - at > HOST_CATALOG_STALE_MS ? 'unknown' : value
        const answeredAt = (macId: string | null): number | null => {
            const mac = macId ? this.store.mac(macId) : undefined
            return mac && mac.pulse > 0 ? Math.min(mac.answeredAt, now) : null
        }
        const listed = new Set<string>()
        const hosts: HostReachView[] = this.deps.hosts().filter((host) => HOST_ID.test(host.hostId)).map((host) => {
            const entry = this.entries.get(host.hostId)
            if (entry?.macId) listed.add(entry.macId)
            const unreachable = entry ? hostUnreachable(fresh(entry.daemon, entry.daemonAt), fresh(entry.catalog, entry.catalogAt)) : false
            const times = [entry?.daemonOkAt ?? null, entry?.readAt ?? null, answeredAt(entry?.macId ?? null)].filter((at): at is number => at !== null)
            const rows = entry?.legacy?.sessions ?? (entry?.macId ? this.store.liveRows(entry.macId) : [])
            return {
                hostId: host.hostId,
                target: host.target,
                name: host.name,
                unreachable,
                asOf: unreachable && times.length ? Math.max(...times) : null,
                rows: catalogOnlyRows({ readAt: 0, sessions: rows }, here, this.deps.dismissed(host.target)),
                sessionIds: sessions.filter((session) => session.remote?.host === host.target && session.remote.via === 'daemon').map((session) => session.id)
            }
        })
        const passedOn: HostReachView[] = []
        for (const macId of this.store.macIds()) {
            if (macId === this.store.me.id || listed.has(macId)) continue
            const mac = this.store.mac(macId)!
            const unreachable = this.lookingSince !== null &&
                now - Math.max(this.riseAt.get(macId) ?? 0, this.lookingSince) > HOST_CATALOG_FORWARD_STALE_MS
            passedOn.push({
                hostId: `mac:${macId}`,
                target: '',
                name: mac.name,
                passedOn: true,
                unreachable,
                asOf: unreachable ? answeredAt(macId) : null,
                rows: catalogOnlyRows({ readAt: 0, sessions: this.store.liveRows(macId) }, here),
                sessionIds: []
            })
        }
        passedOn.sort((a, b) => a.name.localeCompare(b.name))
        return { hosts: [...hosts, ...passedOn] }
    }

    /** Why typing into a session on this host must wait (decision 0030), or null while it answers. */
    inputRefusal(target: string, sessionId: string): string | null {
        if (!target) return null
        const host = this.state().hosts.find((h) => h.target === target)
        if (!host?.unreachable || !host.sessionIds.includes(sessionId)) return null
        return `${cannotReachWords(host.name, host.asOf)}. The session runs there; this Mac shows its last screen, read only — try again once ${host.name} answers.`
    }

    /** Sends the state when it differs from the last sent (sessions here or dismissals may have changed too). */
    emit(): void {
        const state = this.state()
        const text = JSON.stringify(state)
        if (text === this.lastSent) return
        this.lastSent = text
        this.shownUnreachable = new Set(state.hosts.filter((host) => host.unreachable).map((host) =>
            host.hostId.startsWith('mac:') ? host.hostId.slice(4) : this.entries.get(host.hostId)?.macId ?? host.hostId))
        this.deps.onChange(state)
    }
}

/** A host's exchange answer, or null when it is not one. */
function readExchangeAnswer(value: unknown): ExchangeAnswer | null {
    if (!value || typeof value !== 'object') return null
    const raw = value as Record<string, unknown>
    const mac = raw.mac && typeof raw.mac === 'object' ? (raw.mac as Record<string, unknown>) : null
    if (!mac || typeof mac.id !== 'string' || !MAC_ID.test(mac.id) || !isCount(raw.seq)) return null
    const batch = readCatalogBatch(raw, maskLine)
    const name = typeof mac.name === 'string' ? mac.name.slice(0, 64) : mac.id.slice(0, 8)
    return { mac: { id: mac.id, name }, seq: raw.seq, full: raw.full === true, macs: batch.macs, rows: batch.rows }
}
