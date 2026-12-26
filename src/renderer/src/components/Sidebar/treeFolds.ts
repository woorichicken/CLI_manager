import { useState } from 'react'
import { treeGuidesFor, type TreeGuide } from '../../utils/relatedSessions'
import type { TreeBranch } from './SessionItem'

/** Folded rows, by session id. A per-machine view choice like the layout itself, so it outlives a restart. */
const COLLAPSED_STORAGE_KEY = 'sidebar-session-tree-collapsed'

function readCollapsed(): Set<string> {
    try {
        const stored = JSON.parse(localStorage.getItem(COLLAPSED_STORAGE_KEY) ?? '[]')
        return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [])
    } catch {
        return new Set()
    }
}

export interface TreeFolds {
    collapsed: Set<string>
    /**
     * `present` says which saved ids still name a session: the rest are dropped, so the list does not grow forever.
     * Every view saves the same list: one that does not know all the sessions of all the Macs drops none.
     */
    toggle: (sessionId: string, present: (id: string) => boolean) => void
}

export function useTreeFolds(): TreeFolds {
    const [collapsed, setCollapsed] = useState<Set<string>>(readCollapsed)
    return {
        collapsed,
        toggle: (sessionId, present) => {
            // read again: the other views fold the same list
            const next = readCollapsed()
            if (collapsed.has(sessionId)) next.delete(sessionId)
            else next.add(sessionId)
            const kept = [...next].filter(present)
            setCollapsed(new Set(kept))
            try {
                localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(kept))
            } catch { /* storage blocked: the fold just won't survive a restart */ }
        }
    }
}

/**
 * The rows left on screen once folded rows hide what is under them. `rows` is the forest's
 * order — each session followed by everything under it, deeper — so a row's subtree is the run of
 * deeper rows after it.
 */
export function foldRows<R extends { id: string; depth: number }>(rows: readonly R[], collapsed: ReadonlySet<string>, activeSessionId: string | undefined, onToggle: (id: string) => void): Array<R & { branch: TreeBranch | null; guide: TreeGuide }> {
    const shown: Array<R & { branch: TreeBranch | null }> = []
    let i = 0
    while (i < rows.length) {
        const row = rows[i]
        let end = i + 1
        while (end < rows.length && rows[end].depth > row.depth) end++
        const hiddenCount = end - i - 1
        const folded = hiddenCount > 0 && collapsed.has(row.id)
        shown.push({
            ...row,
            branch: hiddenCount > 0
                ? {
                    collapsed: folded,
                    hiddenCount,
                    hiddenIds: folded ? rows.slice(i + 1, end).map(below => below.id) : undefined,
                    holdsActive: folded && rows.slice(i + 1, end).some(below => below.id === activeSessionId),
                    onToggle: () => onToggle(row.id)
                }
                : null
        })
        i = folded ? end : i + 1
    }
    // The guide lines follow what is on screen: a folded row has nothing shown under it.
    const guides = treeGuidesFor(shown.map(row => row.depth))
    return shown.map((row, index) => ({ ...row, guide: guides[index] }))
}
