import type { TerminalSession, Workspace } from '../shared/types'
import type { MemoEdit } from '../shared/memoStars'
import { isProjectFolder } from '../shared/gettingStarted'
import { indexAfter, placeInList, type EndedSessionRow, type PlaceInList, type RestoredSession } from '../shared/endedSessions'

/** The sessions whose end waits: kept on disk, so an app that dies meanwhile ends them at its next start. */
export const ENDED_SESSIONS_KEY = 'endedSessions'

export interface WaitingEnd extends PlaceInList {
    workspaceId: string
    /** That workspace's parent, when it is a worktree's. */
    parentWorkspaceId?: string
    session: TerminalSession
    /** It was a row of the phone's list as its end was pressed. Absent: it was not, or nobody can tell. */
    wasListed?: true
    /** The workspace it was listed in again, by an end or an Undo that was then not written in full. */
    listedIn?: string
    endsAt: number
    undoFailed?: true
    endFailed?: true
}

/** What is stored under ENDED_SESSIONS_KEY; anything else that is there counts as none. */
export const waitingEnds = (stored: unknown): WaitingEnd[] => (Array.isArray(stored) ? stored.filter((entry) => typeof entry?.session?.id === 'string') : [])

export interface EndedSessionsDeps {
    store: { get(key: string): unknown; set(key: string, value: unknown): void }
    enabled(): boolean
    /** Whether the phone's list shows it now. */
    isListed?(sessionId: string): boolean
    /**
     * The ordinary close (ControlApiService.closeSession): reads the session from the store, where it is again by then. `listedIn`:
     * the workspace it was a row of the phone's list in as its end was pressed, or null — not to be counted again now.
     */
    close(sessionId: string, listedIn: string | null): void
    setRelationsAside(sessionId: string): void
    bringRelationsBack(session: TerminalSession): void
    /** Writes a memo into a record that is not in the store (HostMemos.writeInto). */
    writeMemo(session: TerminalSession, pages: string[], seen?: string[], edit?: MemoEdit): void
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
        return [...this.waiting.values()].map(({ session, endsAt, undoFailed, endFailed }) => ({
            sessionId: session.id,
            name: session.name,
            endsAt,
            ...(session.fromOtherMac || session.remote?.hostOwned ? { runsOn: true as const } : {}),
            ...(undoFailed ? { undoFailed } : {}),
            ...(endFailed ? { endFailed } : {})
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
            parentWorkspaceId: workspace.parentWorkspaceId,
            session: workspace.sessions[at],
            ...(this.isListed(sessionId) ? { wasListed: true as const } : {}),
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
        this.startTimer(sessionId)
        this.deps.changed(this.rows())
        return true
    }

    private isListed(sessionId: string): boolean {
        try {
            return this.deps.isListed?.(sessionId) ?? false
        } catch (error) {
            console.error('[ended-sessions] could not tell whether', sessionId, 'is listed:', error)
            return false
        }
    }

    /** The session is listed and goes on — the disk did not take its end, or Undo put it back: it must not be ended when the app quits. */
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
    saveMemo(sessionId: string, memo: string, morePages?: string[], seen?: string[], edit?: MemoEdit): boolean {
        const entry = this.waiting.get(sessionId)
        if (!entry) return false
        this.deps.writeMemo(entry.session, [memo, ...(morePages ?? entry.session.memoPages ?? [])], seen, edit)
        this.save()
        return true
    }

    /** `later`: not pressed now, but once more after an Undo that failed. */
    undo(sessionId: string, later = false): boolean {
        const entry = this.waiting.get(sessionId)
        if (!entry) return false
        let place: Pick<RestoredSession, 'workspaceId' | 'order'> | null
        try {
            const workspaces = this.readWorkspaces()
            // the workspace went while it waited: the wait ends the session, unless the person was told that it goes on
            if (!entry.undoFailed && !entry.endFailed && !workspaces.some((w) => w.id === entry.workspaceId)) return false
            if (workspaces.length === 0) {
                if (!later) this.endWithoutPlace(sessionId)
                return false
            }
            place = this.putBack(entry)
        } catch (error) {
            console.error('[ended-sessions] could not put back', sessionId, error)
            entry.undoFailed = true
            delete entry.endFailed
            this.deps.changed(this.rows())
            return false
        }
        if (!place) {
            this.drop(sessionId)
            return false
        }
        this.stopTimer(sessionId)
        this.takeBack(entry)
        this.deps.restored({ ...place, session: entry.session, ...(later ? { later } : {}) })
        this.deps.changed(this.rows())
        return true
    }

    /** No workspace is left to put it back in. */
    private endWithoutPlace(sessionId: string): void {
        try {
            this.finish(sessionId)
        } catch (error) {
            console.error('[ended-sessions] could not end', sessionId, 'with no workspace left:', error)
            this.deps.changed(this.rows())
        }
    }

    /** The time is up: the session is ended, or put back after an Undo that failed. What the settings do not take now is tried again after as long. */
    private timeUp(sessionId: string): void {
        const entry = this.waiting.get(sessionId)
        if (!entry) return
        try {
            if (entry.undoFailed) this.undo(sessionId, true)
            else this.finish(sessionId)
        } catch (error) {
            console.error('[ended-sessions] could not end', sessionId, 'yet:', error)
        }
        this.tryLater(entry)
    }

    /** Nothing for a session that does not wait any more. */
    private tryLater(entry: WaitingEnd): void {
        if (!this.waiting.has(entry.session.id)) return
        this.startTimer(entry.session.id)
        if (entry.undoFailed || entry.endFailed) return
        entry.endFailed = true
        this.deps.changed(this.rows())
    }

    /**
     * The wait is over: the session is stored again for as long as the ordinary close takes to end it. Throws when the
     * settings cannot be read or written: then nothing was ended, and the session still waits.
     */
    finish(sessionId: string): void {
        const entry = this.waiting.get(sessionId)
        if (!entry) return
        if (!this.putBack(entry)) {
            this.drop(sessionId)
            return
        }
        this.save(entry)
        this.stopTimer(sessionId)
        this.waiting.delete(sessionId)
        try {
            this.deps.bringRelationsBack(entry.session)
        } catch (error) {
            console.error('[ended-sessions] could not bring back the relations of', sessionId, error)
        }
        try {
            this.deps.close(sessionId, entry.wasListed ? entry.workspaceId : null)
        } catch (error) {
            console.error('[ended-sessions] could not end', sessionId, error)
        }
        this.deps.changed(this.rows())
    }

    /** It was ended elsewhere while it was listed again: nothing is left to end or to put back. */
    private drop(sessionId: string): void {
        this.stopTimer(sessionId)
        this.waiting.delete(sessionId)
        try {
            this.save()
        } catch (error) {
            console.error('[ended-sessions] could not write down that', sessionId, 'does not wait any more:', error)
        }
        this.deps.changed(this.rows())
    }

    finishWhere(matches: (session: TerminalSession, workspaceId: string) => boolean): void {
        for (const { session, workspaceId } of [...this.waiting.values()]) if (matches(session, workspaceId)) this.finish(session.id)
    }

    /** The app quits: what waits is ended, except what the person took back — that is put back now, if it can be. Never throws: the app has to be able to quit. */
    finishAll(): void {
        for (const { session, undoFailed } of [...this.waiting.values()]) {
            try {
                if (undoFailed) this.undo(session.id)
                else this.finish(session.id)
            } catch (error) {
                console.error('[ended-sessions] could not end', session.id, 'now:', error)
            }
        }
    }

    /** At startup: what waited when the last run died is ended now. */
    recover(): void {
        const stored = waitingEnds(this.deps.store.get(ENDED_SESSIONS_KEY))
        if (stored.length === 0) return
        const here = new Set(this.workspaces().flatMap((w) => w.sessions ?? []).map((s) => s.id))
        for (const entry of stored) {
            // still listed: the run died before the session left the list, so to the person it never ended
            if (!here.has(entry.session.id)) this.waiting.set(entry.session.id, entry)
        }
        this.finishAll()
        for (const entry of [...this.waiting.values()]) this.tryLater(entry)
        try {
            this.save()
        } catch (error) {
            console.error('[ended-sessions] could not write down what still waits:', error)
        }
    }

    /**
     * Into its workspace, or when that went: its parent, else the first one the sidebar always shows, else the first. One
     * that is listed already stays as it is, with what was written into it since. Null: it was listed again, and is gone.
     */
    private putBack(entry: WaitingEnd): Pick<RestoredSession, 'workspaceId' | 'order'> | null {
        const workspaces = this.readWorkspaces()
        for (const { id, sessions = [] } of workspaces) {
            const listed = sessions.find((s) => s.id === entry.session.id)
            if (!listed) continue
            entry.session = listed
            // it went on in the list, where it can be hidden or take up another conversation
            delete entry.wasListed
            return { workspaceId: id, order: sessions.map((s) => s.id) }
        }
        if (workspaces.some((w) => w.id === entry.listedIn)) return null
        const workspace = workspaces.find((w) => w.id === entry.workspaceId)
            ?? workspaces.find((w) => w.id === entry.parentWorkspaceId)
            ?? workspaces.find((w) => w.isHome || isProjectFolder(w))
            ?? workspaces[0]
        if (!workspace) return { workspaceId: entry.workspaceId, order: [] }
        const sessions = workspace.sessions ?? []
        sessions.splice(indexAfter(sessions.map((s) => s.id), entry.before), 0, entry.session)
        workspace.sessions = sessions
        this.deps.store.set('workspaces', workspaces)
        entry.listedIn = workspace.id
        return { workspaceId: workspace.id, order: sessions.map((s) => s.id) }
    }

    private startTimer(sessionId: string): void {
        this.stopTimer(sessionId)
        this.timers.set(sessionId, setTimeout(() => this.timeUp(sessionId), this.deps.waitMs))
    }

    private stopTimer(sessionId: string): void {
        clearTimeout(this.timers.get(sessionId))
        this.timers.delete(sessionId)
    }

    private save(without?: WaitingEnd): void {
        this.deps.store.set(ENDED_SESSIONS_KEY, [...this.waiting.values()].filter((entry) => entry !== without))
    }

    /** Throws when there is no list at all: the settings file is not there just now, which says nothing of the workspaces. */
    private readWorkspaces(): Workspace[] {
        const workspaces = this.deps.store.get('workspaces') as Workspace[] | undefined
        if (!workspaces) throw new Error('the list of workspaces could not be read')
        return workspaces
    }

    private workspaces(): Workspace[] {
        return (this.deps.store.get('workspaces') as Workspace[] | undefined) ?? []
    }
}
