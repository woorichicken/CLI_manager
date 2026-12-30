import { useCallback, useEffect, useRef, useState } from 'react'
import type { Workspace } from '../../../shared/types'

type BranchNames = ReadonlyMap<string, string>

const sameNames = (a: BranchNames, b: BranchNames): boolean =>
    a.size === b.size && [...a].every(([id, name]) => b.get(id) === name)

/**
 * The branch each workspace's folder is on, by workspace id. No entry for a folder in no repository, nor for a
 * worktree: its row shows no branch. Read again whenever the list changes, so a branch switched in a terminal shows
 * soon after. One round runs at a time: what changes during it is read by the next, and an older answer never lands
 * on a newer one.
 */
export function useWorkspaceBranches(workspaces: Workspace[]): { branchNames: BranchNames; refreshBranchNames: () => void } {
    const [branchNames, setBranchNames] = useState<BranchNames>(new Map())
    const latest = useRef(workspaces)
    const round = useRef({ running: false, wanted: false })

    const refreshBranchNames = useCallback(async () => {
        round.current.wanted = true
        if (round.current.running) return
        round.current.running = true
        while (round.current.wanted) {
            round.current.wanted = false
            const asked = latest.current.filter(workspace => !workspace.parentWorkspaceId)
            try {
                const branches = await window.api.gitCurrentBranches(asked.map(workspace => workspace.path))
                setBranchNames(shown => {
                    const names = new Map<string, string>()
                    asked.forEach(({ id }, i) => {
                        const branch = branches[i] === undefined ? shown.get(id) : branches[i]
                        if (branch != null) names.set(id, branch)
                    })
                    return sameNames(shown, names) ? shown : names
                })
            } catch (err) {
                console.error('Failed to read the branches:', err)
            }
        }
        round.current.running = false
    }, [])

    useEffect(() => {
        latest.current = workspaces
        void refreshBranchNames()
    }, [workspaces, refreshBranchNames])

    useEffect(() => window.api.onWorkspaceReadDelay?.(({ folder, retry }) => {
        if (retry && latest.current.some(w => w.path === folder)) void refreshBranchNames()
    }), [refreshBranchNames])

    return { branchNames, refreshBranchNames }
}
