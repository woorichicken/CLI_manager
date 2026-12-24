import React from 'react'
import { Reorder } from 'framer-motion'
import type { TerminalSession, Workspace } from '../../../../shared/types'
import type { TreeGuide } from '../../utils/relatedSessions'
import type { MergedForest, MergedRow } from '../../utils/otherMacs'
import { useHostCatalogHosts } from '../../hooks/useHostCatalog'
import { SessionItem, type TreeBranch } from './SessionItem'
import { MacGroup, OtherMacRow } from './SidebarHostCatalog'
import { foldRows, useTreeFolds } from './treeFolds'
import { SidebarSessionList } from './SidebarSessionList'

type SessionListProps = Omit<React.ComponentProps<typeof SidebarSessionList>, 'entries'>

interface SidebarSessionTreeProps {
    forest: MergedForest<{ session: TerminalSession; workspace: Workspace }>
    listProps: SessionListProps
    /**
     * Every session the sidebar lists, before the role/tag or status filter. The fold list keeps the ids of these:
     * a filtered forest holds only the matching rows, and pruning by it once forgot the folds of the rest (②).
     */
    knownIds?: ReadonlySet<string>
}

type SessionEntry = { session: TerminalSession; workspace: Workspace }
type ShownRow = MergedRow<SessionEntry> & { branch: TreeBranch | null | undefined; guide?: TreeGuide }

/**
 * The Tree layout of All sessions: each session under its parent — the session that opened it,
 * first worked in it, or that it was dragged onto — joined to it by file-tree guide lines
 * (a35f1aa1), then the sessions in no tree. A row with
 * sessions under it folds (dca55fd6); a folded row whose part holds the active session is marked
 * instead of unfolding, since the user folded it. Rows are the same SessionItem as the list —
 * click, right-click and drag-to-relate behave alike — labelled with the workspace path, cut at
 * the front so the last folder shows. Another Mac's sessions this Mac cannot open are dimmed rows in the same trees
 * (decision 0030); a tree that starts on another Mac is drawn under that Mac's name, after this Mac's.
 */
export function SidebarSessionTree({ forest, listProps, knownIds }: SidebarSessionTreeProps) {
    const { activeSessionId, sessionStatuses, hooksSettings } = listProps
    const folds = useTreeFolds()
    const otherMacs = useHostCatalogHosts()
    const drawn = new Set([...forest.rows, ...forest.macs.flatMap(group => group.rows)].map(row => row.id))
    // Not the rows a filter hides, this Mac's or another's: they keep their folds.
    const toggle = (sessionId: string): void => folds.toggle(sessionId, id =>
        knownIds?.has(id) === true || drawn.has(id) || otherMacs.some(host => host.rows.some(row => row.id === id)))
    const folded = (rows: MergedRow<SessionEntry>[]): ShownRow[] => foldRows(rows, folds.collapsed, activeSessionId, toggle)

    // SessionItem is a Reorder.Item and needs a group; the order is computed, so a drop is ignored.
    const rowGroup = (rows: ShownRow[], testId: string, inHost?: string) => (
        <Reorder.Group axis="y" values={rows.flatMap(row => row.own ? [row.own.session] : [])} onReorder={() => {}} className="space-y-0.5" data-testid={testId}>
            {rows.map(({ id, own, other, depth, branch, guide }) => {
                if (other) return <OtherMacRow key={id} session={other} depth={depth} branch={branch} guide={guide} inHost={inHost} fontSize={listProps.fontSize ?? 14} />
                const { workspace, session } = own!
                const statusInfo = sessionStatuses?.get(session.id)
                return (
                    <SessionItem
                        key={session.id}
                        session={session}
                        workspace={workspace}
                        workspaceLabel={workspace.path}
                        workspaceLabelFromEnd
                        treeDepth={depth}
                        treeBranch={branch}
                        treeGuide={guide}
                        hideDragHandle
                        isActive={activeSessionId === session.id}
                        sessionStatus={statusInfo?.status}
                        awaitingInput={statusInfo?.awaitingInput}
                        isClaudeCodeSession={statusInfo?.isClaudeCode}
                        showStatusInSidebar={hooksSettings?.enabled && hooksSettings?.claudeCode?.showInSidebar}
                        terminalPreview={listProps.terminalPreview}
                        isRenaming={listProps.renamingSessionId === session.id}
                        fontSize={listProps.fontSize}
                        onSelect={listProps.onSelect}
                        onRemove={listProps.onRemoveSession}
                        onRename={listProps.onRenameSession}
                        onContextMenu={listProps.onSessionContextMenu}
                        onRenameCancel={listProps.onRenameCancel}
                        isInSplit={listProps.splitLayout?.sessionIds.includes(session.id)}
                        onDragStartSession={listProps.onDragStartSession}
                        onDragEndSession={listProps.onDragEndSession}
                        selection={listProps.selection}
                    />
                )
            })}
        </Reorder.Group>
    )

    return (
        <div data-testid="sidebar-session-tree">
            {forest.rows.length > 0 && rowGroup(folded(forest.rows), 'session-tree-rows')}
            {forest.unlinked.length > 0 && (
                <>
                    <div
                        data-testid="session-tree-unlinked"
                        className={`${forest.rows.length > 0 ? 'mt-2' : ''} mb-0.5 px-2 py-0.5 text-[10px] uppercase tracking-wider text-gray-500`}
                        title="Nothing above or below these: no session opened them or had them dragged onto it, and none is under them."
                    >
                        Not in a tree
                    </div>
                    {/* No fold slot: these never have anything under them, and the name keeps the width. */}
                    {rowGroup(forest.unlinked.map(row => ({ ...row, branch: undefined })), 'session-tree-unlinked-rows')}
                </>
            )}
            {forest.macs.map(group => (
                <MacGroup key={group.host.hostId} group={group}>
                    {rows => rowGroup(folded(rows), 'session-tree-mac-rows', group.host.hostId)}
                </MacGroup>
            ))}
        </div>
    )
}
