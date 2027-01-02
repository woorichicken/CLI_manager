import { useSyncExternalStore } from 'react'
import { memoPagesIn, sameMemo } from '../../../shared/hostMemo'
import type { TerminalSession } from '../../../shared/types'

/**
 * Memos written since this window loaded. App's copy of a session does not follow a memo's saves, so the memo pad and
 * the Memos tab tell each other here; `outside` is a write from elsewhere (the phone).
 */
export type MemoWriter = 'pad' | 'page' | 'outside'

export interface MemoWrite {
    seq: number
    pages: string[]
    by: MemoWriter
}

/** When a memo's words last changed, as heard since this window loaded; `null`: not known. */
export interface MemoTime {
    seq: number
    editedAt: number | null
}

const writes = new Map<string, MemoWrite>()
const times = new Map<string, MemoTime>()
const listeners = new Set<() => void>()
let seq = 0
let heardOutside = false

function tellListeners(): void {
    for (const listener of listeners) listener()
}

/** `seen`: the pages before this edit. Saving the same words is no edit, here as in main (HostMemos). */
export function noteMemoWrite(sessionId: string, pages: string[], by: 'pad' | 'page', seen: readonly string[]): void {
    writes.set(sessionId, { seq: ++seq, pages, by })
    if (!sameMemo(seen, pages)) times.set(sessionId, { seq, editedAt: Date.now() })
    tellListeners()
}

/** Main's record of a session: new words in it, or only the time of those this window has. */
function hearSession(session: TerminalSession, isWritten: boolean): void {
    const pages = memoPagesIn(session)
    const editedAt = session.memoEditedAt ?? null
    const write = writes.get(session.id)
    if (!isWritten && ((write && !sameMemo(write.pages, pages)) || times.get(session.id)?.editedAt === editedAt)) return
    seq++
    if (isWritten) writes.set(session.id, { seq, pages, by: 'outside' })
    times.set(session.id, { seq, editedAt })
    tellListeners()
}

export function subscribeMemoWrites(listener: () => void): () => void {
    if (!heardOutside && typeof window !== 'undefined' && window.api?.onControlApiSession) {
        heardOutside = true
        window.api.onControlApiSession((event) => {
            if (event.type === 'updated' && event.session) hearSession(event.session, event.memoWritten === true)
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

export function memoTimeOf(sessionId: string): MemoTime | undefined {
    return times.get(sessionId)
}

export function lastMemoWriteSeq(): number {
    return seq
}

/** Renders again on every write; read what was written with `memoWriteOf` and `memoTimeOf`. */
export function useMemoWriteSeq(): number {
    return useSyncExternalStore(subscribeMemoWrites, lastMemoWriteSeq)
}
