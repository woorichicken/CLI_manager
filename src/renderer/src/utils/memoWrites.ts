import { useSyncExternalStore } from 'react'

/**
 * Memos written since this window loaded. App's copy of a session does not follow a memo's saves, so the memo pad and
 * the Memos tab tell each other here; `outside` is a write from elsewhere (the phone).
 */
export type MemoWriter = 'pad' | 'page' | 'outside'

export interface MemoWrite {
    seq: number
    pages: string[]
    by: MemoWriter
    /** null: not known */
    editedAt: number | null
}

const writes = new Map<string, MemoWrite>()
const listeners = new Set<() => void>()
let seq = 0
let heardOutside = false

export function noteMemoWrite(sessionId: string, pages: string[], by: MemoWriter, editedAt: number | null = Date.now()): void {
    writes.set(sessionId, { seq: ++seq, pages, by, editedAt })
    for (const listener of listeners) listener()
}

export function subscribeMemoWrites(listener: () => void): () => void {
    if (!heardOutside && typeof window !== 'undefined' && window.api?.onControlApiSession) {
        heardOutside = true
        window.api.onControlApiSession((event) => {
            if (event.type !== 'updated' || !event.memoWritten || !event.session) return
            noteMemoWrite(event.sessionId, [event.session.memo ?? '', ...(event.session.memoPages ?? [])], 'outside', event.session.memoEditedAt ?? null)
        })
    }
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

export function memoWriteOf(sessionId: string): MemoWrite | undefined {
    return writes.get(sessionId)
}

export function lastMemoWriteSeq(): number {
    return seq
}

/** Renders again on every write; read what was written with `memoWriteOf`. */
export function useMemoWriteSeq(): number {
    return useSyncExternalStore(subscribeMemoWrites, lastMemoWriteSeq)
}
