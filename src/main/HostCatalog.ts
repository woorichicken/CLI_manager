import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { BOT_COPIES_FILE, BotCopies, type BotCopiesDeps } from './BotCopies'
import { maskSecretLines } from './maskSecrets'
import {
    HOST_CATALOG_ASKED_MS,
    HOST_CATALOG_FORWARD_STALE_MS,
    HOST_CATALOG_POLL_MS,
    HOST_CATALOG_RESTING_ASK_MS,
    HOST_CATALOG_RESTING_STALE_MS,
    cannotReachWords,
    hostListRows,
    hostUnreachable,
    readHostCatalogRows,
    type CatalogMac,
    type CatalogRecord,
    type HostCatalogCopy,
    type HostCatalogRow,
    type HostCatalogState,
    type HostReachView,
    type HostRefusal
} from '../shared/hostCatalog'
import type { RemoteTarget } from '../shared/remoteSession'
import type { GroupOwnLogins } from '../shared/macGroup'
import { askMark, BESIDE_KINDS, readSharedKinds, SHARED_KINDS, type SharedBeside, type SharedItem, type SharedKind } from '../shared/sharedWork'
import type { OwnerMac } from '../shared/sharedCrons'
import { CatalogStore, MAX_CLAIMED_COUNT, readCatalogBatch, readCatalogStoreData, type CatalogStoreData, type MergeResult } from './hostCatalogStore'
import type { HostSessionsHost } from './HostSessions'
import type { AppLook } from './stoppedMacs'
import { readHeldUpTo, readSharedBatch, readSharedItemsData, SharedItemStore, type HeldUpTo, type SharedBatch, type SharedItemsData } from './sharedItemStore'

/** A host on a build before slice 5 has no exchange: its list is read whole, as in slice 1, and not passed on. */
export const HOST_CATALOG_PATH = '/v1/sessions?scope=all&view=catalog'
export const HOST_CATALOG_EXCHANGE_PATH = '/v1/host-catalog'
const HOST_CATALOG_CLIENT = 'host-catalog'
const STORE_FILE = 'store.json'
/** Jobs, checklists, loops and requests change seldom; the session rows' file is written while any session prints. */
const ITEMS_FILE = 'shared-items.json'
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
    /** The address `macId` answered at: the entry can lead elsewhere since (`leadsTo`). Null: it never answered. */
    macTarget: string | null
    /** The host's counter in its last answer: what it is asked after next time. */
    since: number
    /** This Mac's counter when it last pushed to that host. */
    pushed: number
    /** The kinds of items its app reads (none before decision 0034), and what it last said it holds of Macs it does not reach. */
    kinds: readonly SharedKind[]
    checklistTags?: boolean
    checklistStars?: boolean
    holds: HeldUpTo
    /** The same for the deadlines of items; absent: its app does not pass those on. */
    dueHolds?: HeldUpTo
    /** Ask everything next time (its counter went back, another Mac answers there, or it brought a Mac new here). */
    needFull: boolean
    /** A host on an older build: its whole list, kept here only. */
    legacy: HostCatalogCopy | null
    readAt: number | null
    savedAt: number
    daemon: DaemonLook | 'unknown'
    refusal: HostRefusal | null
    daemonAt: number
    daemonOkAt: number | null
    catalog: 'ok' | 'down' | 'unknown'
    catalogAt: number
    /** What it knows of the group changes this (decision 0035); null: its app is from before it; undefined: no answer since this app started. */
    groupMark: string | null | undefined
    /** The Mac that answered here before `macId` did. */
    was: string | null
    /** That Mac, when it answered at the same address and nothing tells yet whether `macId` is the same one under a new id. */
    former: { id: string; name: string; sessions: ReadonlySet<string> } | null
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
    /** This Mac's own jobs, checklists, loops and inbox requests as another Mac keeps them (decision 0034). */
    ownItems?(): SharedItem[]
    ownBots?: BotCopiesDeps['ownBots']
    /** This Mac's name, as the others show it. */
    macName(): string
    /** How the app on a Mac that is known took an exchange. */
    onAppLook?(mac: { id: string; name: string }, look: AppLook): void
    /** The Macs the listed addresses are known to lead to. */
    onMacsListed?(ids: ReadonlySet<string>): void
    dismissed(target: string): string[]
    /** The person's group (decision 0035): whom decision 0034's things are shared with, and the mark this Mac gives with every answer. */
    group?: { shares(macId: string): boolean; members(): string[]; mark(): string } & BotCopiesDeps['group']
    /** Another Mac said this one is outside its group, or no longer is. */
    onOutside?(): void
    /** The hosts were asked: how each stands is as fresh as it gets. */
    onLooked?(): void
    hookMark?(id: string): unknown
    hooksSeen?(id: string, mark: unknown): void
    /** Where this Mac's phone page answers, '' while Phone is off (decision 0024's Mac order). */
    phoneUrl?(): string
    onChange(state: HostCatalogState): void
    /** A job, checklist, loop or request of some Mac changed here. */
    onItemsChange?(): void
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

/** The items' part of an exchange, both ways. An app from before decision 0034 neither sends nor reads it. */
interface SharedPart extends SharedBatch {
    checklistTags?: boolean
    checklistStars?: boolean
    /** What goes beside the items (`SharedBeside`: deadlines, questions marked read), asked for and counted apart. Absent: the sender does not know them. */
    dues?: SharedBatch & { holds: HeldUpTo }
    kinds: readonly SharedKind[]
    /** What the sender holds, for the owners it asks about: it wants what is newer. */
    holds: HeldUpTo
    /**
     * Macs whose things do not reach the reader any more (decision 0035): the sender and its group, when the reader is not
     * in it; else those that said so to the sender. What came of them goes, also what was passed on.
     */
    away: string[]
}

const AWAY_MAX = 64
const GROUP_MARK = /^[A-Za-z0-9_-]{1,32}$/

const readDues = (value: unknown): SharedPart['dues'] => {
    if (!value || typeof value !== 'object') return undefined
    return { holds: readHeldUpTo((value as { holds?: unknown }).holds), ...readSharedBatch(value, undefined, BESIDE_KINDS) }
}

function readSharedPart(value: unknown): SharedPart {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    return { checklistTags: raw.checklistTags === true, checklistStars: raw.checklistStars === true, dues: readDues(raw.dues), kinds: readSharedKinds(raw.kinds), holds: readHeldUpTo(raw.holds), ...readSharedBatch(raw, maskLine), away: Array.isArray(raw.away) ? raw.away.filter((id): id is string => typeof id === 'string' && MAC_ID.test(id)).slice(0, AWAY_MAX) : [] }
}

interface ExchangeAnswer {
    mac: { id: string; name: string }
    seq: number
    full: boolean
    /** The highest pulse the answering Mac knows of the asking one (a pulse it never gave: its counter went back). */
    yourPulse: number
    /** The push brought a Mac new to the answering one: push everything next time. */
    resend: boolean
    macs: CatalogMac[]
    rows: CatalogRecord[]
    whole: string[]
    shared: SharedPart
    /** Absent from an app from before decision 0035. */
    group?: { mark: string }
    hooks?: unknown
    /** For `BotCopies` to read (decision 0041). */
    bots?: unknown
    /** Its rows say whether subagents run; absent from 1.72.0 and before. */
    tellsAgents?: true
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
    private shared: SharedItemStore
    private dues: SharedItemStore
    readonly bots: BotCopies
    private timer: ReturnType<typeof setInterval> | null = null
    private ticking: Promise<void> | null = null
    private lastSent = ''
    private sent: HostCatalogState = { hosts: [] }
    private ownAt = 0
    private dirty = false
    private rowsDirty = false
    private itemsDirty = false
    private ownStale = false
    private readonly reading = new Map<string, Promise<void>>()
    private savedAt = 0
    private askedAt = 0
    private lookedAt = 0
    private exchangedAt = 0
    /** The last exchange already told the hosts this Mac rests. */
    private restingSent = false
    private lookingSince: number | null = null
    /** This Mac's clock when a Mac's pulse last went up here — the others' clocks never decide reachability. */
    private readonly riseAt = new Map<string, number>()
    /** By the Mac that said it: the Macs that share nothing with this one. */
    private readonly away = new Map<string, Set<string>>()
    /** Macs the last state sent showed as unreachable (by Mac id, when known). */
    private shownUnreachable = new Set<string>()

    constructor(private readonly deps: HostCatalogDeps) {
        this.store = this.freshStore()
        this.shared = new SharedItemStore(this.store)
        this.dues = new SharedItemStore(this.store, undefined, BESIDE_KINDS)
        this.bots = new BotCopies(deps, (value) => this.writeFile(BOT_COPIES_FILE, value))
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

    loadId(): void {
        const id = this.savedStore()?.me.id
        if (id) this.store = new CatalogStore({ me: { id, name: this.deps.macName() }, seq: 0, macs: [], rows: [] })
    }

    private savedStore(): CatalogStoreData | null {
        try {
            return readCatalogStoreData((JSON.parse(fs.readFileSync(path.join(this.deps.dir, STORE_FILE), 'utf8')) as Record<string, unknown>).store, maskLine)
        } catch {
            return null
        }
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
        this.bots.save()
    }

    /** What the store on disk says, before any host is asked. Slice 1's per-host copies are removed. */
    load(): void {
        const hosts = new Map(this.deps.hosts().map((host) => [host.hostId, host.target]))
        let names: string[] = []
        try {
            names = fs.readdirSync(this.deps.dir)
        } catch {
            names = []
        }
        for (const name of names) {
            // what an app that was killed left half written
            const isLeft = name.startsWith(`${BOT_COPIES_FILE}.`)
            if (isLeft || (name !== STORE_FILE && name !== ITEMS_FILE && name !== BOT_COPIES_FILE && name.endsWith('.json'))) removeQuietly(path.join(this.deps.dir, name))
        }
        try {
            const raw = JSON.parse(fs.readFileSync(path.join(this.deps.dir, STORE_FILE), 'utf8')) as Record<string, unknown>
            const data = readCatalogStoreData(raw.store, maskLine)
            if (data) {
                data.me.name = this.deps.macName()
                this.store = new CatalogStore(data, { restarted: true })
                const items = this.loadItems()
                this.shared = new SharedItemStore(this.store, items?.items)
                this.dues = new SharedItemStore(this.store, items?.dues, BESIDE_KINDS)
                this.itemsDirty = !items?.dues
            }
            const peers = raw.peers && typeof raw.peers === 'object' ? (raw.peers as Record<string, Record<string, unknown>>) : {}
            for (const [hostId, peer] of Object.entries(peers)) {
                if (!HOST_ID.test(hostId) || !hosts.has(hostId) || !peer || typeof peer !== 'object') continue
                const entry = this.entry(hostId)
                entry.macId = typeof peer.macId === 'string' && MAC_ID.test(peer.macId) ? peer.macId : null
                // an older app kept no address: the one it has now is where that Mac was last asked
                entry.macTarget = entry.macId === null ? null : typeof peer.target === 'string' ? peer.target : hosts.get(hostId)!
                entry.since = isCount(peer.since) ? peer.since : 0
                entry.pushed = isCount(peer.pushed) && peer.pushed <= this.store.seq ? peer.pushed : 0
                entry.was = typeof peer.was === 'string' && MAC_ID.test(peer.was) ? peer.was : null
            }
        } catch {
            // no store yet, or one that does not read: a new one starts
        }
        this.bots.load()
        this.emit()
    }

    /** Undefined when there is no such file: an older app, which removes it, wrote the store last. */
    private loadItems(): { items?: SharedItemsData; dues?: SharedItemsData } | undefined {
        try {
            const kept = JSON.parse(fs.readFileSync(path.join(this.deps.dir, ITEMS_FILE), 'utf8'))
            const items = readSharedItemsData(kept, maskLine)
            // an app that does not know the deadlines writes the file without them: they are asked for again
            return { items, dues: items && readSharedItemsData(kept.dues, undefined, BESIDE_KINDS) }
        } catch {
            return undefined
        }
    }

    /** HostSessions looked at the host's daemon. */
    noteDaemon(hostId: string, look: DaemonLook, refusal: HostRefusal | null = null): void {
        const entry = this.entry(hostId)
        entry.daemon = look
        entry.daemonAt = this.now()
        // a host that does not answer says nothing new about it
        if (look !== 'down') entry.refusal = look === 'unsupported' ? refusal : null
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

    /** A phone shows this Mac's list: its hosts are asked as if a window showed. */
    looked(): void {
        this.lookedAt = this.now()
    }

    private looking(now: number): boolean {
        return this.deps.visible() || now - Math.max(this.askedAt, this.lookedAt) < HOST_CATALOG_ASKED_MS
    }

    private async look(force: boolean): Promise<void> {
        const hosts = this.deps.hosts()
        this.forgetGone(new Set(hosts.map((host) => host.hostId)))
        this.deps.onMacsListed?.(new Set(hosts.map((host) => this.leadsTo(host)).filter((id) => id !== null)))
        const now = this.now()
        if (this.store.forget(now)) this.markDirty(true)
        const looking = force || this.looking(now)
        if (looking) {
            if (this.lookingSince === null) this.lookingSince = now
        } else {
            this.lookingSince = null
        }
        // nobody looks: say so once, then check in now and then, so the others do not take this Mac for gone
        if (looking || !this.restingSent || now < this.exchangedAt || now - this.exchangedAt >= HOST_CATALOG_RESTING_ASK_MS) {
            this.exchangedAt = now
            this.restingSent = !looking
            this.refreshOwn(now)
            await Promise.all(hosts.filter((host) => HOST_ID.test(host.hostId)).map((host) => this.readOnce(host, !looking)))
        }
        this.dropUnknownOwners()
        this.saveIfDue()
        this.emit()
        this.deps.onLooked?.()
    }

    /** A job, checklist, loop or request of this Mac changed: the next answer lists them again, however soon it comes. */
    ownChanged(): void {
        this.ownStale = true
    }

    /**
     * Reads one host now — after it took an edit, so its row is here before the next look. A read under way may have left
     * before the edit: it is waited for and another one made.
     */
    async readNow(hostId: string): Promise<boolean> {
        const host = this.deps.hosts().find((entry) => entry.hostId === hostId)
        if (!host || !HOST_ID.test(hostId)) return false
        await this.reading.get(hostId)
        await this.readOnce(host)
        this.saveIfDue()
        this.emit()
        return this.entries.get(hostId)?.catalog === 'ok'
    }

    private readOnce(host: HostSessionsHost, resting = false): Promise<void> {
        const running = this.reading.get(host.hostId)
        if (running) return running
        const read = this.read(host, resting).finally(() => this.reading.delete(host.hostId))
        this.reading.set(host.hostId, read)
        return read
    }

    /** Decision 0034's things go between this Mac and that one: neither has a group the other is not in. */
    inRange(macId: string): boolean {
        return macId === this.store.me.id || (this.ownGroupHas(macId) && !this.isAway(macId))
    }

    /**
     * A Mac speaks for itself. What another says of it counts only for a Mac this one has no entry for, and only while
     * this one is in no group: who its own members are is not for others to say.
     */
    private isAway(macId: string): boolean {
        if (this.away.get(macId)?.has(macId)) return true
        if (this.deps.group?.members().length || [...this.entries.values()].some((entry) => entry.macId === macId)) return false
        return [...this.away.values()].some((ids) => ids.has(macId))
    }

    private nothingShared(): SharedPart {
        return { kinds: [], holds: {}, owners: {}, items: [], away: [this.store.me.id, ...(this.deps.group?.members() ?? [])] }
    }

    /** Passed on: what a Mac said of itself and its group. What was itself passed on is not, or it would go round for good. */
    private awayHere(): string[] {
        return [...new Set([...this.away].flatMap(([from, ids]) => (ids.has(from) ? [...ids] : [])))].filter((id) => id !== this.store.me.id).slice(0, AWAY_MAX)
    }

    private ownGroupHas(macId: string): boolean {
        return this.deps.group?.shares(macId) ?? true
    }

    /** Who is in the group changed here: what is no longer shared goes at once. */
    rangeChanged(): void {
        this.dropUnknownOwners()
        this.deps.onItemsChange?.()
        this.saveIfDue()
    }

    private noteAway(from: string, ids: string[]): void {
        const before = this.away.get(from)
        if (ids.length === (before?.size ?? 0) && ids.every((id) => before?.has(id))) return
        if (ids.length && (before || this.away.size < AWAY_MAX)) this.away.set(from, new Set(ids))
        else this.away.delete(from)
        this.dropUnknownOwners()
        this.deps.onOutside?.()
        this.deps.onItemsChange?.()
    }

    /** Every Mac's items of one kind: this Mac's, then the others' as last received. */
    items<K extends SharedKind>(kind: K): Array<{ owner: string; ownerName: string; own: boolean; item: Extract<SharedItem, { kind: K }> }> {
        const macs = [this.store.me.id, ...this.store.macIds().filter((id) => id !== this.store.me.id && this.inRange(id))]
        return macs.flatMap((owner) => {
            const beside = kind === 'checklist-item' ? (this.dues.live(owner) as SharedBeside[]) : []
            const dues = new Map(beside.flatMap((entry) => (entry.kind === 'checklist-item-due' ? [[entry.id, entry.due] as const] : [])))
            const reads = new Map(beside.flatMap((entry) => (entry.kind === 'checklist-item-read' ? [[entry.id, entry.ask] as const] : [])))
            const isRead = (item: SharedItem): boolean => item.kind === 'checklist-item' && !!item.ask && reads.get(item.id) === askMark(item.ask)
            return this.shared.live(owner)
                .filter((item): item is Extract<SharedItem, { kind: K }> => item.kind === kind)
                .map((item) => ({ owner, ownerName: this.store.mac(owner)?.name ?? '', own: owner === this.store.me.id, item: dues.has(item.id) || isRead(item) ? { ...item, ...(dues.has(item.id) && { due: dues.get(item.id) }), ...(isRead(item) && { askRead: true as const }) } : item }))
        })
    }

    groupHostOf(macId: string) {
        const hosts = this.hostsOf(macId).filter(host => this.deps.group?.isAt?.(macId, host.target))
        return this.bestHost(hosts, this.views())
    }

    /** The Remote hosts entry that reaches a Mac — one that answers before one that does not — or null: known only through another. */
    hostOf(macId: string): { host: HostSessionsHost; reachable: boolean; older: boolean } | null {
        const known = this.bestHost(this.hostsOf(macId), this.views())
        if (known) return known
        // its address was changed and nobody answered there yet: what is meant for that Mac is not sent to whoever is there
        const moved = this.deps.hosts().find((host) => this.entries.get(host.hostId)?.macId === macId)
        return moved ? { host: moved, reachable: false, older: false } : null
    }

    /**
     * The destinations of the listed entries at which the Mac at `target` answers now, itself among them; `target` alone
     * while that Mac gives no id (an older app, its Control API off, no answer): an id it gave before may be another Mac's,
     * as an address can lead elsewhere since. Null before it was asked at that address.
     */
    namesOf(target: string): string[] | null {
        const hosts = this.deps.hosts()
        const host = hosts.find((entry) => entry.target === target)
        if (!host) return [target]
        const macAt = (at: HostSessionsHost): string | null => {
            const entry = this.entries.get(at.hostId)
            return entry?.catalog === 'ok' && !entry.legacy && entry.macTarget === at.target ? entry.macId : null
        }
        const macId = macAt(host)
        if (macId) return hosts.filter((entry) => macAt(entry) === macId).map((entry) => entry.target)
        const entry = this.entries.get(host.hostId)
        return !entry || entry.catalog === 'unknown' || (entry.catalog === 'ok' && !entry.legacy) ? null : [target]
    }

    /** Those destinations by the id each last gave, whether it answers now or not. */
    lastNamesOf(target: string): string[] {
        const macId = this.deps.hosts().some((host) => host.target === target) ? this.macRunning({ host: target }) : undefined
        return macId ? this.hostsOf(macId).map((host) => host.target) : [target]
    }

    /** Every Remote hosts entry that leads to a Mac: it can be listed under two names. */
    hostsOf(macId: string, hosts = this.deps.hosts()): HostSessionsHost[] {
        return hosts.filter((host) => this.leadsTo(host) === macId)
    }

    /** The Mac an entry leads to; null: nobody answered yet, or not since the person changed its address. */
    private leadsTo(host: Pick<HostSessionsHost, 'hostId' | 'target'>): string | null {
        const entry = this.entries.get(host.hostId)
        return entry && entry.macTarget === host.target ? entry.macId : null
    }

    /** The Mac a session runs on, by the id it gave itself: this one without `remote`. */
    macRunning(remote?: RemoteTarget): string | undefined {
        if (!remote) return this.store.me.id
        const host = this.deps.hosts().find((entry) => entry.target === remote.host)
        return (host && this.leadsTo(host)) ?? undefined
    }

    /** The Macs an entry here leads to, by the id each gave itself. */
    reached(): string[] {
        return [...new Set(this.deps.hosts().flatMap((host) => this.leadsTo(host) ?? []))].sort()
    }

    /** `destinations`: of the entries the person made. One that is not looked at here (off, or no CLI Manager there) leads nowhere known. */
    ownLogins(destinations: readonly string[]): GroupOwnLogins {
        const hosts = new Map(this.deps.hosts().map((host) => [host.target, host]))
        const looked = destinations.map((destination) => {
            const host = hosts.get(destination)
            const to = host ? this.leadsTo(host) : null
            return { to, hasAnswered: to !== null && this.entries.get(host!.hostId)?.groupMark !== undefined }
        })
        const to = [...new Set(looked.flatMap((entry) => entry.to ?? []))].sort()
        return { to, ...(looked.every((entry) => entry.hasAnswered) ? {} : { unsure: true as const }) }
    }

    /** What the Mac a session runs on says, while it answers: false once a look at it failed or an older app answers there, though its rows stay. Reads no settings. */
    agentsRun(sessionId: string): boolean {
        return this.sent.hosts.some((host) => {
            const id = this.leadsTo(host)
            const entry = this.entries.get(host.hostId)
            return id !== null && id !== this.store.me.id && entry?.catalog === 'ok' && !entry.legacy && !this.unreachable(entry)
                && this.store.liveRows(id).some((row) => row.id === sessionId && row.agentsRun)
        })
    }

    nameOf(macId: string): string | undefined {
        return this.displayName(macId, this.hostsOf(macId))
    }

    private displayName(macId: string, current: HostSessionsHost[]): string | undefined {
        return current[0]?.name ?? this.store.mac(macId)?.name
    }

    private views(): Map<string, HostReachView> {
        return new Map(this.state().hosts.map((view) => [view.hostId, view]))
    }

    private bestHost(hosts: HostSessionsHost[], views: Map<string, HostReachView>): { host: HostSessionsHost; reachable: boolean; older: boolean } | null {
        const found = hosts.map((host) => {
            const entry = this.entries.get(host.hostId)!
            return { host, reachable: views.get(host.hostId)?.unreachable !== true, older: !entry.kinds.length && entry.catalog === 'ok' }
        })
        return found.find((entry) => entry.reachable && !this.apiDown(entry.host.hostId)) ?? found.find((entry) => entry.reachable) ?? found[0] ?? null
    }

    /**
     * The other Macs listed here, each once however many entries lead to it. `current`: its app takes shared work
     * (decision 0034); null before its first answer since this app started.
     */
    listedMacs(): Array<{
        id: string | null; name: string; targets: string[]; host: HostSessionsHost; reachable: boolean; isFresh: boolean; current: boolean | null; apiOff: boolean
        /** For the group (decision 0035). */
        groupMark: string | null | undefined; was: string | null; asOf: number | null
    }> {
        const views = new Map(this.state().hosts.map((view) => [view.hostId, view]))
        const macs = new Map<string, ReturnType<HostCatalog['listedMacs']>[number]>()
        for (const host of this.deps.hosts()) {
            const known = this.entries.get(host.hostId)
            const id = this.leadsTo(host)
            // what it said was said by the Mac at the address before
            const entry = known?.macId && id === null ? undefined : known
            const answered = !!entry && entry.catalog !== 'unknown' && (entry.readAt !== null)
            const reachable = entry?.catalog === 'ok' && views.get(host.hostId)?.unreachable !== true
            // it answered one of the last looks: after a sleep, or with no window, an answer can be hours old
            const isFresh = reachable && this.now() - entry.catalogAt <= HOST_CATALOG_STALE_MS
            const key = id ?? `host:${host.target}`
            const apiAnswers = entry?.catalog === 'ok'
            const kept = macs.get(key)
            const current = answered ? entry.kinds.length > 0 : null
            const apiOff = entry?.catalog === 'down' && entry.daemon === 'ok'
            if (kept) {
                kept.targets.push(host.target)
                // what the entry that answers now says holds, over what another last said
                if ((!kept.reachable && reachable) || (!kept.isFresh && isFresh)) Object.assign(kept, { host, reachable, isFresh, current, apiOff: false, groupMark: entry.groupMark })
                kept.current ??= current
                kept.was ??= entry?.was ?? null
                kept.apiOff &&= !apiAnswers
                continue
            }
            macs.set(key, { id, name: (id && this.store.mac(id)?.name) || host.name, targets: [host.target], host, reachable, isFresh, current, apiOff,
                groupMark: entry?.groupMark, was: entry?.was ?? null, asOf: entry ? views.get(host.hostId)?.asOf ?? entry.readAt : null
            })
        }
        return [...macs.values()]
    }

    /** This Mac among the others. */
    get me(): { id: string; name: string } {
        return { ...this.store.me }
    }

    /**
     * Whose items `peer` is asked for, by what is held of them here: those of the Macs this one does not read itself — each
     * of those it reads sends its own. A peer that does not pass on every kind would leave a gap, so it is asked for no
     * other Mac's items.
     */
    private askedFor(peer: string | null, passesOn: boolean, asking: boolean, readsIt = (entry: HostEntry): boolean => entry.catalog === 'ok'): string[] {
        const readHere = new Set([...this.entries.values()].filter(readsIt).map((entry) => entry.macId))
        return this.store.macIds().filter((id) => id !== this.store.me.id && this.inRange(id) && (id === peer ? asking || !readHere.has(id) : passesOn && !readHere.has(id)))
    }

    private holdsFor(peer: string | null, peerKinds: readonly SharedKind[], asking: boolean, checklistTags = false, checklistStars = false): HeldUpTo {
        const passesOn = SHARED_KINDS.every((kind) => peerKinds.includes(kind))
        return Object.fromEntries(this.askedFor(peer, passesOn, asking).map((id) => [id, (checklistTags || checklistStars) && id === peer ? this.shared.heldForOwner(id, checklistTags, checklistStars) : this.shared.upTo(id)]))
    }

    /**
     * The deadlines newer here than `theirs`, and what is held here. `theirs` undefined: that app does not know them. A Mac
     * read here whose app does not say its own is asked about elsewhere: another may have heard them before it went back.
     */
    private duesFor(peer: string | null, theirs: HeldUpTo | undefined, asking: boolean): SharedPart['dues'] {
        const holds = Object.fromEntries(this.askedFor(peer, !!theirs, asking, (entry) => entry.catalog === 'ok' && !!entry.dueHolds).map((id) => [id, this.dues.upTo(id)]))
        return { holds, ...this.dues.newerThan(theirs ?? {}, BESIDE_KINDS) }
    }

    /** Whom the windows were last told cannot be asked now: their app does not answer, or their address was changed. */
    private toldNotAsked = ''

    private noteItems(): void {
        this.itemsDirty = this.dirty = true
        this.deps.onItemsChange?.()
    }

    /** The other Macs whose items may be here, and how each stands: a listed one, or one known through another. */
    otherMacs(): OwnerMac[] {
        const views = this.views()
        const hosts = this.deps.hosts()
        return this.store.macIds().filter((id) => id !== this.store.me.id && this.inRange(id)).map((id) => {
            const entries = hosts.filter((host) => this.entries.get(host.hostId)?.macId === id)
            const current = this.hostsOf(id, entries)
            // kept while its address leads to nobody known: what waits for that Mac is told once it answers there
            const direct = this.bestHost(current, views) ?? this.bestHost(entries, views)
            const view = direct ? views.get(direct.host.hostId) : views.get(`mac:${id}`)
            const appClosed = !!direct && this.apiDown(direct.host.hostId)
            return {
                id, name: this.store.mac(id)?.name ?? '', displayName: this.displayName(id, current),
                direct: !!direct, hostIds: entries.map((host) => host.hostId), older: direct?.older ?? false,
                reachable: !!view && !view.unreachable && !appClosed && (!direct || this.leadsTo(direct.host) === id),
                asOf: view?.asOf ?? (appClosed ? this.entries.get(direct!.host.hostId)!.readAt : null)
            }
        })
    }

    /** The ids a listed host's app has in its list, as it last said; null when it did not answer the last look, or not with all of them. */
    listedIds(hostId: string): ReadonlySet<string> | null {
        const rows = this.listedRows(hostId)
        return rows && new Set(rows.map(row => row.id))
    }

    sessionMacs(id: string): string[] {
        const macs = this.store.macIds().filter(mac => this.store.liveRows(mac).some(row => row.id === id))
        for (const entry of this.entries.values()) {
            if (entry.macId && entry.legacy?.sessions.some(row => row.id === id)) macs.push(entry.macId)
        }
        return macs
    }

    listedRows(hostId: string): readonly HostCatalogRow[] | null {
        const entry = this.entries.get(hostId)
        if (entry?.catalog !== 'ok' || this.now() - entry.catalogAt > HOST_CATALOG_STALE_MS) return null
        if (entry.legacy) return entry.legacy.sessions
        // its rows were dropped here (another entry for that Mac was removed, or a month without it) and are asked for again
        if (!entry.macId || entry.needFull || !this.store.mac(entry.macId)) return null
        return this.store.liveRows(entry.macId)
    }

    /** CLI Manager there did not answer the last look. Its terminals may still run in its daemon; its jobs and lists need the app. */
    private apiDown(hostId: string): boolean {
        const entry = this.entries.get(hostId)
        return entry?.catalog === 'down' && this.now() - entry.catalogAt <= HOST_CATALOG_STALE_MS
    }

    /** Kept on disk before anyone is told: a kill in between would leave the others a copy this Mac knows nothing of. */
    private refreshOwnItems(now: number): void {
        try {
            const items = this.deps.ownItems?.()
            if (!items) return
            const rows = items.map((item) => (item.kind === 'checklist-item' ? { ...item, due: undefined, askRead: undefined } : item))
            const dues = items.flatMap((item): SharedBeside[] => (item.kind !== 'checklist-item' ? [] : [
                ...(item.due ? [{ kind: 'checklist-item-due', id: item.id, due: item.due } as const] : []),
                ...(item.askRead && item.ask ? [{ kind: 'checklist-item-read', id: item.id, ask: askMark(item.ask) } as const] : [])
            ]))
            const changed = [this.shared.setOwn(rows, now), this.dues.setOwn(dues, now)]
            if (!changed.includes(true)) return
            this.noteItems()
            this.saveItems()
        } catch (error) {
            console.warn('[host-catalog] could not list or keep this Mac\'s jobs and checklists:', error)
        }
    }

    private takeItems(part: SharedPart, from: string, readItself: boolean): void {
        this.noteAway(from, part.away)
        const known = this.sharedOwners()
        for (const [store, sent] of [[this.shared, part], [this.dues, part.dues]] as const) {
            if (readItself && !part.kinds.length && store.forget(from)) this.noteItems()
            if (sent && store.take(sent, known, from)) this.noteItems()
        }
    }

    private sharedOwners(): Set<string> {
        return new Set(this.store.macIds().filter((id) => this.inRange(id)))
    }

    private dropUnknownOwners(): void {
        const known = new Set([this.store.me.id, ...this.sharedOwners()])
        for (const store of [this.shared, this.dues]) if (store.retain(known)) this.noteItems()
    }

    private refreshOwn(now: number, force = false): void {
        if (!force && !this.ownStale && now >= this.ownAt && now - this.ownAt < OWN_ROWS_MS) return
        this.ownAt = now
        this.ownStale = false
        if (this.deps.phoneUrl && this.store.setPhoneUrl(this.deps.phoneUrl(), now)) this.markDirty(false)
        let rows: HostCatalogRow[]
        try {
            rows = this.deps.ownRows()
        } catch (error) {
            console.warn('[host-catalog] could not list this Mac\'s sessions:', error)
            return
        }
        if (this.store.setOwn(rows, now)) this.markDirty(true)
        this.refreshOwnItems(now)
    }

    private markDirty(rows: boolean): void {
        this.dirty = true
        if (rows) this.rowsDirty = true
    }

    /** Of these Macs, whose rows were not here, only what changed came, from them or through another: each is asked for all of it. */
    private askWhole(macIds: string[]): void {
        for (const entry of this.entries.values()) if (entry.macId !== null && macIds.includes(entry.macId)) entry.needFull = true
    }

    private noteMerge(result: MergeResult, now: number): void {
        for (const id of result.rose) this.riseAt.set(id, now)
        if (result.changed) this.markDirty(result.rowsChanged)
    }

    /** Another Mac knows this one at a pulse it never gave: take a new id (the old one is forgotten everywhere). */
    private checkKnownPulse(known: number, now: number): void {
        if (known <= this.store.seq || known > MAX_CLAIMED_COUNT) return
        console.warn('[host-catalog] another Mac knows this Mac ahead of its own counter: taking a new id')
        this.store.renew(this.deps.newMacId?.() ?? randomUUID(), known, now)
        for (const entry of this.entries.values()) entry.pushed = 0
        this.refreshOwn(now, true)
        this.markDirty(true)
    }

    private async read(host: HostSessionsHost, resting = false): Promise<void> {
        const entry = this.entry(host.hostId)
        const failed = (): void => {
            entry.catalog = 'down'
            entry.catalogAt = this.now()
        }
        this.store.pulse(this.now(), false, resting)
        const pushedSeq = this.store.seq
        // whoever is at a changed address is asked as a Mac never seen: what was kept for the one before is not for it, nor that one's own rows, which it would pass back
        const macId = this.leadsTo(host)
        const isNew = macId === null
        const since = isNew || entry.needFull ? 0 : entry.since
        const push = this.store.delta(isNew ? 0 : entry.pushed, entry.macId)
        const yourPulse = macId ? this.store.mac(macId)?.pulse ?? 0 : 0
        // a Mac whose entry is refused here (its clock is a day ahead) is asked for no items: they could not be kept
        const refused = macId !== null && !this.store.mac(macId)
        const [kinds, held] = isNew ? [[], {}] : [entry.kinds, entry.holds]
        const shared: SharedPart = macId !== null && !this.ownGroupHas(macId) ? this.nothingShared() : { checklistTags: true, checklistStars: true, ...(refused ? {} : { dues: this.duesFor(macId, isNew ? undefined : entry.dueHolds, true) }), kinds: refused ? [] : SHARED_KINDS, holds: this.holdsFor(macId, kinds, true, entry.checklistTags, entry.checklistStars), ...this.shared.newerThan(held, kinds), away: this.awayHere() }
        const lists = { mac: { id: this.store.me.id, name: this.store.me.name }, since, yourPulse, resting, macs: push.macs, rows: push.rows, whole: push.whole, shared }
        const asked = this.withBots((bots) => bots.ask(macId, host, lists))
        const body = Buffer.from(JSON.stringify({ ...lists, ...asked }))
        let answer: { status: number; body: Buffer }
        try {
            answer = await this.deps.call(host, { method: 'POST', path: HOST_CATALOG_EXCHANGE_PATH, body }, HOST_CATALOG_CLIENT)
        } catch (error) {
            failed()
            if (macId) this.deps.onAppLook?.({ id: macId, name: host.name }, (error as { appStopped?: boolean } | null)?.appStopped ? 'stopped' : 'unknown')
            return
        }
        if (macId) this.deps.onAppLook?.({ id: macId, name: host.name }, 'answers')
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
        if (parsed.mac.id === this.store.me.id) {
            // a Mac that answers with this Mac's own id: one of the two copied the other's userData
            this.checkKnownPulse(this.store.seq + 1, now)
            failed()
            return
        }
        this.checkKnownPulse(Math.max(parsed.yourPulse, parsed.shared.holds[this.store.me.id] ?? 0, parsed.shared.dues?.holds[this.store.me.id] ?? 0), now)
        let changedMac = false
        const sameAddress = entry.macTarget === host.target
        if (!sameAddress) entry.former = null
        if (entry.macId !== null && entry.macId !== parsed.mac.id) {
            const before = this.store.mac(entry.macId)
            entry.former = sameAddress && before ? { id: before.id, name: before.name, sessions: new Set(this.store.liveRows(before.id).map((row) => row.id)) } : null
            // another Mac at that address (a lost store there, or the entry now points elsewhere): start over both ways
            this.forgetUnlisted(entry.macId, host)
            entry.was = entry.macId
            changedMac = true
        }
        const firstAnswer = entry.macId === null
        entry.macId = parsed.mac.id
        entry.macTarget = host.target
        const result = this.store.merge({ macs: parsed.macs, rows: parsed.rows, whole: parsed.whole }, parsed.mac.id, now)
        this.noteMerge(result, now)
        if (!parsed.tellsAgents) this.store.dropAgentsRun(parsed.mac.id)
        const mac = this.store.mac(parsed.mac.id)
        // the same Mac under a new id: it says nothing of the old one, which the other Macs would pass on for a month. Its
        // name and address do not tell: the address can lead to another Mac of that name by now, while this one sleeps. A
        // session of the old one does, and that may come only with a later answer
        const former = entry.former
        if (former && mac?.name === former.name && this.store.liveRows(mac.id).some((row) => former.sessions.has(row.id))) {
            entry.former = null
            if (this.store.retire(former.id, mac.answeredAt)) this.markDirty(true)
        }
        entry.kinds = parsed.shared.kinds
        entry.checklistTags = parsed.shared.checklistTags
        entry.checklistStars = parsed.shared.checklistStars
        entry.holds = parsed.shared.holds
        entry.dueHolds = parsed.shared.dues?.holds
        entry.groupMark = parsed.group?.mark ?? null
        this.takeItems(parsed.shared, parsed.mac.id, true)
        this.withBots((bots) => bots.take(host, parsed!.mac, asked?.bots, parsed!.bots))
        // a Mac new here came with its changed rows only, or its counter went back: ask everything next time
        this.askWhole(result.unknown)
        // turned on while this one was away: what came back starts at `since`, not at the beginning
        const askedLess = entry.needFull && since > 0
        entry.needFull = askedLess || changedMac || parsed.seq < since || result.unknown.length > 0
        entry.since = parsed.seq
        entry.pushed = changedMac || parsed.resend ? 0 : firstAnswer ? pushedSeq : Math.max(entry.pushed, pushedSeq)
        entry.legacy = null
        entry.readAt = now
        entry.catalog = 'ok'
        entry.catalogAt = now
        this.dirty = true
        if (entry.macId !== macId) this.deps.onAppLook?.({ id: entry.macId, name: host.name }, 'answers')
        if (this.deps.group?.isAt?.(entry.macId, host.target)) this.deps.hooksSeen?.(entry.macId, parsed.hooks)
    }

    /** The Mac an entry led to until another one answered there. One that another entry still leads to is not gone. */
    private forgetUnlisted(macId: string, host: HostSessionsHost): void {
        const isListed = this.deps.hosts().some((other) => other.hostId !== host.hostId && this.leadsTo(other) === macId)
        if (!isListed && this.store.forgetMac(macId)) this.markDirty(true)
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
        if (entry.macId !== null && this.leadsTo(host) === null) {
            // it does not say who it is, but the Mac known here answered at another address
            this.forgetUnlisted(entry.macId, host)
            Object.assign(entry, { macId: null, macTarget: null, since: 0, pushed: 0, kinds: [], holds: {}, dueHolds: undefined, needFull: false, was: entry.macId, former: null } satisfies Partial<HostEntry>)
        }
        entry.groupMark = null
        entry.legacy = { readAt: now, sessions: rows }
        entry.readAt = now
        entry.catalog = 'ok'
        entry.catalogAt = now
        if (entry.macId && this.deps.group?.isAt?.(entry.macId, host.target)) this.deps.hooksSeen?.(entry.macId, undefined)
    }

    /**
     * Another Mac's exchange (`POST /v1/host-catalog`): what changed here since its `since` goes back, then what it
     * pushed is taken. Its own rows and what came from it are not sent back.
     */
    answer(body: unknown): ExchangeAnswer {
        const raw = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
        const from = raw.mac && typeof raw.mac === 'object' ? (raw.mac as Record<string, unknown>).id : undefined
        const now = this.now()
        // a resting Mac checking in does not make this one look
        if (raw.resting !== true) this.askedAt = now
        const idBefore = this.store.me.id
        if (typeof from === 'string' && from === this.store.me.id) this.checkKnownPulse(this.store.seq + 1, now)
        if (isCount(raw.yourPulse)) this.checkKnownPulse(raw.yourPulse, now)
        const theirs = readSharedPart(raw.shared)
        this.checkKnownPulse(Math.max(theirs.holds[this.store.me.id] ?? 0, theirs.dues?.holds[this.store.me.id] ?? 0), now)
        const renewed = this.store.me.id !== idBefore
        const peer = typeof from === 'string' && MAC_ID.test(from) && from !== this.store.me.id ? from : null
        this.refreshOwn(now)
        this.store.pulse(now, false, !this.looking(now))
        const since = isCount(raw.since) ? raw.since : 0
        const full = since === 0 || since > this.store.seq
        const out = this.store.delta(full ? 0 : since, peer)
        // an asker that does not know this Mac's id yet holds nothing of it
        // a caller that gives no id of its own is in no group
        const member = this.ownGroupHas(peer ?? '')
        const items = this.shared.newerThan(member ? { [this.store.me.id]: 0, ...theirs.holds } : {}, theirs.kinds)
        let shows = false
        // a new id here: what the asker pushed under the old one is taken again, whole
        let resend = renewed
        if (peer) {
            const result = this.store.merge(readCatalogBatch(raw, maskLine), peer, now)
            this.noteMerge(result, now)
            this.takeItems(theirs, peer, false)
            resend ||= result.unknown.length > 0
            this.askWhole(result.unknown)
            // only pulses moved: the windows see nothing new unless a Mac shown unreachable answered again
            shows = result.rowsChanged || result.rose.some((id) => this.shownUnreachable.has(id))
        }
        this.saveIfDue()
        if (shows) this.emit()
        const yourPulse = peer ? this.store.mac(peer)?.pulse ?? 0 : 0
        const shared: SharedPart = member ? { checklistTags: true, checklistStars: true, ...(theirs.dues && { dues: this.duesFor(peer, { [this.store.me.id]: 0, ...theirs.dues.holds }, false) }), kinds: SHARED_KINDS, holds: this.holdsFor(peer, theirs.kinds, false, theirs.checklistTags, theirs.checklistStars), ...items, away: this.awayHere() } : this.nothingShared()
        const group = this.deps.group ? { group: { mark: this.deps.group.mark() } } : {}
        const hooks = peer && this.deps.hookMark ? { hooks: this.deps.hookMark(peer) } : {}
        const lists = { mac: { id: this.store.me.id, name: this.store.me.name }, seq: this.store.seq, full, yourPulse, resend, macs: out.macs, rows: out.rows, whole: out.whole ?? [], shared, tellsAgents: true as const, ...group, ...hooks }
        return { ...lists, ...this.withBots((bots) => bots.answer(raw.bots, peer, this.store.me.id, lists)) }
    }

    /** The copies come along in this exchange: whatever goes wrong with them, it goes on without. */
    private withBots<T>(step: (bots: BotCopies) => T): T | undefined {
        try {
            return step(this.bots)
        } catch (error) {
            console.warn('[host-catalog] went on without the notes of bots:', error)
            return undefined
        }
    }

    private saveIfDue(): void {
        this.withBots((bots) => bots.tidy())
        if (!this.dirty) return
        const now = this.now()
        if (!this.rowsDirty && !this.itemsDirty && now >= this.savedAt && now - this.savedAt < HOST_CATALOG_SAVE_MS) return
        this.save()
    }

    private save(): void {
        const peers: Record<string, { macId: string | null; since: number; pushed: number; was?: string; target?: string }> = {}
        for (const [hostId, entry] of this.entries) peers[hostId] = { macId: entry.macId, since: entry.needFull ? 0 : entry.since, pushed: entry.pushed, ...(entry.was ? { was: entry.was } : {}), ...(entry.macTarget !== null ? { target: entry.macTarget } : {}) }
        try {
            this.saveItems()
            this.writeFile(STORE_FILE, { store: this.store.toJSON(), peers })
            this.dirty = false
            this.rowsDirty = false
            this.savedAt = this.now()
        } catch (error) {
            console.warn('[host-catalog] could not keep the store:', error)
        }
    }

    private saveItems(): void {
        if (!this.itemsDirty) return
        this.writeFile(ITEMS_FILE, { ...this.shared.toJSON(), dues: this.dues })
        this.itemsDirty = false
    }

    private writeFile(name: string, value: unknown): void {
        fs.mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 })
        fs.chmodSync(this.deps.dir, 0o700)
        const file = path.join(this.deps.dir, name)
        const temp = `${file}.${process.pid}.tmp`
        fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 })
        fs.chmodSync(temp, 0o600)
        fs.renameSync(temp, file)
    }

    private forgetGone(hostIds: Set<string>): void {
        for (const hostId of [...this.entries.keys()]) {
            if (hostIds.has(hostId)) continue
            const macId = this.entries.get(hostId)!.macId
            this.entries.delete(hostId)
            if (macId) this.away.delete(macId)
            if (macId && this.store.forgetMac(macId)) this.markDirty(true)
            this.dirty = true
        }
    }

    private entry(hostId: string): HostEntry {
        let entry = this.entries.get(hostId)
        if (!entry) {
            entry = {
                macId: null, macTarget: null, since: 0, pushed: 0, kinds: [], holds: {}, needFull: false, legacy: null, readAt: null, savedAt: 0,
                daemon: 'unknown', refusal: null, daemonAt: 0, daemonOkAt: null, catalog: 'unknown', catalogAt: 0,
                groupMark: undefined, was: null, former: null
            }
            this.entries.set(hostId, entry)
        }
        return entry
    }

    state(): HostCatalogState {
        const sessions = this.deps.sessionsHere()
        const here = new Set(sessions.map((session) => session.id))
        const now = this.now()
        const answeredAt = (macId: string | null): number | null => {
            const mac = macId ? this.store.mac(macId) : undefined
            return mac && mac.pulse > 0 ? Math.min(mac.answeredAt, now) : null
        }
        const listed = new Set<string>()
        const hosts: HostReachView[] = this.deps.hosts().filter((host) => HOST_ID.test(host.hostId)).map((host) => {
            const entry = this.entries.get(host.hostId)
            if (entry?.macId) listed.add(entry.macId)
            const unreachable = entry ? this.unreachable(entry) : false
            const times = [entry?.daemonOkAt ?? null, entry?.readAt ?? null, answeredAt(entry?.macId ?? null)].filter((at): at is number => at !== null)
            const rows = entry?.legacy?.sessions ?? (entry?.macId ? this.store.liveRows(entry.macId) : [])
            const phoneUrl = entry?.macId ? this.store.mac(entry.macId)?.phoneUrl : undefined
            return {
                hostId: host.hostId,
                target: host.target,
                name: host.name,
                unreachable,
                asOf: unreachable && times.length ? Math.max(...times) : null,
                ...hostListRows(rows, here, this.deps.dismissed(host.target)),
                refusal: entry?.refusal ?? null,
                ...(phoneUrl !== undefined ? { phoneUrl } : {}),
                sessionIds: sessions.filter((session) => session.remote?.host === host.target && session.remote.via === 'daemon').map((session) => session.id)
            }
        })
        const passedOn: HostReachView[] = []
        for (const macId of this.store.macIds()) {
            if (macId === this.store.me.id || listed.has(macId)) continue
            const mac = this.store.mac(macId)!
            const stale = mac.resting ? HOST_CATALOG_RESTING_STALE_MS : HOST_CATALOG_FORWARD_STALE_MS
            const unreachable = this.lookingSince !== null && now - Math.max(this.riseAt.get(macId) ?? 0, this.lookingSince) > stale
            passedOn.push({
                hostId: `mac:${macId}`,
                target: '',
                name: mac.name,
                passedOn: true,
                unreachable,
                asOf: unreachable ? answeredAt(macId) : null,
                ...hostListRows(this.store.liveRows(macId), here),
                sessionIds: [],
                refusal: null,
                ...(mac.phoneUrl !== undefined ? { phoneUrl: mac.phoneUrl } : {})
            })
        }
        passedOn.sort((a, b) => a.name.localeCompare(b.name))
        for (const id of [...this.riseAt.keys()]) if (!this.store.mac(id)) this.riseAt.delete(id)
        return { hosts: [...hosts, ...passedOn] }
    }

    /** A verdict older than a few looks (no window asking the API, a daemon look stuck) says nothing any more. */
    private unreachable(entry: HostEntry): boolean {
        const fresh = <T extends string>(value: T | 'unknown', at: number): T | 'unknown' =>
            this.now() - at > HOST_CATALOG_STALE_MS ? 'unknown' : value
        return hostUnreachable(fresh(entry.daemon, entry.daemonAt), fresh(entry.catalog, entry.catalogAt))
    }

    /** Why typing into this session in its host's daemon must wait (decision 0030), or null while that host answers. Reads no settings. */
    inputRefusal(remote: RemoteTarget | undefined): string | null {
        if (remote?.via !== 'daemon') return null
        const host = this.sent.hosts.find((h) => h.target === remote.host)
        const entry = host && this.entries.get(host.hostId)
        if (!entry || !this.unreachable(entry)) return null
        return `${cannotReachWords(host.name, host.asOf)}. The session runs there; this Mac shows its last screen, read only — try again once ${host.name} answers.`
    }

    /** Sends the state when it differs from the last sent (sessions here or dismissals may have changed too). */
    emit(): void {
        const state = this.state()
        const moved = state.hosts.filter((host) => this.entries.get(host.hostId)?.macId && this.leadsTo(host) === null).map((host) => `${host.hostId} moved`)
        const notAsked = [...[...this.entries.keys()].filter((hostId) => this.apiDown(hostId)), ...moved].join()
        if (notAsked !== this.toldNotAsked) {
            this.toldNotAsked = notAsked
            this.deps.onItemsChange?.()
        }
        const text = JSON.stringify(state)
        if (text === this.lastSent) return
        this.lastSent = text
        this.sent = state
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
    const group = raw.group && typeof raw.group === 'object' ? (raw.group as Record<string, unknown>) : null
    const name = typeof mac.name === 'string' ? mac.name.slice(0, 64) : mac.id.slice(0, 8)
    return {
        mac: { id: mac.id, name },
        seq: raw.seq,
        full: raw.full === true,
        yourPulse: isCount(raw.yourPulse) ? raw.yourPulse : 0,
        resend: raw.resend === true,
        macs: batch.macs,
        rows: batch.rows,
        whole: batch.whole ?? [],
        shared: readSharedPart(raw.shared),
        bots: raw.bots,
        hooks: raw.hooks,
        ...(raw.tellsAgents === true ? { tellsAgents: true as const } : {}),
        ...(typeof group?.mark === 'string' && GROUP_MARK.test(group.mark) ? { group: { mark: group.mark } } : {})
    }
}
