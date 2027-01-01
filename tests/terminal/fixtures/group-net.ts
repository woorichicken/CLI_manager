import fs from 'fs'
import path from 'path'
import { BotCopyRows } from '../../../src/main/botCopyRows'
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
    /** Its app is 1.66.0: it does not say which logins are the person's own. */
    is166: boolean
    /** Its entries that are not looked at: off, or no CLI Manager there. */
    unlooked: string[]
    /** Its app is from before decision 0041: it neither sends nor reads bots. */
    before41: boolean
    /** Its bots folder. */
    bots: string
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
    private led = new Map<string, string>()
    /** The next told files are lost on the way. */
    cutTells = false
    /** A told file is on its way until this is settled. */
    tellHeld: Promise<void> | null = null

    constructor() {
        this.net.extras = (sim) => {
            const mac = (): GroupSimMac | undefined => this.macs.get(sim.name)
            const rows = new BotCopyRows(() => this.botsOf(sim.name))
            return {
                group: { shares: (id) => mac()?.group.shares(id) ?? true, members: () => mac()?.group.members() ?? [], mark: () => mac()?.group.mark() ?? 'none', isAt: (id, target) => mac()?.group.isAt?.(id, target) ?? false },
                ownBots: () => rows.read(this.net.now + sim.clockOffset),
                onOutside: () => mac()?.notices?.dropCopiesFrom((id) => !this.catalog(sim.name).inRange(id)),
                onLooked: () => void 0
            }
        }
        const exchange = this.net.exchange.bind(this.net)
        this.net.exchange = async (from, host, request) => {
            host = { ...host, target: this.whereTo(from.name, host.target) }
            const to = this.macs.get(host.target)
            const noBots = to?.before41 || this.macs.get(from.name)?.before41
            if (noBots && request.body) {
                const { bots: _b, ...asked } = JSON.parse(request.body.toString('utf8')) as Record<string, unknown>
                request = { ...request, body: Buffer.from(JSON.stringify(asked)) }
            }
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

    /** A real folder, as the app's bots folder is. */
    botsOf(name: string): string {
        return path.join(this.net.root, `bots-of-${name}`)
    }

    catalog(name: string): HostCatalog {
        return this.net.macs.get(name)!.catalog as unknown as HostCatalog
    }

    /** `build`: another version's own code, to have Macs of two versions in one group. */
    add(name: string, options: { items?: SharedItem[]; clockOffset?: number; before35?: boolean; before41?: boolean; is166?: boolean; build?: { MacGroup: typeof MacGroup; HostCatalog: typeof HostCatalog } } = {}): GroupSimMac {
        const sim = this.net.add(name, { clockOffset: options.clockOffset, source: options.build?.HostCatalog, items: options.items ?? sharedItems(name, { crons: 1, items: 0 }) })
        const config = new Map<string, unknown>()
        const mac: GroupSimMac = { sim, config, group: null as unknown as MacGroup, waiting: [], before35: options.before35 ?? false, before41: options.before41 ?? false, is166: options.is166 ?? false, unlooked: [], bots: this.botsOf(name), build: options.build?.MacGroup ?? MacGroup, names: [], machine: `machine-${name}` }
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

    /** The person puts back the entries that went with a Mac that was taken out. */
    linkMissing(from: string): void {
        const { names } = this.macs.get(from)!
        for (const to of this.macs.keys()) if (to !== from && !names.some((known) => known.hostId === `h-${to}`)) this.link(from, to)
    }

    linkAll(...names: string[]): void {
        for (const from of names) for (const to of names) if (from !== to) this.link(from, to)
    }

    /** An address one Mac uses leads to another Mac from now on, or to its own again. */
    lead(from: string, address: string, to: string = address): void {
        this.led.set(`${from}>${address}`, to)
    }

    private whereTo(from: string, address: string): string {
        return this.led.get(`${from}>${address}`) ?? address
    }

    private startGroup(name: string): void {
        const mac = this.macs.get(name)!
        const up = (target: string): GroupSimMac => {
            const there = this.macs.get(this.whereTo(name, target))!
            if (there.sim.down) throw new Error('ssh: connect to host port 22: Operation timed out')
            return there
        }
        mac.group = new mac.build({
            store: { get: (key) => structuredClone(mac.config.get(key)), set: (key, value) => void mac.config.set(key, structuredClone(value)) },
            me: () => this.catalog(name).me,
            reached: () => this.catalog(name).reached(),
            ownLogins: () => this.catalog(name).ownLogins([...mac.sim.hosts.map((host) => host.target), ...mac.unlooked]),
            machine: () => mac.machine,
            macs: () => this.catalog(name).listedMacs().map((entry) => {
                // as index.ts has it: every entry that leads there, with its own address
                const entries = entry.targets.flatMap((target) => mac.names.filter(({ hostId }) => hostId === `h-${target}` || hostId.startsWith(`h-${target}-`)).map(({ hostId, name }) => ({ hostId, name, destination: target })))
                const own = [...entries.filter(({ destination }) => destination === entry.host.target), ...entries.filter(({ destination }) => destination !== entry.host.target)]
                return {
                    id: entry.id, name: own[0]?.name ?? entry.name, host: entry.host, hostIds: own.map((known) => known.hostId), entries: own.map(({ hostId, destination }) => ({ hostId, destination })), otherNames: own.slice(1).map((known) => known.name),
                    reachable: entry.reachable, isFresh: entry.isFresh, appClosed: entry.apiOff, asOf: entry.asOf, mark: entry.groupMark, was: entry.was
                }
            }),
            ask: async (host): Promise<unknown> => {
                this.asks += 1
                const there = up(host.target)
                if (there.sim.appClosed || there.before35) throw new Error('HTTP 404')
                const { own, ...said } = there.group.info() satisfies GroupInfo
                return JSON.parse(JSON.stringify(there.is166 ? said : { ...said, own }))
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
    /** `killed`: it had no moment to write what it knew. */
    async restart(name: string, options: { lose?: boolean; killed?: boolean } = {}): Promise<void> {
        await this.macs.get(name)!.group.look()
        if (options.killed) this.net.start(this.net.macs.get(name)!)
        else this.net.restart(name, options)
        this.startGroup(name)
    }

    /** `to` starts on a copy of `from`'s disk: its store, its settings and its bots. `isNoticed` false: as if both were one machine. */
    async copyDisk(from: string, to: string, isNoticed: boolean): Promise<void> {
        const source = this.macs.get(from)!
        const copy = this.add(to)
        fs.cpSync(source.sim.dir, copy.sim.dir, { recursive: true })
        fs.cpSync(this.botsOf(from), this.botsOf(to), { recursive: true, preserveTimestamps: true })
        for (const [key, value] of source.config) copy.config.set(key, structuredClone(value))
        for (const { target } of source.sim.hosts) this.link(to, target)
        if (!isNoticed) copy.machine = source.machine
        await this.restart(to)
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
