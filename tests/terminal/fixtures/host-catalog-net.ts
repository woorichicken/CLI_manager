import fs from 'fs'
import os from 'os'
import path from 'path'
import { readHostCatalogRows, type HostCatalogRow, type HostCatalogState } from '../../../src/shared/hostCatalog'
import { HostCatalog, type HostCatalogDeps, type HostCatalogRequest } from '../../../src/main/HostCatalog'
import { readSharedItem, type SharedItem } from '../../../src/shared/sharedWork'
import type { HostSessionsHost } from '../../../src/main/HostSessions'

/**
 * Macs in one process for decision 0030's catalog (T800, T802): each Mac is a real `HostCatalog`, a call to another Mac
 * goes through JSON both ways as over ssh, and every call and byte is counted. `kind: 'old'` drives slice 1's
 * `HostCatalog` (each Mac reads each host's whole list) from another checkout, for the before numbers.
 */

export const BASE_TIME = Date.UTC(2026, 11, 22, 3, 0, 0)

export function sessionRows(mac: string, count: number, stamp = 0): HostCatalogRow[] {
    return readHostCatalogRows(Array.from({ length: count }, (_, i) => ({
        id: `${mac}-s${String(i).padStart(4, '0')}`,
        name: `${mac} session ${i} — a name of usual length`,
        workspaceName: 'proj-' + (i % 7),
        sessionFolder: i % 3 === 0 ? 'Team' : null,
        role: i % 5 === 0 ? 'work' : null,
        tags: i % 4 === 0 ? ['night', 'batch'] : [],
        openedBy: null,
        from: null,
        state: i % 9 === 0 ? 'busy' : 'idle',
        awaitingInput: false,
        lastLine: `step ${stamp} of session ${i}: reading src/main/HostCatalog.ts and the test it fails`,
        lastOutputAt: BASE_TIME - i * 1000,
        bot: null
    })))
}

const REV = '0123456789abcdef'

/** Jobs, a checklist and its items as another Mac keeps them, of about the size the real Macs' are (decision 0034). */
export function sharedItems(mac: string, counts: { crons: number; items: number }, stamp = 0): SharedItem[] {
    const jobs = Array.from({ length: counts.crons }, (_, i) => ({
        kind: 'cron', id: `${mac}-job-${i}`, rev: REV, name: `${mac} job ${i} of the morning round`, enabled: true, schedule: '0 8 * * 1-5', mode: 'new',
        runs: 'claude', folder: 'project-folder', prompt: `run ${stamp} `.padEnd(280, 'read the list and write what changed since yesterday '), createdBy: 'clim',
        nextRunAt: BASE_TIME + 3_600_000, lastRun: { at: BASE_TIME, status: 'started', trigger: 'scheduled', sessionId: `${mac}-s0001`, note: null }
    }))
    const list = counts.items ? [{ kind: 'checklist', id: `${mac}-list`, rev: REV, title: `${mac} plan`, project: 'proj', createdAt: BASE_TIME, createdBy: 'clim' }] : []
    const lines = Array.from({ length: counts.items }, (_, i) => ({
        kind: 'checklist-item', id: `${mac}-item-${i}`, rev: REV, checklistId: `${mac}-list`, n: i + 1, status: i % 2 ? 'done' : 'planned', doneAt: i % 2 ? BASE_TIME : undefined,
        text: `item ${i} — a line of usual length that says what is to be done and where it is seen`
    }))
    return [...jobs, ...list, ...lines].map((raw) => readSharedItem(raw)).filter((item): item is SharedItem => !!item)
}

/** The fields an app from before decision 0034 neither sends nor reads. */
const withoutItems = (message: Record<string, unknown>): Record<string, unknown> => {
    const { shared: _s, ...rest } = message
    return rest
}

export interface SimMac {
    name: string
    catalog: OldOrNew
    rows: HostCatalogRow[]
    /** Its jobs, checklists, loops and requests. */
    items: SharedItem[]
    /** It runs an app from before decision 0034. */
    before34: boolean
    /** The app it runs instead of this one: `HostCatalog` bundled from another checkout. */
    source?: typeof HostCatalog
    hosts: HostSessionsHost[]
    down: boolean
    /** Its app is closed while its terminal daemon runs on: the daemon looks answer, the API does not. */
    appClosed?: boolean
    /** What this Mac told its windows about jobs and lists, counted. */
    itemsTold: number
    /** This Mac's clock minus the net's (a Mac whose clock is wrong). */
    clockOffset: number
    sent: HostCatalogState[]
    dir: string
    /** A window of it shows. */
    visible: boolean
    /** How many times it started with a new id (its store lost). */
    generation: number
}

/** The calls both `HostCatalog`s make. */
interface OldOrNew {
    tick(force?: boolean): Promise<void>
    retry(): Promise<void>
    state(): HostCatalogState
    noteDaemon(hostId: string, look: 'ok' | 'down' | 'unsupported'): void
    load(): void
    answer?(body: unknown): unknown
    macId?: string
}

export interface NetStats {
    requests: number
    bytesUp: number
    bytesDown: number
}

export class CatalogNet {
    now = BASE_TIME
    readonly macs = new Map<string, SimMac>()
    stats: NetStats = { requests: 0, bytesUp: 0, bytesDown: 0 }
    readonly root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-catalog-net-'))

    /** More of what a Mac's app gives its `HostCatalog` (the group of decision 0035). */
    extras: (mac: SimMac) => Partial<HostCatalogDeps> = () => ({})

    constructor(private readonly kind: 'new' | 'old' = 'new', private readonly oldModule?: { HostCatalog: new (deps: unknown) => OldOrNew }) {}

    add(name: string, options: { rows?: HostCatalogRow[]; items?: SharedItem[]; before34?: boolean; source?: typeof HostCatalog; clockOffset?: number; visible?: boolean } = {}): SimMac {
        const dir = path.join(this.root, name)
        const mac: SimMac = {
            name, catalog: null as unknown as OldOrNew, itemsTold: 0, rows: options.rows ?? [], items: options.items ?? [], before34: options.before34 ?? false, source: options.source, hosts: [], down: false,
            clockOffset: options.clockOffset ?? 0, sent: [], dir, visible: options.visible ?? true, generation: 0
        }
        this.macs.set(name, mac)
        this.start(mac)
        return mac
    }

    /** Starts (or starts again) a Mac's HostCatalog on its folder — as the app does at launch. */
    start(mac: SimMac): void {
        const name = mac.name
        const common = {
            dir: mac.dir,
            hosts: () => mac.hosts,
            visible: () => mac.visible,
            sessionsHere: () => [],
            dismissed: () => [],
            onChange: (state: HostCatalogState) => mac.sent.push(state),
            now: () => this.now + mac.clockOffset
        }
        if (this.kind === 'old') {
            mac.catalog = new this.oldModule!.HostCatalog({
                ...common,
                call: async (host: HostSessionsHost) => this.callOld(host)
            })
        } else {
            mac.catalog = new (mac.source ?? HostCatalog)({
                ...common,
                call: async (host, request) => this.exchange(mac, host, request),
                ownRows: () => mac.rows,
                ownItems: () => (mac.before34 ? [] : mac.items),
                onItemsChange: () => void (mac.itemsTold += 1),
                macName: () => name,
                newMacId: () => `mac-${name.padEnd(4, 'x')}${mac.generation++ ? `-g${mac.generation}` : ''}`,
                ...this.extras(mac)
            })
            mac.catalog.load()
        }
    }

    /** The app quits; the next start reads its folder (pass `lose` to start with no store, `restore` to put back an old one). */
    restart(name: string, options: { lose?: boolean; restore?: string } = {}): void {
        const mac = this.macs.get(name)!
        ;(mac.catalog as unknown as { stop(): void }).stop?.()
        const file = path.join(mac.dir, 'store.json')
        if (options.lose) fs.rmSync(file, { force: true })
        if (options.restore !== undefined) {
            fs.mkdirSync(mac.dir, { recursive: true, mode: 0o700 })
            fs.writeFileSync(file, options.restore, { mode: 0o600 })
        }
        this.start(mac)
    }

    /** What its store file says now (to restore later). */
    snapshot(name: string): string {
        return fs.readFileSync(path.join(this.macs.get(name)!.dir, 'store.json'), 'utf8')
    }

    /** `from` lists `to` as a Remote host that runs CLI Manager. */
    link(from: string, to: string): void {
        this.macs.get(from)!.hosts.push({ target: to, hostId: `h-${to}`, name: to })
    }

    private target(host: HostSessionsHost): SimMac {
        const mac = this.macs.get(host.target)
        if (!mac) throw new Error(`no Mac ${host.target}`)
        if (mac.appClosed) throw new Error('channel 0: open failed: connect failed: Connection refused')
        if (mac.down) throw new Error(`ssh: connect to host ${host.target}: Operation timed out`)
        return mac
    }

    /** What the last exchanges carried, newest last. */
    readonly wire: Array<{ from: string; to: string; asked: Record<string, any>; answered: Record<string, any> }> = []

    /** One call between two Macs; a test puts its own in its place to hang or cut one. */
    async exchange(from: SimMac, host: HostSessionsHost, request: HostCatalogRequest): Promise<{ status: number; body: Buffer }> {
        this.stats.requests += 1
        const mac = this.target(host)
        if (request.method === 'GET') {
            // slice 1's path: the whole list
            const body = Buffer.from(JSON.stringify(mac.rows))
            this.stats.bytesDown += body.length
            return { status: 200, body }
        }
        if (!mac.catalog.answer) return { status: 404, body: Buffer.from('{}') }
        let asked = JSON.parse(request.body!.toString('utf8')) as Record<string, unknown>
        if (from.before34) asked = withoutItems(asked)
        this.stats.bytesUp += from.before34 ? Buffer.byteLength(JSON.stringify(asked)) : request.body!.length
        let answered = JSON.parse(JSON.stringify(mac.catalog.answer(mac.before34 ? withoutItems(asked) : asked))) as Record<string, unknown>
        if (mac.before34) answered = withoutItems(answered)
        this.wire.push({ from: from.name, to: mac.name, asked, answered })
        const body = Buffer.from(JSON.stringify(answered))
        this.stats.bytesDown += body.length
        return { status: 200, body }
    }

    private async callOld(host: HostSessionsHost): Promise<{ status: number; body: Buffer }> {
        this.stats.requests += 1
        const mac = this.target(host)
        const body = Buffer.from(JSON.stringify(mac.rows))
        this.stats.bytesDown += body.length
        return { status: 200, body }
    }

    /** The Mac an entry leads to; a net with other names than the Macs' own puts its own in its place. */
    macOf(target: string): SimMac | undefined {
        return this.macs.get(target)
    }

    /** One 10 s round: every Mac that is up looks once (and the daemon look of each host it lists reports as it stands). */
    async round(stepMs = 10_000): Promise<void> {
        this.now += stepMs
        for (const mac of this.macs.values()) {
            if (mac.down || mac.appClosed) continue
            for (const host of mac.hosts) mac.catalog.noteDaemon(host.hostId, this.macOf(host.target)?.down !== false ? 'down' : 'ok')
            await mac.catalog.tick()
        }
    }

    view(viewer: string, of: string): HostCatalogState['hosts'][number] | undefined {
        return this.macs.get(viewer)!.catalog.state().hosts.find((host) => host.name === of)
    }

    resetStats(): void {
        this.stats = { requests: 0, bytesUp: 0, bytesDown: 0 }
        this.wire.length = 0
        for (const mac of this.macs.values()) mac.sent.length = 0
    }

    close(): void {
        fs.rmSync(this.root, { recursive: true, force: true })
    }
}
