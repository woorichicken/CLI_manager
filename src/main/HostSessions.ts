import { applySessionLabels, isSessionWorkRole } from '../shared/sessionLabels'
import type { ApiSession } from './ControlApiService'
import type { PtyDaemonTerminalInfo } from './ptyDaemon/protocol'
import { remoteHostDestination, type RemoteHost } from '../shared/remoteHosts'
import type { ClosedHereSession, TerminalSession, Workspace } from '../shared/types'
import { usablePath } from './phone/phoneFileAccess'
import { openersToRelate } from './SessionRelations'
import { AwaySessionPins } from './AwaySessionPins'

export const HOST_SESSIONS_POLL_MS = 10_000
export const HOST_AI_MAX_AGE_MS = 3 * HOST_SESSIONS_POLL_MS
/** Dismissed ids kept at most per host — older ones go first (their ptys ended long ago). */
const MAX_DISMISSED = 200
const ID = /^[A-Za-z0-9-]{1,64}$/

/** A Remote hosts entry whose daemon is read: on, «Open new sessions in CLI Manager», an ssh destination. */
export interface HostSessionsHost {
    /** The ssh destination (what `remote.host` stores). */
    target: string
    hostId: string
    /** The entry's name: the session folder its sessions are shown in. */
    name: string
}

/**
 * Ids the person closed here, per host destination: not shown again while their pty runs there. A Mac listed under two
 * names (an alias and an address) has them under both, so they stay when one name goes or does not answer.
 */
export interface HostSessionsSettings {
    dismissed: Record<string, string[]>
    /** Closed here, and their pty ended there since: that Mac may still list them. */
    ended: Record<string, string[]>
}

export function readHostSessionsSettings(value: unknown): HostSessionsSettings {
    const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
    return { dismissed: readIdsByHost(raw.dismissed), ended: readIdsByHost(raw.ended) }
}

function readIdsByHost(raw: unknown): Record<string, string[]> {
    const byHost: Record<string, string[]> = {}
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [host, ids] of Object.entries(raw as Record<string, unknown>)) {
            if (!Array.isArray(ids)) continue
            const kept = ids.filter((id): id is string => typeof id === 'string' && ID.test(id)).slice(-MAX_DISMISSED)
            if (kept.length) byHost[host] = kept
        }
    }
    return byHost
}

function withIds(byHost: Record<string, string[]>, host: string, ids: string[]): Record<string, string[]> {
    const { [host]: _before, ...others } = byHost
    return ids.length ? { ...others, [host]: ids.slice(-MAX_DISMISSED) } : others
}

type IdsByHost = Record<string, string[]>

const sameIds = (before: string[] = [], now: string[]): boolean => before.length === now.length && before.every((id) => now.includes(id))

const isHostsOwn = (t: PtyDaemonTerminalInfo): boolean => Boolean(t.hostOwn) && !t.meta?.from && !t.exited && ID.test(t.id)

/** Those names' ids, each once. */
const idsUnder = (byHost: IdsByHost, names: string[]): string[] => [...new Set(names.flatMap((name) => byHost[name] ?? []))]

const withIdsUnder = (byHost: IdsByHost, names: string[], ids: string[]): IdsByHost => names.reduce((all, name) => withIds(all, name, ids), byHost)

const without = (byHost: IdsByHost, names: string[], id: string): IdsByHost =>
    names.filter((name) => byHost[name]?.includes(id)).reduce((all, name) => withIds(all, name, all[name].filter((other) => other !== id)), byHost)

export function hostSessionsHosts(entries: RemoteHost[]): HostSessionsHost[] {
    const seen = new Set<string>()
    const hosts: HostSessionsHost[] = []
    for (const entry of entries) {
        if (!entry.enabled || !entry.runsCliManager) continue
        const target = remoteHostDestination(entry.target)
        if (!target || seen.has(target)) continue
        seen.add(target)
        hosts.push({ target, hostId: entry.id, name: entry.name })
    }
    return hosts
}

/**
 * One look at a host's daemon: which of the host's own ptys to show (running, not a session here, not dismissed), and
 * which shown sessions of that host to close (their pty is gone).
 */
export function planHostSessions(input: {
    target: string
    live: PtyDaemonTerminalInfo[]
    sessions: TerminalSession[]
    dismissed: string[]
}): { adopt: PtyDaemonTerminalInfo[]; drop: string[] } {
    const running = new Map(input.live.filter(isHostsOwn).map((t) => [t.id, t]))
    const here = new Set(input.sessions.map((s) => s.id))
    const dismissed = new Set(input.dismissed)
    return {
        adopt: [...running.values()].filter((t) => !here.has(t.id) && !dismissed.has(t.id)),
        drop: input.sessions.filter((s) => s.remote?.hostOwned && s.remote.host === input.target && !running.has(s.id)).map((s) => s.id)
    }
}

export type HostMetadata = Pick<ApiSession, 'id' | 'name' | 'role' | 'tags' | 'aiControlled' | 'controlledBy' | 'connectedAt' | 'remote'> & { hidden?: boolean; sharedMemo?: unknown; sharedMemoAt?: unknown; fileCwd?: string }

export type IncomingHostMetadata = Omit<HostMetadata, 'role' | 'fileCwd'> & { role: string | null; fileCwd?: unknown }

export function hostFileFolder(value: unknown): string | undefined {
    if (typeof value !== 'string' || usablePath(value) !== value || /\p{Cc}/u.test(value)) return undefined
    if (value === '/~' || value.startsWith('/~/')) return undefined
    return value
}

export function isHostMetadata(value: unknown): value is IncomingHostMetadata {
    if (!value || typeof value !== 'object') return false
    const row = value as Partial<IncomingHostMetadata>
    return row.remote === null && typeof row.id === 'string' && ID.test(row.id)
        && typeof row.name === 'string' && !!row.name.trim()
        && (row.role === null || typeof row.role === 'string')
        && Array.isArray(row.tags) && row.tags.every(tag => typeof tag === 'string')
        && typeof row.aiControlled === 'boolean' && typeof row.controlledBy === 'string'
        && typeof row.connectedAt === 'string' && (!row.aiControlled || Number.isFinite(Date.parse(row.connectedAt)))
}

export function applyHostMetadata(session: TerminalSession, row: IncomingHostMetadata): boolean {
    let changed = applySessionLabels(session, { role: row.role === null || isSessionWorkRole(row.role) ? row.role : undefined, tags: row.tags })
    if (session.name !== row.name) {
        session.name = row.name
        changed = true
    }
    const mark = row.aiControlled ? { client: row.controlledBy, since: Date.parse(row.connectedAt) } : undefined
    if (session.hostAiControl?.client !== mark?.client || session.hostAiControl?.since !== mark?.since) {
        if (mark) session.hostAiControl = mark
        else delete session.hostAiControl
        changed = true
    }
    return changed
}

/** Only for a row of the host-metadata view: a single session's record (an edit read back) does not say it. */
export function applyHostHidden(session: TerminalSession, row: IncomingHostMetadata): boolean {
    const hidden = row.hidden === true
    if ((session.hostHidden === true) === hidden) return false
    if (hidden) session.hostHidden = true
    else delete session.hostHidden
    return true
}

export interface HostSessionsDeps {
    store: { get(key: string): unknown; set(key: string, value: unknown): void }
    hosts(): HostSessionsHost[]
    /**
     * The host's daemon's ptys, or null when it cannot show the host's own sessions (a daemon from before the
     * `host-sessions` feature); throws when it does not answer. Either way nothing is shown or closed for that host.
     */
    list(target: string): Promise<PtyDaemonTerminalInfo[] | null>
    macOf?(target: string): string | undefined
    listedNames?(host: HostSessionsHost): ReadonlyMap<string, string>
    /** The ids that Mac's app lists, as last read; null when it did not answer the last look. */
    listed?(host: HostSessionsHost): ReadonlySet<string> | null
    /**
     * The listed names at which the Mac at `target` answers now, itself among them; `target` alone when its app does not
     * say who it is. Null before it was asked: that comes with the next look.
     */
    namesOf?(target: string): string[] | null
    /**
     * The same as far as it was known last. An address can lead to another Mac since: enough to note a session as closed
     * (that Mac does not run it), not to take what one of the names shows for what the others would.
     */
    lastNamesOf?(target: string): string[]
    open(info: PtyDaemonTerminalInfo, host: HostSessionsHost, pinned: boolean): Promise<void>
    close(sessionId: string): void
    /** `openerId` opened `sessionId` on the host and both are sessions here: put them in a relation. */
    relateOpener?(openerId: string, sessionId: string): void
    /** `sessionId` is about to be closed because the other Mac no longer lists it: its pairs wait for it. */
    setRelationsAside?(sessionId: string): void
    /** Sessions were looked at: the waiting pairs whose sessions are both here go back. */
    bringRelationsBack?(): void
    refreshMetadata?(host: HostSessionsHost): void
    expireHostAiMarks?(): void
    /** How the look at a host's daemon went (decision 0030): it answered, it did not, or it cannot list (too old). */
    noteLook?(host: HostSessionsHost, look: 'ok' | 'down' | 'unsupported'): void
    onLooked?(): void
    pollMs?: number
}

/**
 * Shows, as sessions of this app, the sessions another Mac's own app opened in its daemon (decision 0024, slice 3b) —
 * for each Remote hosts entry that runs CLI Manager. This app reads and types into them; it closes only what it showed,
 * and closing one lets go of it: the session runs on, and is ended on its own Mac.
 */
export class HostSessions {
    private timer: ReturnType<typeof setInterval> | null = null
    private polling?: Promise<void>
    /** A look asked for while one was under way: run once more when it ends (it may have read the host before the change). */
    private again = false
    private readonly dropping = new Set<string>()
    private readonly related = new Set<string>()
    /** The host's own sessions that ran at the last look at each host; null when it did not answer. */
    private readonly ran = new Map<string, ReadonlyMap<string, string> | null>()

    private readonly pins: AwaySessionPins

    constructor(private readonly deps: HostSessionsDeps) {
        this.pins = new AwaySessionPins(deps.store, 'awayHostPins')
    }

    settings(): HostSessionsSettings {
        return readHostSessionsSettings(this.deps.store.get('hostSessions'))
    }

    start(): void {
        if (this.timer) return
        this.timer = setInterval(() => void this.tick(), this.deps.pollMs ?? HOST_SESSIONS_POLL_MS)
        void this.tick()
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
    }

    /** A session is being ended: one shown here that this class is not closing was closed by the person — not shown again. */
    noteForgotten(session: TerminalSession | undefined): void {
        const host = session?.remote?.hostOwned ? session.remote.host : undefined
        if (!session || !host || this.dropping.has(session.id)) return
        const names = this.lastNamesOf(host)
        // its name does not answer and another one has it running: closing it is the only way it comes over to that one
        if (this.ran.get(host) === null && names.some((name) => this.ran.get(name)?.has(session.id))) return
        let { dismissed, ended } = this.settings()
        for (const name of names) {
            const ids = dismissed[name] ?? []
            if (!ids.includes(session.id)) dismissed = withIds(dismissed, name, [...ids, session.id])
        }
        ended = without(ended, names, session.id)
        this.save({ dismissed, ended })
    }

    /** That host is in the list no more: what was closed here of it is forgotten, so a later entry for it shows all. That Mac's other names keep theirs. */
    forgetHost(target: string): void {
        this.ran.delete(target)
        this.pins.forgetHost(target)
        const { dismissed, ended } = this.settings()
        if (dismissed[target] || ended[target]) this.save({ dismissed: withIds(dismissed, target, []), ended: withIds(ended, target, []) })
    }

    /** What was closed here of that host's sessions: neither a session nor a list row here. */
    closedHere(target: string): string[] {
        const { dismissed, ended } = this.settings()
        return [...(dismissed[target] ?? []), ...(ended[target] ?? [])]
    }

    /**
     * A press on a bot of that host (decision 0027, 2026-12-19): its session shows here again, one the person closed here
     * included, without waiting for the next look. Of its Mac's names, whichever is looked at first shows it.
     */
    reveal(target: string, sessionId: string): void {
        const names = this.namesOf(target) === null ? this.deps.hosts().map((host) => host.target) : this.lastNamesOf(target)
        this.clearDismissal(names, sessionId)
        void this.tick()
    }

    private clearDismissal(names: string[], sessionId: string): void {
        const { dismissed, ended } = this.settings()
        if (!idsUnder(dismissed, names).includes(sessionId) && !idsUnder(ended, names).includes(sessionId)) return
        this.save({ dismissed: without(dismissed, names, sessionId), ended: without(ended, names, sessionId) })
    }

    runningClosed(): Array<ClosedHereSession & { target: string }> {
        const { dismissed } = this.settings()
        const rows = new Map<string, ClosedHereSession & { target: string }>()
        for (const { target, name, hostId } of this.deps.hosts()) {
            const live = this.ran.get(target)
            if (!live || !dismissed[target]?.length) continue
            const mac = this.deps.macOf?.(target) ?? hostId
            const names = this.deps.listedNames?.({ target, name, hostId })
            for (const id of dismissed[target]) {
                if (!live.has(id) || rows.has(id)) continue
                rows.set(id, { id, mac, name: names?.get(id) || live.get(id) || `Session on ${name}`, host: name, target })
            }
        }
        return [...rows.values()]
    }

    multipleOwners(id: string, known: string[]): boolean {
        const macs = new Set(known)
        const { dismissed } = this.settings()
        for (const { target } of this.deps.hosts()) {
            const mac = this.deps.macOf?.(target)
            // one Mac under two names, neither known yet, must not count as two
            if (mac && (this.ran.get(target)?.has(id) ?? dismissed[target]?.includes(id))) macs.add(mac)
        }
        return macs.size > 1
    }

    get incomplete(): boolean {
        return this.deps.hosts().some(host => this.ran.get(host.target) === null)
    }

    unavailable(): string[] {
        const { dismissed } = this.settings()
        return this.deps.hosts().flatMap(({ target }) => this.ran.get(target) ? [] : dismissed[target] ?? [])
    }

    async restore(target: string, id: string): Promise<boolean> {
        const names = this.lastNamesOf(target)
        const hosts = this.deps.hosts().filter(host => names.includes(host.target))
        await this.poll(hosts.sort((a, b) => Number(b.target === target) - Number(a.target === target)), id)
        return this.sessions().some(s => s.id === id)
    }

    async tick(retry = true): Promise<void> {
        this.deps.expireHostAiMarks?.()
        if (this.polling && retry) this.again = true
        return this.polling ??= this.poll(this.deps.hosts()).finally(() => {
            this.polling = undefined
            if (this.again) {
                this.again = false
                void this.tick()
            }
        })
    }

    private async poll(hosts: HostSessionsHost[], restore?: string): Promise<void> {
        try {
            for (const host of hosts) {
                let down = false
                const live = await this.deps.list(host.target).catch(() => {
                    down = true
                    return null
                })
                // taken out of the list while it was asked: nothing would close here again what is shown now
                const isListed = (): boolean => this.deps.hosts().some((entry) => entry.target === host.target)
                if (!isListed()) continue
                this.deps.noteLook?.(host, down ? 'down' : live === null ? 'unsupported' : 'ok')
                if (down) this.ran.set(host.target, null)
                else this.ran.set(host.target, new Map((live ?? []).filter(isHostsOwn).map(t => [t.id, t.meta?.name ?? ''])))
                if (live === null) continue
                const sessions = this.sessions()
                const dismissed = this.noteClosed(host, live)
                if (restore && !dismissed.includes(restore)) return
                const plan = planHostSessions({ target: host.target, live, sessions, dismissed: dismissed.filter(id => id !== restore) })
                for (const id of restore ? [] : plan.drop) {
                    if (sessions.find(s => s.id === id)?.isPinned) this.pins.remember(id, this.lastNamesOf(host.target))
                    this.letGo(id)
                }
                for (const info of plan.adopt) {
                    if (!isListed()) break
                    // closed while the one before it opened
                    if (restore ? restore !== info.id : this.isClosed(host.target, info.id)) continue
                    const isShown = await this.pins.restore(info.id, host.target, pinned => this.deps.open(info, host, pinned)).then(() => true, (error) => {
                        console.warn('[host-sessions] could not show', info.id, error)
                        return false
                    })
                    if (restore && this.sessions().some(s => s.id === restore)) this.clearDismissal(this.lastNamesOf(host.target), restore)
                    if (!restore && isShown && !isListed()) this.letGo(info.id)
                }
                if (!isListed()) continue
                this.deps.bringRelationsBack?.()
                this.relateOpeners(live.filter((t) => t.hostOwn && !t.meta?.from))
                if (live.some(t => !t.exited)) this.deps.refreshMetadata?.(host)
                if (restore) break
            }
        } catch (error) {
            console.warn('[host-sessions] look-around failed:', error)
        } finally {
            this.deps.onLooked?.()
        }
    }

    private namesOf(target: string): string[] | null {
        return this.deps.namesOf ? this.deps.namesOf(target) : [target]
    }

    private lastNamesOf(target: string): string[] {
        return this.deps.lastNamesOf ? this.deps.lastNamesOf(target) : [target]
    }

    /** Closed here under a name of that Mac's — or, while it is not known which Mac answers there, under any listed name. */
    private isClosed(target: string, id: string): boolean {
        const names = this.namesOf(target) ?? this.deps.hosts().map((host) => host.target)
        return idsUnder(this.settings().dismissed, names).includes(id)
    }

    /**
     * What was closed here, after a look at `host`, kept the same under all its Mac's names: a session shown again is
     * closed no more, one whose pty is gone has ended, and one that ended and runs again is neither. Returns the closed ones.
     */
    private noteClosed(host: HostSessionsHost, live: PtyDaemonTerminalInfo[]): string[] {
        const names = this.namesOf(host.target) ?? [host.target]
        const before = this.settings()
        const closedBefore = idsUnder(before.dismissed, names)
        const endedBefore = idsUnder(before.ended, names)
        if (closedBefore.length + endedBefore.length === 0) return []
        const own = new Set(live.filter(isHostsOwn).map((t) => t.id))
        const running = new Set(live.filter((t) => !t.exited).map((t) => t.id))
        const here = new Set(this.sessions().filter((session) => session.remote && names.includes(session.remote.host)).map((session) => session.id))
        const closed = closedBefore.filter((id) => own.has(id) && !here.has(id) && !endedBefore.includes(id))
        const gone = [...new Set([...endedBefore, ...closedBefore.filter((id) => !own.has(id))])].filter((id) => !running.has(id))
        const listed = gone.length ? this.deps.listed?.(host) ?? null : null
        const ended = gone.filter((id) => listed === null || listed.has(id))
        const next = { dismissed: withIdsUnder(before.dismissed, names, closed), ended: withIdsUnder(before.ended, names, ended) }
        const isSame = names.every((name) => sameIds(before.dismissed[name], closed) && sameIds(before.ended[name], ended))
        if (!isSame) this.save(next)
        return closed
    }

    private letGo(id: string): void {
        this.dropping.add(id)
        try {
            this.deps.setRelationsAside?.(id)
            this.related.delete(id)
            this.deps.close(id)
        } catch (error) {
            console.warn('[host-sessions] could not close', id, error)
        } finally {
            this.dropping.delete(id)
        }
    }

    private relateOpeners(live: PtyDaemonTerminalInfo[]): void {
        if (!this.deps.relateOpener) return
        const here = new Set(this.sessions().map((s) => s.id))
        for (const { openerId, sessionId } of openersToRelate(live, here, this.related)) {
            this.deps.relateOpener(openerId, sessionId)
            this.related.add(sessionId)
        }
    }

    private save(next: HostSessionsSettings): void {
        this.deps.store.set('hostSessions', next)
    }

    private sessions(): TerminalSession[] {
        const workspaces = this.deps.store.get('workspaces')
        return Array.isArray(workspaces) ? (workspaces as Workspace[]).flatMap((workspace) => workspace.sessions ?? []) : []
    }
}
