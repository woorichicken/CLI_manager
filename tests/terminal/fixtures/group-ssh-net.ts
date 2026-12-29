import { spawnSync } from 'child_process'
import os from 'os'
import path from 'path'
import { aliasMac, type GroupProblem, type MacGroupView } from '../../../src/shared/macGroup'
import { remoteHostDestination, type RemoteHost } from '../../../src/shared/remoteHosts'
import { GroupLogins } from '../../../src/main/group/GroupLogins'
import { groupSshArgs, ownDestinations } from '../../../src/main/group/groupFiles'
import { MacGroup, type GroupDirectMac, type NewMac } from '../../../src/main/group/MacGroup'
import { tellOverSsh } from '../../../src/main/group/groupOverSsh'
import { ToldFolder } from '../../../src/main/group/toldFolder'
import type { HostCatalog } from '../../../src/main/HostCatalog'
import { hostSessionsHosts, type HostSessionsHost } from '../../../src/main/HostSessions'
import { RemoteHostStore } from '../../../src/main/RemoteHostStore'
import { CatalogNet, sharedItems, type SimMac } from './host-catalog-net'
import { closeBoxes, ownLogin, sshBox, type SshBox } from './ssh-box'

export interface SshMac {
    box: SshBox
    sim: SimMac
    config: Map<string, unknown>
    hosts: RemoteHostStore
    group: MacGroup
    logins: GroupLogins
    folder: ToldFolder
    /** What Remote Login says there. */
    problem: Extract<GroupProblem, 'remote_login_off' | 'user_not_allowed'> | null
    /** Remote Login was never on: it has no host key. */
    unreachable?: boolean
    /** What it says of itself leads nowhere from the other Macs. */
    behind?: boolean
    /** Its macOS account name, when it is not this one's. */
    user?: string
    /** It runs 1.62.0: it does not say what it can do, and drops what it does not know of a row. */
    is162?: boolean
    /** «Sessions from other Macs» was switched on. */
    letIn: boolean
    /** Destinations whose connection was ended. */
    closed: string[]
}

/**
 * Macs of one process whose logins are real: every exchange, question and told file between two of them first signs in over
 * ssh to the other's own sshd, as the entry it goes by says, and fails when ssh does.
 */
export class GroupSshNet {
    readonly net = new CatalogNet()
    readonly macs = new Map<string, SshMac>()

    private made = 0
    /** What a Mac says when asked is on its way until this is settled. */
    askHeld: Promise<void> | null = null

    /** As 1.62.0 reads and passes on a group. */
    private static as162<T>(value: T): T {
        return JSON.parse(JSON.stringify(value, (key, entry) => (['noLogins', 'over', 'features', 'own'].includes(key) ? undefined : entry)))
    }

    constructor() {
        this.net.extras = (sim) => ({
            group: {
                shares: (id) => this.macs.get(sim.name)?.group?.shares(id) ?? true, members: () => this.macs.get(sim.name)?.group?.members() ?? [],
                mark: () => this.macs.get(sim.name)?.group?.mark() ?? 'none'
            }
        })
        this.net.macOf = (target) => [...this.net.macs.values()].find((sim) => sim.name === target || this.id(sim.name) === aliasMac(target))
        const exchange = this.net.exchange.bind(this.net)
        this.net.exchange = async (from, host, request) => exchange(from, { ...host, target: this.signIn(this.macs.get(from.name)!, host).sim.name }, request)
    }

    catalog(name: string): HostCatalog {
        return this.net.macs.get(name)!.catalog as unknown as HostCatalog
    }

    id(name: string): string {
        return this.catalog(name).me.id
    }

    /** ssh to where the entry leads, as this Mac would; the Mac that answered. */
    private signIn(from: SshMac, host: HostSessionsHost): SshMac {
        const to = [...this.macs.values()].find((mac) => this.id(mac.sim.name) === aliasMac(host.target) || mac.sim.name === host.target)
        if (!to) throw new Error(`no Mac ${host.target}`)
        const done = spawnSync(from.box.ssh, [
            ...groupSshArgs(host.target, from.box.groupDir), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ControlMaster=no', '-o', 'ControlPath=none', host.target, 'echo "$HOME"'
        ], { encoding: 'utf8', timeout: 15_000 })
        if (done.status !== 0) throw new Error(done.stderr.trim().split('\n').at(-1))
        if (done.stdout.trim() !== to.box.home) throw new Error(`ssh to ${host.target} came to ${done.stdout}`)
        return to
    }

    async add(name: string, keys?: string | Buffer): Promise<SshMac> {
        const box = await sshBox(name)
        if (keys !== undefined) (await import('fs')).writeFileSync(box.keysFile, keys, { mode: 0o600 })
        const sim = this.net.add(name, { items: sharedItems(name, { crons: 1, items: 0 }) })
        const config = new Map<string, unknown>()
        const store = { get: (key: string) => structuredClone(config.get(key)), set: (key: string, value: unknown) => void config.set(key, structuredClone(value)) }
        const mac = { box, sim, config, problem: null, letIn: false, closed: [] } as unknown as SshMac
        mac.hosts = new RemoteHostStore(store)
        const reach = () => ({ user: mac.user ?? os.userInfo().username, port: mac.behind ? 1 : box.port, hosts: ['127.0.0.1'], hostKey: mac.unreachable ? null : box.hostKey(), problem: mac.unreachable ? 'remote_login_off' as const : mac.problem })
        Object.defineProperty(sim, 'hosts', { get: () => hostSessionsHosts(mac.hosts.list()) })
        mac.logins = new GroupLogins({
            me: () => this.id(name), hosts: mac.hosts, letSessionsIn: () => { mac.letIn = true }, sshBinary: box.ssh, dir: box.groupDir, keysFile: box.keysFile, now: () => this.net.now,
            reach: async () => reach()
        })
        const options = { sshBinary: box.ssh, controlDir: box.controlDir }
        // a group's own name is looked up in this Mac's folder, not in this process's home
        const tell = async (host: HostSessionsHost, told: Parameters<typeof tellOverSsh>[1]): Promise<void> => {
            const before = process.env.CLIMANAGER_HOME
            process.env.CLIMANAGER_HOME = path.dirname(box.groupDir)
            let sent: Promise<void>
            try {
                sent = tellOverSsh(host.target, told, options)
            } finally {
                // `= undefined` would leave the word «undefined» there, for every app launched after it
                if (before === undefined) delete process.env.CLIMANAGER_HOME
                else process.env.CLIMANAGER_HOME = before
            }
            await sent
        }
        mac.group = new MacGroup({
            store, me: () => this.catalog(name).me, reached: () => this.catalog(name).reached(), ownLogins: () => this.catalog(name).ownLogins(ownDestinations(mac.hosts.list())), macs: () => this.direct(mac), logins: mac.logins, tell,
            reach,
            entries: () => Object.fromEntries(this.direct(mac).flatMap((there) => {
                const own = mac.hosts.list().find((host) => host.id === there.hostIds[0])
                return there.id && own ? [[there.id, { ...(own.defaultCwd ? { defaultCwd: own.defaultCwd } : {}), ...(own.claudeAccount?.mode === 'fixed' ? { account: own.claudeAccount.name } : {}) }]] : []
            })),
            ask: async (host) => {
                const there = this.signIn(mac, host)
                const said = JSON.parse(JSON.stringify(there.group.info()))
                if (this.askHeld) await this.askHeld
                return there.is162 || mac.is162 ? GroupSshNet.as162(said) : said
            },
            drop: (entries) => { for (const { hostId } of entries) mac.hosts.remove(hostId) },
            closeDoor: (destination) => { mac.closed.push(destination) },
            onRange: () => this.catalog(name).rangeChanged(), onChange: () => undefined, now: () => this.net.now, newGroupId: () => `group-of-${name}${this.made++ ? `-${this.made}` : ''}`
        })
        mac.folder = new ToldFolder(path.join(box.groupDir, 'told'), (told) => mac.group.take(mac.is162 ? GroupSshNet.as162(told) : told))
        this.macs.set(name, mac)
        return mac
    }

    private direct(mac: SshMac): GroupDirectMac[] {
        const entries = mac.hosts.list()
        return this.catalog(mac.sim.name).listedMacs().map((there) => {
            const own = entries.filter((host) => there.targets.includes(remoteHostDestination(host.target)!))
            const made = there.targets.flatMap((target) => aliasMac(target) ?? [])[0] ?? null
            return {
                id: there.id ?? made, name: own[0]?.name ?? there.name, host: there.host, hostIds: own.map((host) => host.id), entries: own.map((host) => ({ hostId: host.id, destination: remoteHostDestination(host.target)! })), otherNames: own.slice(1).map((host) => host.name),
                reachable: there.reachable, isFresh: there.isFresh, appClosed: there.apiOff, asOf: there.asOf, mark: there.groupMark, was: there.was ?? (there.id !== null && made !== there.id ? made : null)
            }
        })
    }

    /** The person's own login and entry, one way. */
    own(from: string, to: string, more: Partial<RemoteHost> = {}): void {
        const [a, b] = [this.macs.get(from)!, this.macs.get(to)!]
        ownLogin(a.box, b.box)
        a.hosts.add({ name: to, target: to, enabled: true, runsCliManager: true, ...more } as never)
    }

    /** `on` as «Add a Mac» would after signing in at `to`: over a login that is not one of the person's to keep. */
    newMac(to: string, over: Partial<NewMac> = {}): NewMac {
        const there = this.macs.get(to)!
        return {
            id: this.id(to), name: to, ownLogin: false, door: { destination: to, address: to, seen: { host: '127.0.0.1', port: there.box.port } },
            card: { rev: 0, user: os.userInfo().username, port: there.box.port, hosts: ['127.0.0.1'], hostKey: there.box.hostKey() }, ...over
        }
    }

    async round(times = 1): Promise<void> {
        for (let i = 0; i < times; i++) {
            await this.net.round()
            const up = [...this.macs.values()].filter((mac) => !mac.sim.down)
            await Promise.all(up.map((mac) => mac.group.look()))
            for (const mac of up) mac.folder.read()
            await Promise.all(up.map((mac) => mac.group.applyLogins()))
        }
    }

    view(name: string): MacGroupView {
        return this.macs.get(name)!.group.view()
    }

    async close(): Promise<void> {
        this.net.close()
        await closeBoxes([...this.macs.values()].map((mac) => mac.box))
    }
}
