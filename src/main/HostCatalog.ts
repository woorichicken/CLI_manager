import fs from 'fs'
import path from 'path'
import { maskSecretLines } from './maskSecrets'
import {
    HOST_CATALOG_POLL_MS,
    cannotReachWords,
    catalogOnlyRows,
    hostUnreachable,
    readHostCatalogCopy,
    readHostCatalogRows,
    type HostCatalogCopy,
    type HostCatalogState
} from '../shared/hostCatalog'
import type { HostSessionsHost } from './HostSessions'

export const HOST_CATALOG_PATH = '/v1/sessions?scope=all&view=catalog'
const HOST_CATALOG_CLIENT = 'host-catalog'
/** An unchanged list is written again only this often — enough for «as of» after a restart. */
const HOST_CATALOG_SAVE_MS = 60_000
const HOST_ID = /^[A-Za-z0-9_-]{1,64}$/

export type DaemonLook = 'ok' | 'down' | 'unsupported'

interface HostEntry {
    copy: HostCatalogCopy | null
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

export interface HostCatalogDeps {
    dir: string
    hosts(): HostSessionsHost[]
    call(host: HostSessionsHost, path: string, client: string): Promise<{ status: number; body: Buffer }>
    /** A window shows: only then is the host's API asked (decision 0030 — one ssh request per host per look). */
    visible(): boolean
    sessionsHere(): HostCatalogSessionHere[]
    dismissed(target: string): string[]
    onChange(state: HostCatalogState): void
    pollMs?: number
    now?: () => number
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

/**
 * Keeps, for each Remote host that runs CLI Manager, the last session list its Control API gave (decision 0030), in
 * `<dir>/<hostId>.json` (0600, folder 0700), and how each host stands — so a Mac that stopped answering still shows
 * its sessions, as of its last answer.
 */
export class HostCatalog {
    private readonly entries = new Map<string, HostEntry>()
    private timer: ReturnType<typeof setInterval> | null = null
    private ticking: Promise<void> | null = null
    private lastSent = ''

    constructor(private readonly deps: HostCatalogDeps) {}

    private now(): number {
        return this.deps.now?.() ?? Date.now()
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
    }

    /** What the last copies on disk say, before any host is asked. Copies of hosts no longer in the list are removed. */
    load(): void {
        const hosts = new Map(this.deps.hosts().map((host) => [host.hostId, host]))
        let names: string[] = []
        try {
            names = fs.readdirSync(this.deps.dir)
        } catch {
            names = []
        }
        try {
            this.loadFiles(names, hosts)
        } catch (error) {
            console.warn('[host-catalog] could not read the kept copies:', error)
        }
        this.emit()
    }

    private loadFiles(names: string[], hosts: Map<string, HostSessionsHost>): void {
        for (const name of names) {
            const hostId = name.endsWith('.json') ? name.slice(0, -'.json'.length) : ''
            if (!HOST_ID.test(hostId)) continue
            const file = path.join(this.deps.dir, name)
            if (!hosts.has(hostId)) {
                removeQuietly(file)
                continue
            }
            try {
                const copy = readHostCatalogCopy(JSON.parse(fs.readFileSync(file, 'utf8')), maskLine)
                if (copy) this.entry(hostId).copy = copy
            } catch {
                continue
            }
        }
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

    private async look(force: boolean): Promise<void> {
        const hosts = this.deps.hosts()
        this.forgetGone(new Set(hosts.map((host) => host.hostId)))
        if (force || this.deps.visible()) {
            await Promise.all(hosts.map((host) => this.read(host)))
        }
        this.emit()
    }

    private async read(host: HostSessionsHost): Promise<void> {
        if (!HOST_ID.test(host.hostId)) return
        const entry = this.entry(host.hostId)
        const failed = (): void => {
            entry.catalog = 'down'
            entry.catalogAt = this.now()
        }
        let answer: { status: number; body: Buffer }
        try {
            answer = await this.deps.call(host, HOST_CATALOG_PATH, HOST_CATALOG_CLIENT)
        } catch {
            failed()
            return
        }
        if (answer.status !== 200) {
            failed()
            return
        }
        let rows
        try {
            rows = readHostCatalogRows(JSON.parse(answer.body.toString('utf8')), maskLine)
        } catch {
            failed()
            return
        }
        // removed from Remote hosts while asked: its copy is not written back
        if (this.entries.get(host.hostId) !== entry) return
        const now = this.now()
        const changed = JSON.stringify(entry.copy?.sessions ?? null) !== JSON.stringify(rows)
        entry.copy = { readAt: now, sessions: rows }
        entry.catalog = 'ok'
        entry.catalogAt = now
        if (changed || now - entry.savedAt >= HOST_CATALOG_SAVE_MS) {
            this.save(host.hostId, entry.copy)
            entry.savedAt = now
        }
    }

    private save(hostId: string, copy: HostCatalogCopy): void {
        try {
            fs.mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 })
            fs.chmodSync(this.deps.dir, 0o700)
            const file = path.join(this.deps.dir, `${hostId}.json`)
            const temp = `${file}.${process.pid}.tmp`
            fs.writeFileSync(temp, JSON.stringify(copy), { mode: 0o600 })
            fs.chmodSync(temp, 0o600)
            fs.renameSync(temp, file)
        } catch (error) {
            console.warn('[host-catalog] could not keep the copy of', hostId, error)
        }
    }

    private forgetGone(hostIds: Set<string>): void {
        for (const hostId of [...this.entries.keys()]) {
            if (hostIds.has(hostId)) continue
            this.entries.delete(hostId)
            removeQuietly(path.join(this.deps.dir, `${hostId}.json`))
        }
    }

    private entry(hostId: string): HostEntry {
        let entry = this.entries.get(hostId)
        if (!entry) {
            entry = { copy: null, savedAt: 0, daemon: 'unknown', daemonAt: 0, daemonOkAt: null, catalog: 'unknown', catalogAt: 0 }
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
        return {
            hosts: this.deps.hosts().filter((host) => HOST_ID.test(host.hostId)).map((host) => {
                const entry = this.entries.get(host.hostId)
                const times = [entry?.daemonOkAt ?? null, entry?.copy?.readAt ?? null].filter((at): at is number => at !== null)
                return {
                    hostId: host.hostId,
                    target: host.target,
                    name: host.name,
                    unreachable: entry ? hostUnreachable(fresh(entry.daemon, entry.daemonAt), fresh(entry.catalog, entry.catalogAt)) : false,
                    asOf: times.length ? Math.max(...times) : null,
                    rows: catalogOnlyRows(entry?.copy ?? null, here, this.deps.dismissed(host.target)),
                    sessionIds: sessions.filter((session) => session.remote?.host === host.target && session.remote.via === 'daemon').map((session) => session.id)
                }
            })
        }
    }

    /** Why typing into a session on this host must wait (decision 0030), or null while it answers. */
    inputRefusal(target: string, sessionId: string): string | null {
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
        this.deps.onChange(state)
    }
}
