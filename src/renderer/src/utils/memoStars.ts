import { useSyncExternalStore } from 'react'
import { moveStars, readMemoStars, type MemoEdit, type MemoStars } from '../../../shared/memoStars'
import type { TerminalSession } from '../../../shared/types'

const heard = new Map<string, MemoStars>()
const listeners = new Set<() => void>()
let changes = 0
let listening = false

export function noteMemoStars(sessionId: string, stars: MemoStars): void {
    heard.set(sessionId, stars)
    changes++
    for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
    if (!listening && window.api?.onMemoStarred) {
        listening = true
        window.api.onMemoStarred(({ sessionId, stars }) => noteMemoStars(sessionId, stars))
    }
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

export function memoStarsOf({ id, memoStars }: Pick<TerminalSession, 'id' | 'memoStars'>): MemoStars {
    return heard.get(id) ?? readMemoStars(memoStars) ?? { pages: [], at: [] }
}

export const useMemoStarChanges = (): number => useSyncExternalStore(subscribe, () => changes)

export function saveMemoEdit(session: { id: string; workspaceId: string; memoStars?: MemoStars }, edit: MemoEdit): void {
    const pages = [...edit.pages]
    void window.api.updateSessionMemo(session.workspaceId, session.id, pages[0] ?? '', pages.slice(1), [...edit.seen], [...edit.from])
    const stars = memoStarsOf(session)
    if (stars.at.length > 0) noteMemoStars(session.id, { pages, at: moveStars(stars, pages, edit) })
}

export async function starMemoPage(sessionId: string, pages: readonly string[], index: number, on: boolean): Promise<void> {
    try {
        const stars = await window.api.starMemoPage(sessionId, [...pages], index, on)
        if (stars) noteMemoStars(sessionId, stars)
    } catch (error) {
        console.error('[memos] the star could not be saved', error)
    }
}
