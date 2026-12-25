import type { GroupInfo, GroupTold, MacGroupView } from '../../../src/shared/macGroup'
import { readGroupTold } from '../../../src/shared/macGroup'
import type { SharedItem } from '../../../src/shared/sharedWork'
import { HostCatalog } from '../../../src/main/HostCatalog'
import { MacGroup } from '../../../src/main/group/MacGroup'
import type { NoticeStore } from '../../../src/main/NoticeStore'
import { CatalogNet, sharedItems, type SimMac } from './host-catalog-net'

/** One Mac of the net: its catalog, its config.json and the group over both. */
export interface GroupSimMac {
    sim: SimMac
    config: Map<string, unknown>
    group: MacGroup
    /** Written there over ssh while its app was closed. */
    waiting: string[]
    /** Its app is from before decision 0035. */
    build: typeof MacGroup
    before35: boolean
    /** Other names of the same Mac here, by host id. */
    names: Array<{ hostId: string; name: string }>
    machine: string
    notices?: NoticeStore
}

/** Macs in one process with the real `HostCatalog` and `MacGroup`: exchange, `GET /v1/group` and the told file are JSON both ways. */
export class GroupNet {
    readonly net = new CatalogNet()
    readonly macs = new Map<string, GroupSimMac>()
    /** `GET /v1/group` calls and told files, counted. */
    asks = 0
    tells: Array<{ from: string; to: string }> = []
    private made = 0
    /** The next told files are lost on the way. */
    cutTells = false
    /** A told file is on its way until this is settled. */
    tellHeld: Promise<void> | null = null

    constructor() {
        this.net.extras = (sim) => {
            const mac = (): GroupSimMac | undefined => this.macs.get(sim.name)
            return {
                group: { shares: (id) => mac()?.group.shares(id) ?? true, members: () => mac()?.group.members() ?? [], mark: () => mac()?.group.mark() ?? 'none' },
                onOutside: () => mac()?.notices?.dropCopiesFrom((id) => !this.catalog(sim.name).inRange(id)),
                onLooked: () => void 0
            }
        }
        const exchange = this.net.exchange.bind(this.net)
        this.net.exchange = async (from, host, request) => {
            const to = this.macs.get(host.target)
            const old = to?.before35 || this.macs.get(from.name)?.before35
            if (old && request.body) {
                const asked = JSON.parse(request.body.toString('utf8')) as { shared?: { away?: unknown } }
                if (asked.shared) delete asked.shared.away
                request = { ...request, body: Buffer.from(JSON.stringify(asked)) }
            }
            const answer = await exchange(from, host, request)
            if (!old) return answer
            const body = JSON.parse(answer.body.toString('utf8')) as { group?: unknown; shared?: { away?: unknown } }
            // such an app neither says nor reads these
            delete body.group
            if (body.shared) delete body.shared.away
            return { ...answer, body: Buffer.from(JSON.stringify(body)) }
        }
    }

    catalog(name: string): HostCatalog {
        return this.net.macs.get(name)!.catalog as unknown as HostCatalog
    }

    /** `build`: another version's own code, to have Macs of two versions in one group. */
    add(name: string, options: { items?: SharedItem[]; before35?: boolean; build?: { MacGroup: typeof MacGroup; HostCatalog: typeof HostCatalog } } = {}): GroupSimMac {
        const sim = this.net.add(name, { source: options.build?.HostCatalog, items: options.items ?? sharedItems(name, { crons: 1, items: 0 }) })
        const config = new Map<string, unknown>()
        const mac: GroupSimMac = { sim, config, group: null as unknown as MacGroup, waiting: [], before35: options.before35 ?? false, build: options.build?.MacGroup ?? MacGroup, names: [], machine: `machine-${name}` }
        this.macs.set(name, mac)
        this.startGroup(name)
        return mac
    }

    /** `from` has Remote hosts entries for `to`: one, or more under other names. */
    link(from: string, to: string, ...more: string[]): void {
        this.net.link(from, to)
        const mac = this.macs.get(from)!
        mac.names.push({ hostId: `h-${to}`, name: to }, ...more.map((name, index) => ({ hostId: `h-${to}-${index + 2}`, name })))
    }

    linkAll(...names: string[]): void {
        for (const from of names) for (const to of names) if (from !== to) this.link(from, to)
    }

    private startGroup(name: string): void {
        const mac = this.macs.get(name)!
        const up = (target: string): GroupSimMac => {
            const there = this.macs.get(target)!
            if (there.sim.down) throw new Error('ssh: connect to host port 22: Operation timed out')
            return there
        }
        mac.group = new mac.build({
            store: { get: (key) => structuredClone(mac.config.get(key)), set: (key, value) => void mac.config.set(key, structuredClone(value)) },
            me: () => this.catalog(name).me,
            reached: () => this.catalog(name).reached(),
            machine: () => mac.machine,
            macs: () => this.catalog(name).listedMacs().map((entry) => {
                const own = mac.names.filter((known) => known.hostId.startsWith(`h-${entry.host.target}`))
                return {
                    id: entry.id, name: own[0]?.name ?? entry.name, host: entry.host, hostIds: own.map((known) => known.hostId), entries: own.map((known) => ({ hostId: known.hostId, destination: entry.host.target })), otherNames: own.slice(1).map((known) => known.name),
                    reachable: entry.reachable, appClosed: entry.apiOff, asOf: entry.asOf, mark: entry.groupMark, was: entry.was
                }
            }),
            ask: async (host): Promise<unknown> => {
                this.asks += 1
                const there = up(host.target)
                if (there.sim.appClosed || there.before35) throw new Error('HTTP 404')
                return JSON.parse(JSON.stringify(there.group.info() satisfies GroupInfo))
            },
            tell: async (host, told: GroupTold) => {
                const there = up(host.target)
                this.tells.push({ from: name, to: host.target })
                if (this.tellHeld) await this.tellHeld
                if (this.cutTells) throw new Error('Connection closed by remote host')
                there.waiting.push(JSON.stringify(told))
            },
            drop: (entries, macIds) => {
                mac.notices?.dropCopiesFrom((id) => macIds.includes(id))
                mac.names = mac.names.filter((known) => !entries.some((entry) => entry.hostId === known.hostId))
                mac.sim.hosts = mac.sim.hosts.filter((host) => mac.names.some((known) => known.hostId === host.hostId))
            },
            onRange: () => {
                this.catalog(name).rangeChanged()
                mac.notices?.dropCopiesFrom((id) => !this.catalog(name).inRange(id))
            },
            onChange: () => undefined,
            now: () => this.net.now,
            newGroupId: () => `group-of-${name}${this.made++ ? `-${this.made}` : ''}`
        })
    }

    /** The app quits and starts again on what it kept. */
    async restart(name: string, options: { lose?: boolean } = {}): Promise<void> {
        await this.macs.get(name)!.group.look()
        this.net.restart(name, options)
        this.startGroup(name)
    }

    /** One 10 s round: the exchanges, then the group's own look, then what was written there is read. */
    async round(times = 1): Promise<void> {
        for (let i = 0; i < times; i++) {
            await this.net.round()
            for (const mac of this.macs.values()) if (!mac.sim.down && !mac.sim.appClosed && !mac.before35) await mac.group.look()
            this.readTold()
        }
    }

    readTold(): void {
        for (const mac of this.macs.values()) {
            if (mac.sim.down || mac.sim.appClosed || mac.before35) continue
            for (const text of mac.waiting.splice(0)) {
                const told = readGroupTold(JSON.parse(text))
                if (told) mac.group.take(told)
            }
        }
    }

    view(name: string): MacGroupView {
        return this.macs.get(name)!.group.view()
    }

    id(name: string): string {
        return this.catalog(name).me.id
    }

    /** The names in a Mac's group, sorted; null: none. */
    members(name: string): string[] | null {
        const group = this.macs.get(name)!.group.group
        return group && group.rows.filter((row) => !row.removed).map((row) => row.name).sort()
    }

    async confirm(name: string, ...others: string[]): Promise<{ ok: boolean; message?: string }> {
        return this.macs.get(name)!.group.confirm(others.map((other) => this.id(other)))
    }

    /** Whose jobs a Mac shows. */
    shown(name: string): string[] {
        return this.catalog(name).items('cron').map((entry) => entry.ownerName).sort()
    }

    close(): void {
        this.net.close()
    }
}
