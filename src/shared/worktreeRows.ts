import type { Workspace } from './types'

export function withoutWorkspace(rows: Workspace[], id: string): Workspace[] {
    return rows.filter(row => row.id !== id).map(row => {
        if (row.parentWorkspaceId !== id) return row
        const { parentWorkspaceId: _gone, ...own } = row
        return own
    })
}
