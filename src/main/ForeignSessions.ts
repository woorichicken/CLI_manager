import type { PtyDaemonTerminalInfo } from './ptyDaemon/protocol'
import type { ClosedHereSession, TerminalSession, Workspace } from '../shared/types'
import { openersToRelate } from './SessionRelations'
import { AwaySessionPins } from './AwaySessionPins'

/** The session folder another Mac's sessions are shown in. */
export const FOREIGN_SESSIONS_FOLDER = 'From other Macs'
export const FOREIGN_SESSIONS_POLL_MS = 10_000
/** Dismissed ids kept at most — older ones go first (their ptys ended long ago). */
const MAX_DISMISSED = 200

/** Settings › Remote hosts «Sessions from other Macs» (decision 0024), stored under `sessionsFromOtherMacs`. */
/** main → renderers: the «Sessions from other Macs» switch changed outside Settings (the Control API). */
export const SESSIONS_FROM_OTHER_MACS_CHANNEL = 'sessions-from-other-macs-changed'

export interface ForeignSessionsSettings {
    enabled: boolean
    /** Ids the person closed here: not shown again while their pty runs. */
    dismissed: string[]
}

export function readForeignSessionsSettings(value: unknown): ForeignSessionsSettings {
    const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
    const dismissed = Array.isArray(raw.dismissed) ? raw.dismissed.filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(id)) : []
    return { enabled: raw.enabled === true, dismissed: dismissed.slice(-MAX_DISMISSED) }
}

/**
 * One look at the daemon: which of another Mac's ptys to show (running, not a session here, not dismissed), which shown
 * sessions to close (their pty is gone), and which dismissals to forget (their pty is gone too).
 */
export function planForeignSessions(input: {
    live: PtyDaemonTerminalInfo[]
    sessions: TerminalSession[]
    dismissed: string[]
}): { adopt: PtyDaemonTerminalInfo[]; drop: string[]; forget: string[] } {
    const running = new Map(input.live.filter((t) => t.meta?.from && !t.exited).map((t) => [t.id, t]))
    const here = new Set(input.sessions.map((s) => s.id))
    const dismissed = new Set(input.dismissed)
    return {
        adopt: [...running.values()].filter((t) => !here.has(t.id) && !dismissed.has(t.id)),
        drop: input.sessions.filter((s) => s.fromOtherMac && !running.has(s.id)).map((s) => s.id),
        forget: input.dismissed.filter((id) => !running.has(id))
    }
}

export interface ForeignSessionsDeps {
    store: { get(key: string): unknown; set(key: string, value: unknown): void }
    /** This Mac's daemon's ptys, or null when it does not answer (then nothing is closed). */
    me?(): { id: string; name: string }
    list(): Promise<PtyDaemonTerminalInfo[] | null>
    open(info: PtyDaemonTerminalInfo, pinned: boolean): Promise<void>
    close(sessionId: string): void
    /** `openerId` opened `sessionId` on the other Mac and both are sessions here: put them in a relation. */
    relateOpener?(openerId: string, sessionId: string): void
    /** `sessionId` is about to be closed because the other Mac no longer lists it: its pairs wait for it. */
    setRelationsAside?(sessionId: string): void
    /** Sessions were looked at: the waiting pairs whose sessions are both here go back. */
    bringRelationsBack?(): void
    /** The switch changed: the daemon is kept up while it is on. */
    onEnabled?(enabled: boolean): void
    onLooked?(): void
    pollMs?: number
}

/**
 * Shows, as sessions of this app, the ptys another Mac opened in this Mac's daemon (decision 0024) — so this Mac's
 * phone server and Control API reach them when that Mac is off. It closes only what it showed, and never ends a pty.
 */
export class ForeignSessions {
    private timer: ReturnType<typeof setInterval> | null = null
    private polling?: Promise<void>
    private live: PtyDaemonTerminalInfo[] | null = null
    private readonly dropping = new Set<string>()
    private readonly related = new Set<string>()

    private readonly pins: AwaySessionPins

    constructor(private readonly deps: ForeignSessionsDeps) {
        this.pins = new AwaySessionPins(deps.store, 'awayForeignPins')
    }

    settings(): ForeignSessionsSettings {
        return readForeignSessionsSettings(this.deps.store.get('sessionsFromOtherMacs'))
    }

    setEnabled(enabled: boolean): ForeignSessionsSettings {
        const next = { ...this.settings(), enabled }
        this.deps.store.set('sessionsFromOtherMacs', next)
        this.apply()
        return next
    }

    /** Starts or stops the look-around to match the stored switch (at startup and after a change). */
    apply(): void {
        const { enabled } = this.settings()
        if (!enabled) {
            this.live = null
            this.deps.onLooked?.()
        }
        this.deps.onEnabled?.(enabled)
        if (enabled && !this.timer) {
            this.timer = setInterval(() => void this.tick(), this.deps.pollMs ?? FOREIGN_SESSIONS_POLL_MS)
            void this.tick()
        } else if (!enabled && this.timer) {
            clearInterval(this.timer)
            this.timer = null
        }
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
    }

    /** A session is being ended: one shown here that this class is not closing was closed by the person — not shown again. */
    noteForgotten(session: TerminalSession | undefined): void {
        if (!session?.fromOtherMac || this.dropping.has(session.id)) return
        const current = this.settings()
        if (current.dismissed.includes(session.id)) return
        this.deps.store.set('sessionsFromOtherMacs', { ...current, dismissed: [...current.dismissed, session.id].slice(-MAX_DISMISSED) })
    }

    get incomplete(): boolean { return this.live === null }

    runningClosed(): ClosedHereSession[] {
        const { enabled, dismissed } = this.settings()
        if (!enabled || !this.live || !dismissed.length) return []
        const me = this.deps.me?.() ?? { id: 'local', name: 'Local host' }
        return this.live.flatMap(({ id, meta, exited }) => meta?.from && !exited && dismissed.includes(id)
            ? [{ id, mac: me.id, name: meta.name || 'From another Mac', host: `${me.name} · from ${meta.from}` }] : [])
    }

    async restore(id: string): Promise<boolean> {
        await this.poll(id)
        return this.sessions().some(s => s.id === id)
    }

    tick(): Promise<void> {
        return this.polling ??= this.poll().finally(() => { this.polling = undefined })
    }

    private async poll(restore?: string): Promise<void> {
        if (!this.settings().enabled) return
        try {
            const live = this.live = await this.deps.list().catch(() => null)
            const settings = this.settings()
            if (!live || !settings.enabled || (restore && !settings.dismissed.includes(restore))) return
            const sessions = this.sessions()
            const plan = planForeignSessions({ live, sessions, dismissed: settings.dismissed.filter(id => id !== restore) })
            if (plan.forget.length) {
                this.deps.store.set('sessionsFromOtherMacs', { ...settings, dismissed: settings.dismissed.filter((id) => !plan.forget.includes(id)) })
            }
            for (const id of restore ? [] : plan.drop) {
                this.dropping.add(id)
                try {
                    const session = sessions.find(s => s.id === id)
                    if (session?.isPinned && session.fromOtherMac) this.pins.remember(id, [session.fromOtherMac.from])
                    this.deps.setRelationsAside?.(id)
                    this.related.delete(id)
                    this.deps.close(id)
                } catch (error) {
                    console.warn('[foreign-sessions] could not close', id, error)
                } finally {
                    this.dropping.delete(id)
                }
            }
            for (const info of plan.adopt) {
                if (!this.settings().enabled) break
                // closed while the one before it opened
                if (restore ? restore !== info.id : this.settings().dismissed.includes(info.id)) continue
                await this.pins.restore(info.id, info.meta!.from!, pinned => this.deps.open(info, pinned)).catch((error) => console.warn('[foreign-sessions] could not show', info.id, error))
            }
            if (restore && this.sessions().some(s => s.id === restore)) {
                const current = this.settings()
                this.deps.store.set('sessionsFromOtherMacs', { ...current, dismissed: current.dismissed.filter(id => id !== restore) })
            }
            this.deps.bringRelationsBack?.()
            this.relateOpeners(live.filter((t) => t.meta?.from))
        } catch (error) {
            console.warn('[foreign-sessions] look-around failed:', error)
        } finally {
            this.deps.onLooked?.()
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

    private sessions(): TerminalSession[] {
        const workspaces = this.deps.store.get('workspaces')
        return Array.isArray(workspaces) ? (workspaces as Workspace[]).flatMap((workspace) => workspace.sessions ?? []) : []
    }
}
