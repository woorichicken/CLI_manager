import { useCallback, useRef, useState } from 'react'
import type { Workspace } from '../../../shared/types'

interface OpenBranchMenu {
    x: number
    y: number
    workspacePath: string
    current: string
    all: string[]
    /** Checked out in a worktree, so not to be picked here. */
    worktreeBranches: string[]
    state: 'loading' | 'ready' | 'failed'
}

interface BranchMenuOptions {
    onBranchesRead: () => void
    onCheckoutFailed: () => void
}

/** The sidebar's «Switch Branch» menu. git lists the branches when the menu opens or is refreshed, and only then. */
export function useBranchMenu({ onBranchesRead, onCheckoutFailed }: BranchMenuOptions) {
    const [menu, setMenu] = useState<OpenBranchMenu | null>(null)
    const lastAsk = useRef(0)

    const ask = async (workspacePath: string): Promise<void> => {
        const mine = ++lastAsk.current
        const branches = await window.api.gitListBranches(workspacePath).catch(() => null)
        if (mine !== lastAsk.current) return
        setMenu(open => open && (branches
            ? {
                ...open,
                current: branches.current,
                all: branches.all.filter(branch => !branch.startsWith('remotes/')),
                worktreeBranches: branches.worktreeBranches,
                state: 'ready'
            }
            : { ...open, state: 'failed' }))
        onBranchesRead()
    }

    const openAt = (x: number, y: number, workspace: Workspace): void => {
        setMenu({ x, y, workspacePath: workspace.path, current: '', all: [], worktreeBranches: [], state: 'loading' })
        void ask(workspace.path)
    }

    const refresh = (): void => {
        if (!menu) return
        setMenu({ ...menu, state: 'loading' })
        void ask(menu.workspacePath)
    }

    const checkout = async (branch: string): Promise<void> => {
        if (!menu) return
        try {
            await window.api.gitCheckout(menu.workspacePath, branch)
            onBranchesRead()
        } catch (err) {
            console.error('Failed to checkout branch:', err)
            onCheckoutFailed()
        }
    }

    const close = useCallback(() => {
        lastAsk.current++
        setMenu(null)
    }, [])

    return { menu, openAt, refresh, checkout, close }
}
