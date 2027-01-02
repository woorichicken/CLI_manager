import type { TerminalSession, Workspace } from '../shared/types'
import { isBlankMemo, isMemoPages, memoPagesIn, mergeMemos, putMemoEditedAt, putMemoPages, putStarredPages, sameMemo, starredPagesIn } from '../shared/hostMemo'
import { findPage, NEW_PAGE, setStar, type MemoEdit, type MemoStars } from '../shared/memoStars'

export const MEMO_PAGES_MAX = 500
/** What the host's API reads of one call (its MAX_BODY_BYTES); past it the host hangs up without a word. */
export const MEMO_SEND_MAX_BYTES = 1024 * 1024
/** Sends for one session before the rest waits for the next look at its host. */
const SENDS_IN_A_ROW = 5
const UNANSWERED_MAX = 10

export interface HostMemosDeps {
    workspaces(): Workspace[]
    save(workspaces: Workspace[]): void
    changed(workspaceId: string, session: TerminalSession, memoWritten: boolean): void
    starred?(sessionId: string, stars: MemoStars): void
    /** Rejects when the host does not answer. */
    send(target: string, sessionId: string, memo: { pages: string[]; base: string[]; editedAt?: number }): Promise<{ status: number; body: Buffer }>
    /** A send began: an answer to a list asked for before it says nothing about this session. */
    sending(target: string, sessionId: string): void
    now?(): number
}

/** A session this Mac shows from another Mac's terminal daemon — that Mac's own, or one opened from here to run there. */
const hostOf = (session: TerminalSession): string | null => (session.remote?.via === 'daemon' ? session.remote.host : null)
const isOld = (session: TerminalSession): boolean => session.hostMemo !== undefined && 'old' in session.hostMemo
const baseOf = (session: TerminalSession): string[] => (session.hostMemo && 'base' in session.hostMemo ? session.hostMemo.base : [''])
const isUnsent = (session: TerminalSession): boolean => session.hostMemo !== undefined && 'unsent' in session.hostMemo

/**
 * Every write of a memo on this Mac, and the memos of sessions that run on another one: that Mac has the memo, this one
 * shows it and passes edits on. What cannot be passed on now is kept and goes when the host answers; when both sides
 * wrote, `mergeMemos` keeps both.
 */
export class HostMemos {
    private readonly sends = new Map<string, Promise<void>>()
    /** Sessions here whose memo another Mac wrote this run: a pad open since before must not save over it. */
    private readonly writtenFromAfar = new Set<string>()
    /** Sent without an answer: the host may have saved them, so finding them there is no change of its own. */
    private readonly unanswered = new Map<string, string[][]>()

    constructor(private readonly deps: HostMemosDeps) {}

    isSending(sessionId: string): boolean {
        return this.sends.has(sessionId)
    }

    sendingIds(): Iterable<string> {
        return this.sends.keys()
    }

    /**
     * Saves what a person wrote here. `seen`: the pages they had before them when they began — with it, words that came
     * from the other Mac meanwhile are kept beside theirs. `tell`: the window did not write this itself.
     */
    write(sessionId: string, pages: string[], { seen, edit, tell = false }: { seen?: string[]; edit?: MemoEdit; tell?: boolean } = {}): boolean {
        const done = this.update(sessionId, (session) => {
            this.writeInto(session, pages, seen, edit)
            return tell || !sameMemo(memoPagesIn(session), pages) ? 'words' : isUnsent(session) ? 'mark' : 'quiet'
        })
        if (done) this.sendWaiting(sessionId)
        return done
    }

    /** `write` on a record that is not in the store now (a session whose end waits, decision 0036): `sendWaiting` once it is. */
    writeInto(session: TerminalSession, pages: string[], seen?: string[], edit?: MemoEdit): void {
        const stored = memoPagesIn(session)
        const target = isOld(session) ? null : hostOf(session)
        const crossed = seen !== undefined && !sameMemo(stored, seen) && (target !== null || this.writtenFromAfar.has(session.id))
        this.put(session, crossed ? mergeMemos(seen, pages, stored) : pages, { edit })
        if (target !== null) session.hostMemo = { base: baseOf(session), unsent: true }
    }

    star(sessionId: string, pages: readonly string[], index: number, on: boolean): MemoStars | null {
        let stars: MemoStars | null = null
        this.update(sessionId, (session) => {
            const stored = memoPagesIn(session)
            const at = starredPagesIn(session)
            const place = findPage(pages, index, stored)
            stars = { pages: stored, at }
            if (place === NEW_PAGE || at.includes(place) === on) return null
            putStarredPages(session, setStar(at, place, on))
            stars = { pages: stored, at: starredPagesIn(session) }
            return 'quiet'
        })
        if (stars) this.deps.starred?.(sessionId, stars)
        return stars
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    /** `editedAt`: when words that were not written here just now were; `null` when that is not known. */
    private put(session: TerminalSession, pages: readonly string[], { edit, editedAt = this.now() }: { edit?: MemoEdit; editedAt?: number | null } = {}): void {
        const had = session.memoStars !== undefined
        if (!sameMemo(memoPagesIn(session), pages)) putMemoEditedAt(session, editedAt)
        putMemoPages(session, pages, edit)
        if (had) this.deps.starred?.(session.id, { pages: memoPagesIn(session), at: starredPagesIn(session) })
    }

    sendWaiting(sessionId: string): void {
        const session = this.deps.workspaces().flatMap((w) => w.sessions ?? []).find((s) => s.id === sessionId)
        if (session && hostOf(session) && isUnsent(session)) this.sendSoon(sessionId)
    }

    /** What a host said of its sessions' memos, `undefined` from an app that does not share them, and of when they were edited. */
    take(target: string, memos: ReadonlyMap<string, string[] | undefined>, editedAt: ReadonlyMap<string, number> = new Map()): void {
        const toSend: string[] = []
        const workspaces = this.deps.workspaces()
        const told: Array<[string, TerminalSession, boolean]> = []
        for (const workspace of workspaces) {
            for (const session of workspace.sessions ?? []) {
                if (hostOf(session) !== target || !memos.has(session.id) || this.sends.has(session.id)) continue
                const theirs = memos.get(session.id)
                const mine = memoPagesIn(session)
                if (theirs === undefined) {
                    if (isOld(session)) continue
                    session.hostMemo = { old: true }
                    told.push([workspace.id, session, false])
                } else if (isUnsent(session)) {
                    if (!(session.hostMemo && 'tooLong' in session.hostMemo)) toSend.push(session.id)
                } else if (session.hostMemo && 'base' in session.hostMemo && !sameMemo(mine, session.hostMemo.base)) {
                    // changed here by a build that does not know of this (an older one, run in between)
                    session.hostMemo = { base: session.hostMemo.base, unsent: true }
                    told.push([workspace.id, session, false])
                    toSend.push(session.id)
                } else if ((session.hostMemo === undefined || isOld(session)) && !isBlankMemo(mine) && !sameMemo(mine, theirs)) {
                    // written here before memos were shared
                    session.hostMemo = { base: [''], unsent: true }
                    told.push([workspace.id, session, false])
                    toSend.push(session.id)
                } else if (session.hostMemo === undefined || isOld(session) || !sameMemo(mine, theirs)) {
                    const words = !sameMemo(mine, theirs)
                    const at = editedAt.get(session.id) ?? null
                    if (words) this.put(session, theirs, { editedAt: at })
                    else if (at !== null) putMemoEditedAt(session, at)
                    session.hostMemo = { base: theirs }
                    told.push([workspace.id, session, words])
                } else if (editedAt.has(session.id) && editedAt.get(session.id) !== session.memoEditedAt) {
                    putMemoEditedAt(session, editedAt.get(session.id)!)
                    told.push([workspace.id, session, false])
                }
            }
        }
        if (told.length) {
            this.deps.save(workspaces)
            for (const [workspaceId, session, words] of told) this.deps.changed(workspaceId, { ...session }, words)
        }
        for (const id of toSend) this.sendSoon(id)
    }

    /** Another Mac's app saves the memo of a session that runs here. The pages now, when they are not the ones it wrote from. */
    writeFromAfar(sessionId: string, pages: string[], base: string[], editedAt = this.now()): { conflict: string[] } | 'saved' | 'gone' {
        let conflict: string[] | null = null
        const done = this.update(sessionId, (session) => {
            const stored = memoPagesIn(session)
            if (!sameMemo(stored, base) && !sameMemo(stored, pages)) {
                conflict = stored
                return null
            }
            this.put(session, pages, { editedAt: Math.min(editedAt, this.now()) })
            this.writtenFromAfar.add(sessionId)
            return 'words'
        })
        return !done ? 'gone' : conflict ? { conflict } : 'saved'
    }

    /** Settles once nothing is on its way for the session (tests). */
    async settled(sessionId: string): Promise<void> {
        while (this.sends.has(sessionId)) await this.sends.get(sessionId)
    }

    private update(sessionId: string, change: (session: TerminalSession) => 'words' | 'mark' | 'quiet' | null): boolean {
        const workspaces = this.deps.workspaces()
        for (const workspace of workspaces) {
            const session = (workspace.sessions ?? []).find((s) => s.id === sessionId)
            if (!session) continue
            const what = change(session)
            if (what) this.deps.save(workspaces)
            if (what && what !== 'quiet') this.deps.changed(workspace.id, { ...session }, what === 'words')
            return true
        }
        return false
    }

    private sendSoon(sessionId: string): void {
        if (this.sends.has(sessionId)) return
        const run = this.send(sessionId).catch(() => undefined).finally(() => this.sends.delete(sessionId))
        this.sends.set(sessionId, run)
    }

    private async send(sessionId: string): Promise<void> {
        for (let i = 0; i < SENDS_IN_A_ROW; i++) {
            const session = this.deps.workspaces().flatMap((w) => w.sessions ?? []).find((s) => s.id === sessionId)
            const target = session && hostOf(session)
            if (!session || !target || !isUnsent(session)) return
            const pages = memoPagesIn(session)
            const base = baseOf(session)
            this.deps.sending(target, sessionId)
            const before = this.unanswered.get(sessionId) ?? []
            const sent = before.some((earlier) => sameMemo(earlier, pages)) ? before : [...before, pages].slice(-UNANSWERED_MAX)
            this.unanswered.set(sessionId, sent)
            const answer = await this.deps.send(target, sessionId, { pages, base, ...(session.memoEditedAt === undefined ? {} : { editedAt: session.memoEditedAt }) })
            this.unanswered.delete(sessionId)
            const error = answer.status === 200 ? null : errorIn(answer.body)
            if (answer.status === 200) {
                this.update(sessionId, (now) => {
                    now.hostMemo = sameMemo(memoPagesIn(now), pages) ? { base: pages } : { base: pages, unsent: true }
                    return 'mark'
                })
            } else if (error?.code === 'memo_changed' && isMemoPages(error.pages)) {
                const theirs = error.pages
                const own = before.some((sent) => sameMemo(sent, theirs))
                this.update(sessionId, (now) => {
                    this.put(now, mergeMemos(own ? theirs : base, memoPagesIn(now), theirs))
                    now.hostMemo = sameMemo(memoPagesIn(now), theirs) ? { base: theirs } : { base: theirs, unsent: true }
                    return 'words'
                })
            } else if (error?.code === 'no_route') {
                this.update(sessionId, (now) => {
                    now.hostMemo = { old: true }
                    return 'mark'
                })
                return
            } else if (answer.status === 413 || error?.code === 'bad_memo') {
                // this one did not get in, which says nothing of the ones before it
                if (before.length) this.unanswered.set(sessionId, before)
                this.update(sessionId, (now) => {
                    now.hostMemo = { base, unsent: true, ...(sameMemo(memoPagesIn(now), pages) ? { tooLong: true as const } : {}) }
                    return 'mark'
                })
                return
            } else {
                // opened from here, and that Mac does not list sessions of others: there is no memo of it there
                if (error?.code === 'not_found' && !session.remote?.hostOwned) {
                    this.update(sessionId, (now) => {
                        delete now.hostMemo
                        return 'mark'
                    })
                } else {
                    // not listed there: this one did not get in. Any other answer does not say, no more than one that got lost.
                    const out = error?.code === 'not_found' ? before : sent
                    if (out.length) this.unanswered.set(sessionId, out)
                }
                return
            }
        }
    }
}

function errorIn(body: Buffer): { code?: unknown; pages?: unknown } | null {
    try {
        return (JSON.parse(body.toString()) as { error?: { code?: unknown; pages?: unknown } } | null)?.error ?? null
    } catch {
        return null
    }
}
