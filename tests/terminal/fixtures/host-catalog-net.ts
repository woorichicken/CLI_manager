import fs from 'fs'
import os from 'os'
import path from 'path'
import { readHostCatalogRows, type HostCatalogRow, type HostCatalogState } from '../../../src/shared/hostCatalog'
import { HostCatalog, type HostCatalogRequest } from '../../../src/main/HostCatalog'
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

export interface SimMac {
    name: string
    catalog: OldOrNew
    rows: HostCatalogRow[]
    hosts: HostSessionsHost[]
    down: boolean
    /** This Mac's clock minus the net's (a Mac whose clock is wrong). */
    clockOffset: number
    sent: HostCatalogState[]
    dir: string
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

    constructor(private readonly kind: 'new' | 'old' = 'new', private readonly oldModule?: { HostCatalog: new (deps: unknown) => OldOrNew }) {}

    add(name: string, options: { rows?: HostCatalogRow[]; clockOffset?: number; visible?: boolean } = {}): SimMac {
        const dir = path.join(this.root, name)
        const mac: SimMac = { name, catalog: null as unknown as OldOrNew, rows: options.rows ?? [], hosts: [], down: false, clockOffset: options.clockOffset ?? 0, sent: [], dir }
        const visible = options.visible ?? true
        const common = {
            dir,
            hosts: () => mac.hosts,
            visible: () => visible,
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
            mac.catalog = new HostCatalog({
                ...common,
                call: async (host, request) => this.call(host, request),
                ownRows: () => mac.rows,
                macName: () => name,
                newMacId: () => `mac-${name}`
            })
        }
        this.macs.set(name, mac)
        return mac
    }

    /** `from` lists `to` as a Remote host that runs CLI Manager. */
    link(from: string, to: string): void {
        this.macs.get(from)!.hosts.push({ target: to, hostId: `h-${to}`, name: to })
    }

    private target(host: HostSessionsHost): SimMac {
        const mac = this.macs.get(host.target)
        if (!mac) throw new Error(`no Mac ${host.target}`)
        if (mac.down) throw new Error(`ssh: connect to host ${host.target}: Operation timed out`)
        return mac
    }

    private async call(host: HostSessionsHost, request: HostCatalogRequest): Promise<{ status: number; body: Buffer }> {
        this.stats.requests += 1
        this.stats.bytesUp += request.body?.length ?? 0
        const mac = this.target(host)
        if (request.method === 'GET') {
            // slice 1's path: the whole list
            const body = Buffer.from(JSON.stringify(mac.rows))
            this.stats.bytesDown += body.length
            return { status: 200, body }
        }
        if (!mac.catalog.answer) return { status: 404, body: Buffer.from('{}') }
        const body = Buffer.from(JSON.stringify(mac.catalog.answer(JSON.parse(request.body!.toString('utf8')))))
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

    /** One 10 s round: every Mac that is up looks once (and the daemon look of each host it lists reports as it stands). */
    async round(stepMs = 10_000): Promise<void> {
        this.now += stepMs
        for (const mac of this.macs.values()) {
            if (mac.down) continue
            for (const host of mac.hosts) mac.catalog.noteDaemon(host.hostId, this.macs.get(host.target)!.down ? 'down' : 'ok')
            await mac.catalog.tick()
        }
    }

    view(viewer: string, of: string): HostCatalogState['hosts'][number] | undefined {
        return this.macs.get(viewer)!.catalog.state().hosts.find((host) => host.name === of)
    }

    resetStats(): void {
        this.stats = { requests: 0, bytesUp: 0, bytesDown: 0 }
        for (const mac of this.macs.values()) mac.sent.length = 0
    }

    close(): void {
        fs.rmSync(this.root, { recursive: true, force: true })
    }
}
