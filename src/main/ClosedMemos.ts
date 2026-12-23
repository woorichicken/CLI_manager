import type { ClosedMemo } from '../shared/closedMemos'
import { isMemoPages, memoPagesIn, sameMemo, type HostMemo } from '../shared/hostMemo'

export const CLOSED_MEMOS_KEY = 'closedMemos'
export const CLOSED_MEMOS_MAX = 500
const LATELY_CLOSED_MAX = 50

interface MemoSession {
    id: string
    name: string
    memo?: string
    memoPages?: string[]
    hostMemo?: HostMemo
}

interface ClosedMemosDeps {
    store: { get(key: string): unknown; set(key: string, value: unknown): void }
    changed?: (memos: ClosedMemo[]) => void
    now?: () => number
}

const written = (pages: readonly unknown[]): string[] => pages.filter((page): page is string => typeof page === 'string' && page.trim() !== '')

function readClosedMemo(value: unknown): ClosedMemo | null {
    if (!value || typeof value !== 'object') return null
    const { sessionId, name, folder, pages, closedAt, base } = value as Partial<ClosedMemo>
    if (typeof sessionId !== 'string' || !sessionId || !Array.isArray(pages)) return null
    const kept = written(pages)
    if (kept.length === 0) return null
    return {
        sessionId,
        name: typeof name === 'string' ? name : '',
        folder: typeof folder === 'string' ? folder : '',
        pages: kept,
        closedAt: typeof closedAt === 'number' && Number.isFinite(closedAt) ? closedAt : 0,
        ...(isMemoPages(base) ? { base } : {})
    }
}

/** Memos of closed sessions, newest first. A session opened again under its id takes its memo with it (openSession). */
export class ClosedMemos {
    /** Sessions closed this run, so the memo pad's last save, which can arrive after the close, still finds its session. */
    private readonly latelyClosed = new Map<string, Omit<ClosedMemo, 'pages'>>()

    constructor(private readonly deps: ClosedMemosDeps) {}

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
        const about = { sessionId: session.id, name: session.name, folder, closedAt: (this.deps.now ?? Date.now)(), ...(base.length > 0 ? { base } : {}) }
        this.latelyClosed.delete(session.id)
        this.latelyClosed.set(session.id, about)
        if (this.latelyClosed.size > LATELY_CLOSED_MAX) this.latelyClosed.delete(this.latelyClosed.keys().next().value!)
        // a session closed without a memo says nothing about one kept earlier under its id
        if (written(pages).length > 0) this.put(about, pages)
    }

    /** False when no session of that id was closed this run. */
    lateSave(sessionId: string, pages: readonly unknown[]): boolean {
        const about = this.latelyClosed.get(sessionId)
        if (!about) return false
        this.put(about, pages)
        return true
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

    private put(about: Omit<ClosedMemo, 'pages'>, pages: readonly unknown[]): void {
        const kept = written(pages)
        const memos = this.list()
        const others = memos.filter((memo) => memo.sessionId !== about.sessionId)
        if (kept.length === 0 && others.length === memos.length) return
        this.save(kept.length === 0 ? others : [{ ...about, pages: kept }, ...others].slice(0, CLOSED_MEMOS_MAX))
    }

    private save(memos: ClosedMemo[]): void {
        this.deps.store.set(CLOSED_MEMOS_KEY, memos)
        this.deps.changed?.(memos)
    }
}
