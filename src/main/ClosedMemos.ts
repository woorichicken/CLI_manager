import type { ClosedMemo } from '../shared/closedMemos'
import { conversationOf, isSameConversation, type ConversationPlace } from '../shared/stars'
import { isEditTime, isMemoPages, memoPagesIn, mergeMemos, sameMemo, starredPagesIn, type HostMemo } from '../shared/hostMemo'
import { findPage, moveStars, NEW_PAGE, readMemoStars, setStar, type MemoEdit, type MemoStars } from '../shared/memoStars'

export const CLOSED_MEMOS_KEY = 'closedMemos'
export const CLOSED_MEMOS_MAX = 500
const LATELY_CLOSED_MAX = 50

interface MemoSession {
    id: string
    name: string
    memo?: string
    memoPages?: string[]
    memoStars?: MemoStars
    memoEditedAt?: number
    hostMemo?: HostMemo
    cliSessionId?: string
    remote?: { host: string; conversation?: { id: string } }
}

interface ClosedMemosDeps {
    store: { get(key: string): unknown; set(key: string, value: unknown): void }
    changed?: (memos: ClosedMemo[]) => void
    now?: () => number
}

const written = (pages: readonly unknown[]): string[] => pages.filter((page): page is string => typeof page === 'string' && page.trim() !== '')

function keptWith(pages: readonly unknown[], at: readonly number[]): { pages: string[]; starred?: number[] } {
    const starred = at.filter((i) => written([pages[i]]).length > 0).map((i) => written(pages.slice(0, i)).length)
    return { pages: written(pages), ...(starred.length > 0 ? { starred } : {}) }
}

/** To compare two: the same words edited and put back are the same memo. */
const undatedText = (memo: ClosedMemo | null): string => JSON.stringify({ ...memo, editedAt: undefined })

function readConversation(value: unknown): ConversationPlace | null {
    const { conversationId, remoteHost } = (value && typeof value === 'object' ? value : {}) as Partial<ConversationPlace>
    if (typeof conversationId !== 'string' || !conversationId) return null
    return { conversationId, ...(typeof remoteHost === 'string' ? { remoteHost } : {}) }
}

function readClosedMemo(value: unknown): ClosedMemo | null {
    if (!value || typeof value !== 'object') return null
    const { sessionId, name, folder, pages, closedAt, editedAt, base, starred, conversation } = value as Partial<ClosedMemo>
    if (typeof sessionId !== 'string' || !sessionId || !Array.isArray(pages)) return null
    const kept = keptWith(pages, readMemoStars({ pages, at: starred })?.at ?? [])
    if (kept.pages.length === 0) return null
    const place = readConversation(conversation)
    return {
        sessionId,
        name: typeof name === 'string' ? name : '',
        folder: typeof folder === 'string' ? folder : '',
        ...kept,
        closedAt: typeof closedAt === 'number' && Number.isFinite(closedAt) ? closedAt : 0,
        ...(isEditTime(editedAt) ? { editedAt } : {}),
        ...(isMemoPages(base) ? { base } : {}),
        ...(place ? { conversation: place } : {})
    }
}

/** Memos of closed sessions, newest first. A session opened again under its id takes its memo with it (openSession). */
export class ClosedMemos {
    /** Sessions closed this run, so the memo pad's last save, which can arrive after the close, still finds its session. */
    private readonly latelyClosed = new Map<string, { about: Omit<ClosedMemo, 'pages' | 'starred'>; whole: MemoStars }>()

    constructor(private readonly deps: ClosedMemosDeps) {}

    private now(): number {
        return (this.deps.now ?? Date.now)()
    }

    list(): ClosedMemo[] {
        const stored = this.deps.store.get(CLOSED_MEMOS_KEY)
        return Array.isArray(stored) ? stored.map(readClosedMemo).filter((memo): memo is ClosedMemo => memo !== null) : []
    }

    keep(session: MemoSession | undefined, folder: string): void {
        if (!session) return
        const pages = memoPagesIn(session)
        const shared = session.hostMemo && 'base' in session.hostMemo ? session.hostMemo : null
        // nothing unsent: whatever is kept here is what that Mac had, so its memo wins when the session shows again
        const base = shared ? (shared.unsent || !sameMemo(pages, shared.base) ? shared.base : written(pages)) : []
        const conversation = conversationOf(session)
        const about = { sessionId: session.id, name: session.name, folder, closedAt: this.now(), ...(isEditTime(session.memoEditedAt) ? { editedAt: session.memoEditedAt } : {}), ...(base.length > 0 ? { base } : {}), ...(conversation ? { conversation } : {}) }
        this.latelyClosed.delete(session.id)
        this.latelyClosed.set(session.id, { about, whole: { pages, at: starredPagesIn(session) } })
        if (this.latelyClosed.size > LATELY_CLOSED_MAX) this.latelyClosed.delete(this.latelyClosed.keys().next().value!)
        // a session closed without a memo says nothing about one kept earlier under its id
        if (written(pages).length > 0) this.put(about, pages, starredPagesIn(session))
    }

    lateSave(sessionId: string, pages: readonly string[], edit?: MemoEdit, hasEveryPage = true): boolean {
        const closed = this.latelyClosed.get(sessionId)
        if (!closed) {
            if (!edit || !hasEveryPage) return false
            const kept = this.of(sessionId)
            if (!kept) return false
            const { pages: stored, starred, ...about } = kept
            const isSeen = sameMemo(written(edit.seen), stored)
            const next = isSeen ? pages : mergeMemos(edit.seen, pages, stored)
            if (written(next).length === 0) return false
            const seenAt = edit.seen.flatMap((page, i) => (written([page]).length > 0 ? [i] : []))
            const stars = isSeen ? { pages: [...edit.seen], at: (starred ?? []).map((place) => seenAt[place]) } : { pages: stored, at: starred ?? [] }
            const at = moveStars(stars, next, edit)
            this.save(this.list().map((memo) => (memo.sessionId === sessionId ? { ...about, ...(sameMemo(written(next), stored) ? {} : { editedAt: this.now() }), ...keptWith(next, at) } : memo)))
            return true
        }
        const at = moveStars(closed.whole, pages, edit)
        if (!sameMemo(closed.whole.pages, pages)) closed.about = { ...closed.about, editedAt: this.now() }
        this.put(closed.about, pages, at)
        closed.whole = { pages: [...pages], at }
        return true
    }

    star(sessionId: string, pages: readonly string[], index: number, on: boolean): MemoStars | null {
        const memos = this.list()
        const memo = memos.find((one) => one.sessionId === sessionId)
        if (!memo) return null
        const place = findPage(pages, index, memo.pages)
        const at = memo.starred ?? []
        if (place === NEW_PAGE || at.includes(place) === on) return { pages: memo.pages, at }
        const { starred: _before, ...unstarred } = memo
        const next = setStar(at, place, on)
        this.save(memos.map((one) => (one === memo ? { ...unstarred, ...(next.length > 0 ? { starred: next } : {}) } : one)))
        const whole = this.latelyClosed.get(sessionId)?.whole
        const placeInWhole = whole?.pages.flatMap((page, i) => (written([page]).length > 0 ? [i] : []))[place]
        if (whole && placeInWhole !== undefined) whole.at = setStar(whole.at, placeInWhole, on)
        return { pages: memo.pages, at: next }
    }

    of(sessionId: string): ClosedMemo | null {
        return this.list().find((memo) => memo.sessionId === sessionId) ?? null
    }

    remove(sessionId: string): boolean {
        this.latelyClosed.delete(sessionId)
        const memos = this.list()
        const left = memos.filter((memo) => memo.sessionId !== sessionId)
        if (left.length === memos.length) return false
        this.save(left)
        return true
    }

    /** Opens a conversation again with the memo it was closed with. The closed one goes only when the session is there and holds it. */
    async openWith<Opened extends { terminalStarted: boolean }>(place: ConversationPlace, open: (readMemo: () => ClosedMemo | undefined) => Promise<Opened>): Promise<Opened> {
        let memo: ClosedMemo | undefined
        const opened = await open(() => (memo = this.closedLast(place)))
        if (memo && opened.terminalStarted && undatedText(this.of(memo.sessionId)) === undatedText(memo)) this.handOver(memo)
        return opened
    }

    /** The list has the one edited last in front, which may be of a session closed before. */
    private closedLast(place: ConversationPlace): ClosedMemo | undefined {
        return this.list().filter(({ conversation }) => conversation && isSameConversation(conversation, place)).sort((a, b) => b.closedAt - a.closedAt)[0]
    }

    /** Unlike `remove`: words typed into it that are still on their way make it a closed memo again. */
    private handOver({ pages, starred, ...about }: ClosedMemo): void {
        if (!this.latelyClosed.has(about.sessionId)) this.latelyClosed.set(about.sessionId, { about, whole: { pages, at: starred ?? [] } })
        this.save(this.list().filter((memo) => memo.sessionId !== about.sessionId))
    }

    private put(about: Omit<ClosedMemo, 'pages' | 'starred'>, pages: readonly string[], at: readonly number[]): void {
        const kept = keptWith(pages, at)
        const memos = this.list()
        const others = memos.filter((memo) => memo.sessionId !== about.sessionId)
        if (kept.pages.length === 0 && others.length === memos.length) return
        this.save(kept.pages.length === 0 ? others : [{ ...about, ...kept }, ...others].slice(0, CLOSED_MEMOS_MAX))
    }

    private save(memos: ClosedMemo[]): void {
        this.deps.store.set(CLOSED_MEMOS_KEY, memos)
        this.deps.changed?.(memos)
    }
}
