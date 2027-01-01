import { useSyncExternalStore } from 'react'
import { noteDraftFiles } from './draftStore'

export interface Attachment {
    id: number
    name: string
    size: number
    previewUrl: string | null
    state: 'attaching' | 'ready' | 'error'
    path?: string
    draftTarget?: string
    error?: string
}

const bySession = new Map<string, readonly Attachment[]>()
const NONE: readonly Attachment[] = []
const listeners = new Set<() => void>()

export function readAttachments(sessionId: string): readonly Attachment[] {
    return bySession.get(sessionId) ?? NONE
}

export function updateAttachments(sessionId: string, change: (current: readonly Attachment[]) => readonly Attachment[]): void {
    const next = change(readAttachments(sessionId))
    noteDraftFiles(sessionId, next.some((item) => item.state !== 'error'))
    if (next.length > 0) bySession.set(sessionId, next)
    else if (!bySession.delete(sessionId)) return
    for (const listener of listeners) listener()
}

export function forgetAttachments(sessionId: string): void {
    updateAttachments(sessionId, () => NONE)
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

export function useAttachments(sessionId: string): readonly Attachment[] {
    return useSyncExternalStore(subscribe, () => readAttachments(sessionId))
}
