import type { TerminalSession, Workspace } from '../shared/types'
import { indexAfter, placeInList, type EndedSessionRow, type PlaceInList, type RestoredSession } from '../shared/endedSessions'

/** The sessions whose end waits: kept on disk, so an app that dies meanwhile ends them at its next start. */
export const ENDED_SESSIONS_KEY = 'endedSessions'

interface WaitingEnd extends PlaceInList {
    workspaceId: string
    session: TerminalSession
    endsAt: number
}

export interface EndedSessionsDeps {
    store: { get(key: string): unknown; set(key: string, value: unknown): void }
    enabled(): boolean
    /** The ordinary close (ControlApiService.closeSession): reads the session from the store, where it is again by then. */
    close(sessionId: string): void
    setRelationsAside(sessionId: string): void
    bringRelationsBack(session: TerminalSession): void
    /** Writes a memo into a record that is not in the store (HostMemos.writeInto). */
    writeMemo(session: TerminalSession, pages: string[], seen?: string[]): void
    restored(restored: RestoredSession): void
    changed(rows: EndedSessionRow[]): void
    waitMs: number
}

/**
 * Settings › Sidebar «Undo After Ending a Session» (decision 0036): the session's record leaves the store at once, its
 * terminal lives on for `waitMs`, and then the ordinary close runs. `undo` puts the record back in its place.
 */
export class EndedSessions {
    private readonly waiting = new Map<string, WaitingEnd>()
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()

    constructor(private readonly deps: EndedSessionsDeps) {}

    rows(): EndedSessionRow[] {
        return [...this.waiting.values()].map(({ session, endsAt }) => ({
            sessionId: session.id,
            name: session.name,
            endsAt,
            ...(session.fromOtherMac || session.remote?.hostOwned ? { runsOn: true as const } : {})
        }))
    }

    ids(): string[] {
        return [...this.waiting.keys()]
    }

    holds(sessionId: string): boolean {
        return this.waiting.has(sessionId)
    }

    holdsWorkspace(workspaceId: string): boolean {
        return [...this.waiting.values()].some((entry) => entry.workspaceId === workspaceId)
    }

    /** False: nothing waits (switched off, or no such session) and the caller ends the session itself. */
    end(workspaceId: string, sessionId: string): boolean {
        if (!this.deps.enabled()) return false
        const workspaces = this.workspaces()
        const workspace = workspaces.find((w) => w.id === workspaceId)
        const at = workspace?.sessions.findIndex((s) => s.id === sessionId) ?? -1
        if (!workspace || at < 0) return false
        const waitingHere = [...this.waiting].filter(([, entry]) => entry.workspaceId === workspaceId)
        const entry: WaitingEnd = {
            workspaceId,
            session: workspace.sessions[at],
            endsAt: Date.now() + this.deps.waitMs,
            ...placeInList(workspace.sessions.map((s) => s.id), sessionId, waitingHere)
        }
        workspace.sessions = workspace.sessions.filter((s) => s.id !== sessionId)
        try {
            this.deps.setRelationsAside(sessionId)
            this.waiting.set(sessionId, entry)
            // the waiting list first: a crash between the two writes leaves a session to end, never one that is lost
            this.save()
            this.deps.store.set('workspaces', workspaces)
        } catch (error) {
            this.takeBack(entry)
            throw error
        }
        this.timers.set(sessionId, setTimeout(() => this.finish(sessionId), this.deps.waitMs))
        this.deps.changed(this.rows())
        return true
    }

    /** The disk did not take the end: the session is still listed, and must not be ended when the app quits. */
    private takeBack(entry: WaitingEnd): void {
        this.waiting.delete(entry.session.id)
        try {
            this.deps.bringRelationsBack(entry.session)
            this.save()
        } catch (error) {
            console.error('[ended-sessions] could not write down that', entry.session.id, 'goes on:', error)
        }
    }

    /** The memo pad's last save, which can arrive after ⌘W took the session out of the list. False: it does not wait here. */
    saveMemo(sessionId: string, memo: string, morePages?: string[], seen?: string[]): boolean {
        const entry = this.waiting.get(sessionId)
        if (!entry) return false
        this.deps.writeMemo(entry.session, [memo, ...(morePages ?? entry.session.memoPages ?? [])], seen)
        this.save()
        return true
    }

    undo(sessionId: string): boolean {
        const entry = this.waiting.get(sessionId)
        if (!entry || !this.workspaces().some((w) => w.id === entry.workspaceId)) return false
        const order = this.putBack(entry)
        this.drop(sessionId)
        this.deps.bringRelationsBack(entry.session)
        this.deps.restored({ workspaceId: entry.workspaceId, session: entry.session, order })
        this.deps.changed(this.rows())
        return true
    }

    /** The wait is over: the session is stored again for as long as the ordinary close takes to end it. */
    finish(sessionId: string): void {
        const entry = this.waiting.get(sessionId)
        if (!entry) return
        this.putBack(entry)
        this.drop(sessionId)
        this.deps.bringRelationsBack(entry.session)
        try {
            this.deps.close(sessionId)
        } catch (error) {
            console.error('[ended-sessions] could not end', sessionId, error)
        }
        this.deps.changed(this.rows())
    }

    finishWhere(matches: (session: TerminalSession, workspaceId: string) => boolean): void {
        for (const { session, workspaceId } of [...this.waiting.values()]) if (matches(session, workspaceId)) this.finish(session.id)
    }

    finishAll(): void {
        this.finishWhere(() => true)
    }

    /** At startup: what waited when the last run died is ended now. */
    recover(): void {
        const stored = this.deps.store.get(ENDED_SESSIONS_KEY)
        if (!Array.isArray(stored) || stored.length === 0) return
        const here = new Set(this.workspaces().flatMap((w) => w.sessions ?? []).map((s) => s.id))
        for (const entry of stored as WaitingEnd[]) {
            // still listed: the run died before the session left the list, so to the person it never ended
            if (typeof entry?.session?.id === 'string' && !here.has(entry.session.id)) this.waiting.set(entry.session.id, entry)
        }
        this.finishAll()
        this.save()
    }

    private putBack(entry: WaitingEnd): string[] {
        const workspaces = this.workspaces()
        // its workspace went while it waited: any other holds it for the moment its close needs
        const workspace = workspaces.find((w) => w.id === entry.workspaceId) ?? workspaces[0]
        if (!workspace) return []
        const sessions = (workspace.sessions ?? []).filter((s) => s.id !== entry.session.id)
        sessions.splice(indexAfter(sessions.map((s) => s.id), entry.before), 0, entry.session)
        workspace.sessions = sessions
        this.deps.store.set('workspaces', workspaces)
        return sessions.map((s) => s.id)
    }

    private drop(sessionId: string): void {
        clearTimeout(this.timers.get(sessionId))
        this.timers.delete(sessionId)
        this.waiting.delete(sessionId)
        this.save()
    }

    private save(): void {
        this.deps.store.set(ENDED_SESSIONS_KEY, [...this.waiting.values()])
    }

    private workspaces(): Workspace[] {
        return (this.deps.store.get('workspaces') as Workspace[] | undefined) ?? []
    }
}
