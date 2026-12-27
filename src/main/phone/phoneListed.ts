import { unlistedSessionIds } from '../../renderer/src/utils/relatedSessions'
import { sidebarWorkspaceOrder, type SessionEntry } from '../../renderer/src/utils/sessionNavigation'
import { playgroundShown, type SessionRelation, type UserSettings, type Workspace, type WorkspaceFolder } from '../../shared/types'
import { workspacesInLoadOrder } from '../workspaceLoadOrder'

/** What the sidebar draws from, as it is stored now — not the order a window last reported, which can be older. */
export interface DrawnFrom {
    workspaces: Workspace[]
    settings: UserSettings | undefined
    folders: WorkspaceFolder[]
}

export function drawnWorkspaces({ workspaces, settings, folders }: DrawnFrom): Workspace[] {
    return sidebarWorkspaceOrder(workspacesInLoadOrder([...workspaces]), folders, settings?.showWorktrees ?? true, playgroundShown(settings))
}

/** The sessions that are rows of the phone's list: no reply thread, none that Autocron runs in the background, none a person hid. */
export function phoneListed(from: DrawnFrom, relations: SessionRelation[]): SessionEntry[] {
    const unlisted = unlistedSessionIds(relations, from.workspaces)
    return drawnWorkspaces(from).flatMap((workspace) => (workspace.sessions ?? []).filter((session) => !unlisted.has(session.id)).map((session) => ({ workspace, session })))
}
