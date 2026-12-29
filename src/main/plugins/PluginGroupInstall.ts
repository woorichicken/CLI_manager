import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import type { PluginApprovalResult, PluginInstallChoice, PluginInstallMac, PluginInstallOutcome } from '../../shared/plugins'
import type { TextHookShareServiceDeps } from '../TextHookShareService'
import { validPluginPin, type PluginPin } from './pluginInstall'
import type { PluginManager } from './PluginManager'
import { versionSatisfies } from './pluginManifest'

const CLIENT = 'plugin-install'
const LIFETIME = 15 * 60_000
const POLL_MS = 500
const CHECK_MS = 5_000
const OFFLINE = 'Not answering — not installed'
const LOCAL_API = 'Turn on the Control API on this Mac.'
const DENIED = 'Request refused — not installed'
const UPDATE = 'Update CLI Manager there — not installed'
const LOST = 'Answer lost — it may be installed'
const KEY = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

export type PluginGroupDeps = Omit<TextHookShareServiceDeps, 'hooks' | 'onChange'> & { now?: () => number }
type Info = ReturnType<PluginManager['installInfo']>
type Approval = { pin: PluginPin; turnOn: boolean }
type Answer = { subfolders?: true; denied?: true; id: string; groupId: string; info?: Info; approval?: Approval; started?: true; missing?: true; result?: string | null }
type Destination = { id: string; name: string; target: string; groupId: string; epoch: number }
type Receipt = Destination & { key: string; expires: number; pin: PluginPin }
type Preview = { macs: PluginInstallMac[]; peers: Destination[]; expires: number }
type Job = { from: string; pin: PluginPin; expires: number; result: string | null }
type Request = { kind: 'hello'; pluginId: string } | { kind: 'take' | 'offer' | 'take-subdir' | 'offer-subdir' | 'status'; key: string }

const refused = (message: string): PluginApprovalResult => ({ status: 'refused', message })

type Revision = Pick<PluginPin, 'commit' | 'subdir'>

function matches(info: Info, pin: Revision): boolean {
    return info.installed === pin.commit && info.subdir === pin.subdir
}

export function existingPluginMessage(info: Info, pin: Revision): string | null {
    if (!info.installed) return null
    if (info.installed === 'folder') return 'Used from a folder there — left as is'
    if (matches(info, pin)) return 'Already installed'
    return info.installed === pin.commit ? 'Has another folder — left as is' : 'Has another commit — left as is'
}

function availability(info: Info, pin: Revision, requires: string | null): string | null {
    if (info.installing) return 'Installing…'
    const existing = existingPluginMessage(info, pin)
    if (existing) return existing
    if (requires && !versionSatisfies(info.version, requires)) return `Needs CLI Manager ${requires} — not installed`
    return null
}

export class PluginGroupInstall {
    private readonly watching = new Set<string>()
    // Kept until the result dialog closes, independently of the group's approval lifetime.
    private readonly localResults = new Map<string, { id: string; name: string; pin: PluginPin }>()
    private readonly previews = new Map<string, Preview>()
    private readonly pending = new Map<string, Receipt & { turnOn: boolean }>()
    private readonly checks = new Map<string, Receipt>()
    // A status read can overtake the confirmation on its way back to this Mac.
    private readonly confirming = new Set<{ key: string }>()
    private readonly jobs = new Map<string, Job>()
    private readonly now: () => number
    private epoch = 0
    private stopped = false

    constructor(private readonly manager: PluginManager, private readonly deps: PluginGroupDeps) {
        this.now = deps.now ?? Date.now
    }

    stop(): void {
        this.stopped = true
        this.localResults.clear()
        this.rangeChanged()
    }

    rangeChanged(): void {
        this.epoch++
        this.watching.clear()
        this.pending.clear()
        this.confirming.clear()
        this.jobs.clear()
        this.checks.clear()
        this.previews.clear()
    }

    private sweep(): void {
        const now = this.now()
        for (const entries of [this.previews, this.pending, this.jobs, this.checks]) {
            for (const [key, entry] of entries) if (entry.expires <= now) entries.delete(key)
        }
    }

    hasGroup(): boolean {
        const members = this.deps.group()?.members
        return !!members && members.length > 1 && members.includes(this.deps.me())
    }

    private peer(id: string) {
        const group = this.deps.group()
        const me = this.deps.me()
        if (this.stopped || !this.deps.apiOn() || id === me || !group?.members.includes(me) || !group.members.includes(id)) return null
        const peer = this.deps.hostOf(id)
        return peer?.reachable && this.deps.isAt(id, peer.host.target) ? { ...peer, groupId: group.id, me } : null
    }

    private current(row: Destination): boolean {
        const peer = this.peer(row.id)
        return !!peer && !peer.older && this.epoch === row.epoch && row.groupId === peer.groupId && row.target === peer.host.target
    }

    private async post(row: Destination, request: Request): Promise<Answer | 'old' | null> {
        const peer = this.peer(row.id)
        if (!peer) return null
        if (peer.older) return 'old'
        if (!this.current(row)) return null
        const { me, groupId, host } = peer
        try {
            const response = await this.deps.call(host, {
                client: CLIENT, method: 'POST', path: '/v1/plugin-installs', contentType: 'application/json',
                body: Buffer.from(JSON.stringify({ from: me, to: row.id, groupId, ...request, ...(request.kind === 'hello' && { subfolders: true }) })),
                signal: request.kind === 'hello' || request.kind === 'status' ? AbortSignal.timeout(CHECK_MS) : undefined
            })
            if (!this.current(row)) return null
            if (response.status === 403) return { id: row.id, groupId, denied: true }
            if (response.status === 404) return 'old'
            if (response.status !== 200) return null
            const answer = JSON.parse(response.body.toString('utf8')) as Answer
            return answer?.id === row.id && answer.groupId === groupId ? answer : null
        } catch {
            return null
        }
    }

    async macs(token: string): Promise<PluginInstallMac[] | null> {
        this.sweep()
        const preview = this.manager.pendingInstall(token)
        const group = this.deps.group()
        if (!preview) return null
        if (preview.kind !== 'install' || !group || !this.hasGroup()) return []
        const { source, manifest } = preview
        const me = this.deps.me()
        const names = group.members.map(id => this.deps.nameOf(id) || 'Mac')
        const nameOf = (id: string) => {
            const name = names[group.members.indexOf(id)]
            const same = group.members.filter((_, index) => names[index] === name).sort()
            return same.length > 1 ? `${name} (${same.indexOf(id) + 1})` : name
        }
        const local: PluginInstallMac = { id: me, name: nameOf(me), local: true, eligible: false, message: '' }
        if (source.kind === 'folder') return [local]
        const epoch = this.epoch
        const peers = group.members.filter(id => id !== me).map(id => ({
            id, name: nameOf(id), target: this.peer(id)?.host.target ?? '', groupId: group.id, epoch
        }))
        if (!this.deps.apiOn()) {
            local.message = LOCAL_API
            return [local, ...peers.map(({ id, name }) => ({ id, name, eligible: false, message: '' }))]
        }
        const macs = await Promise.all(peers.map(async (peer): Promise<PluginInstallMac> => {
            const { id, name } = peer
            const answer = await this.post(peer, { kind: 'hello', pluginId: manifest.id })
            const info = answer && answer !== 'old' ? answer.info : null
            if (!info || typeof info.version !== 'string' || typeof info.enabled !== 'boolean' || typeof info.otherEnabled !== 'boolean'
                || !(info.installed === null || typeof info.installed === 'string')) {
                return { id, name, eligible: false, message: answer === 'old' ? UPDATE : answer?.denied ? DENIED : OFFLINE }
            }
            if (source.subdir !== undefined && (!answer || answer === 'old' || answer.subfolders !== true)) {
                return { id, name, eligible: false, message: UPDATE }
            }
            const reason = availability(info, source, manifest.requiresApp)
            if (reason) return { id, name, eligible: false, message: reason }
            const message = [preview.otherMacs && 'Not installed', !info.enabled && 'Plugins are off'].filter(Boolean).join(' · ')
            return { id, name, eligible: true, message, enable: info.enabled ? undefined : info.otherEnabled ? 'there' : 'ask' }
        }))
        if (preview.otherMacs) local.message = (await this.manager.installedMessage(manifest.id)).replace(/^Installed · /, '')
        if (!this.manager.pendingInstall(token)) return null
        // The dialog receives plugins-changed and reads once more. A stale reply is not an empty group.
        if (epoch !== this.epoch) return null
        macs.unshift(local)
        this.previews.set(token, { macs, peers, expires: this.now() + LIFETIME })
        return macs
    }

    async cancel(token: string): Promise<void> {
        this.watching.delete(token)
        this.localResults.delete(token)
        this.previews.delete(token)
        for (const key of this.checks.keys()) if (key.startsWith(token + ':')) this.checks.delete(key)
        await this.manager.cancel(token)
    }

    private async approveHere(token: string): Promise<PluginApprovalResult> {
        const result = await this.manager.approve(token)
        if (result.status !== 'refused' || this.manager.pendingInstall(token)) return result
        return { status: 'refused', message: result.message + '. Start again.', restart: true }
    }

    async approve(token: string, choices?: PluginInstallChoice[], progress?: (rows: PluginInstallOutcome[]) => void): Promise<PluginApprovalResult> {
        this.sweep()
        const preview = this.manager.pendingInstall(token)
        if (!preview) return { status: 'refused', message: 'This install expired — start it again', restart: true }
        const shown = this.previews.get(token)
        if (choices === undefined || (Array.isArray(choices) && !choices.length)) {
            return preview.otherMacs ? refused('Choose a Mac') : this.approveHere(token)
        }
        if (!this.deps.apiOn()) return refused(LOCAL_API)
        if (preview.kind !== 'install' || preview.source.kind !== 'github' || !shown || !Array.isArray(choices)) {
            return refused('Check the Macs again before installing.')
        }
        const { repo, commit, subdir } = preview.source
        const pin = { id: preview.manifest.id, repo, commit, ...(subdir !== undefined && { subdir }) }
        if (!validPluginPin(pin)) return refused('Invalid plugin pin')
        const selected = new Map<Destination, boolean>()
        for (const choice of choices) {
            const dest = shown.peers.find(row => row.id === choice?.id)
            const mac = shown.macs.find(row => row.id === choice?.id)
            if (!dest || !mac?.eligible || selected.has(dest) || typeof choice.turnOn !== 'boolean' || choice.turnOn && mac.enable !== 'ask') {
                return refused('Choose available Macs only.')
            }
            selected.set(dest, choice.turnOn)
        }
        this.watching.add(token)
        try {
            const expires = this.now() + LIFETIME
            const local = preview.otherMacs ? null : { id: shown.macs[0].id, name: shown.macs[0].name + ' · This Mac' }
            if (!local) {
                await this.manager.cancel(token)
                if (!matches(this.manager.installInfo(pin.id), pin)) return { status: 'refused', message: 'The plugin changed. Open it again.', restart: true }
            } else {
                this.localResults.set(token, { ...local, pin })
                const result = await this.approveHere(token)
                if (result.status !== 'ok') {
                    this.localResults.delete(token)
                    return result
                }
            }
            this.previews.delete(token)
            const destinations = [...selected]
            const results: PluginInstallOutcome[] = destinations.map(([{ id, name }]) => ({ id, name, message: 'Installing…' }))
            const offset = local ? 1 : 0
            if (local) results.unshift({ ...local, message: await this.manager.installedMessage(pin.id) })
            const publish = () => {
                if (this.watching.has(token)) progress?.([...results])
            }
            publish()
            await Promise.all(destinations.map(async ([row, turnOn], index) => {
                results[index + offset] = await this.send(token, { ...row, key: randomUUID(), expires, pin }, turnOn)
                publish()
            }))
            return { status: 'ok', results }
        } finally {
            this.watching.delete(token)
        }
    }

    private async send(token: string, row: Receipt, turnOn: boolean): Promise<PluginInstallOutcome> {
        const { key, id, name } = row
        if (row.epoch !== this.epoch) return { id, name, message: 'Group changed — not installed' }
        if (!this.deps.apiOn()) return { id, name, message: LOCAL_API }
        if (row.expires <= this.now()) return { id, name, message: 'Approval expired — not installed' }
        if (!this.current(row)) return { id, name, message: OFFLINE }
        this.pending.set(key, { ...row, turnOn })
        const subfolder = row.pin.subdir !== undefined
        const reply = await this.post(row, { kind: subfolder ? 'offer-subdir' : 'offer', key })
        const unclaimed = this.pending.delete(key)
        if (reply === 'old') return { id, name, message: UPDATE }
        if (reply?.denied) {
            if (subfolder && unclaimed) {
                const hello = await this.post(row, { kind: 'hello', pluginId: row.pin.id })
                if (hello === 'old' || hello?.info && hello.subfolders !== true) return { id, name, message: UPDATE }
            }
            return { id, name, message: DENIED }
        }
        if (unclaimed) return { id, name, message: OFFLINE }
        if (reply?.started) {
            while (this.watching.has(token) && this.current(row) && row.expires > this.now()) {
                const answer = await this.post(row, { kind: 'status', key })
                if (!answer || answer === 'old' || answer.result === undefined) break
                if (typeof answer.result === 'string') return { id, name, message: answer.result }
                await pause(POLL_MS)
            }
        }
        if (row.epoch !== this.epoch) return { id, name, message: 'Group changed — check that Mac' }
        if (!this.watching.has(token)) return { id, name, message: LOST }
        this.checks.set(token + ':' + id, { ...row, expires: this.now() + LIFETIME })
        return { id, name, message: LOST, check: true }
    }

    async check(token: string, id: string): Promise<PluginInstallOutcome> {
        this.sweep()
        const local = this.localResults.get(token)
        if (local?.id === id) return { id, name: local.name, message: await this.currentMessage(local.pin) }
        const row = this.checks.get(token + ':' + id)
        const name = row?.name ?? this.deps.nameOf(id) ?? 'Mac'
        if (!row) return { id, name, message: 'Check expired — open Other Macs… to check again' }
        const reply = await this.post(row, { kind: 'status', key: row.key })
        if (reply && reply !== 'old') {
            if (typeof reply.result === 'string') return { id, name, message: reply.result }
            if (reply.result === null) return { id, name, message: 'Installing…', check: true }
        }
        if (reply && reply !== 'old' && reply.missing) {
            const status = await this.post(row, { kind: 'hello', pluginId: row.pin.id })
            if (status && status !== 'old' && status.info) {
                if (row.pin.subdir !== undefined && status.subfolders !== true) return { id, name, message: UPDATE }
                const message = availability(status.info, row.pin, null)
                if (message) return { id, name, message, check: message === 'Installing…' }
                if (status.info.installed === null && status.info.installing === false) return { id, name, message: 'Not installed' }
            }
        }
        return { id, name, message: LOST, check: true }
    }

    private async currentMessage(pin: PluginPin): Promise<string> {
        if (!matches(this.manager.installInfo(pin.id), pin)) return 'The plugin changed — check that Mac'
        return this.manager.installedMessage(pin.id)
    }

    async handle(body: Record<string, unknown>, client: string, forwarded: boolean): Promise<Answer | null> {
        const { from, to, groupId, kind, key, pluginId } = body
        if (!forwarded || !client.startsWith(CLIENT + '@') || typeof from !== 'string') return null
        const peer = this.peer(from)
        if (!peer || peer.older || to !== peer.me || groupId !== peer.groupId) return null
        this.sweep()
        const base = { id: peer.me, groupId }
        if (kind === 'hello') {
            if (typeof pluginId !== 'string' || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(pluginId)) return null
            const info = this.manager.installInfo(pluginId)
            if (body.subfolders !== true && info.subdir !== undefined) {
                info.installed = 'subfolder'
                info.subdir = undefined
            }
            return { ...base, subfolders: true, info }
        }
        if (typeof key !== 'string' || !KEY.test(key)) return null
        if (kind === 'take' || kind === 'take-subdir') {
            const entry = this.pending.get(key)
            if (!entry || entry.id !== from || !this.current(entry)) return null
            if ((kind === 'take-subdir') !== (entry.pin.subdir !== undefined)) return null
            this.pending.delete(key)
            return { ...base, approval: { pin: entry.pin, turnOn: entry.turnOn } }
        }
        if (kind === 'status') {
            const job = this.jobs.get(key)
            if (!job) {
                if ([...this.confirming].some(request => request.key === key)) return base
                return { ...base, missing: true }
            }
            if (job.from !== from) return null
            if (job.result?.startsWith('Installed · ')) {
                return { ...base, result: await this.currentMessage(job.pin) }
            }
            return { ...base, result: job.result }
        }
        if ((kind !== 'offer' && kind !== 'offer-subdir') || this.jobs.has(key)) return null
        const sender = { id: from, name: peer.host.name, target: peer.host.target, groupId, epoch: this.epoch }
        const subfolder = kind === 'offer-subdir'
        const request = { kind: subfolder ? 'take-subdir' : 'take', key } as const
        this.confirming.add(request)
        let reply
        try {
            reply = await this.post(sender, request)
        } finally {
            this.confirming.delete(request)
        }
        if (!reply || reply === 'old' || !reply.approval || !validPluginPin(reply.approval.pin) || typeof reply.approval.turnOn !== 'boolean') return null
        const { pin, turnOn } = reply.approval
        if (subfolder !== (pin.subdir !== undefined)) return null
        const job: Job = { from, pin, expires: this.now() + LIFETIME, result: null }
        this.jobs.set(key, job)
        // After take, the sender's network route is no longer needed for this install.
        const interruption = () => {
            const group = this.deps.group()
            if (this.stopped) return 'App closed — not installed'
            if (this.now() >= job.expires) return 'Approval expired — not installed'
            if (sender.epoch !== this.epoch || group?.id !== groupId || !group.members.includes(from) || !group.members.includes(peer.me)) {
                return 'Group changed — not installed'
            }
            return null
        }
        void this.manager.receiveInstall(pin, turnOn, interruption)
            .then(message => { job.result = message }, () => { job.result = 'Could not install — check that Mac' })
        return { ...base, started: true }
    }
}
