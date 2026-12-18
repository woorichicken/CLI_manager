import { SHOW_PLAYGROUND_DEFAULT, TerminalSession, Workspace, WorkspaceFolder } from '../../../shared/types'
import { comparablePath } from './bots'

/**
 * The bot homes the sidebar knows of (its Bots section, decision 0027): a workspace at one of `all` (utils/bots
 * `botHomePaths` — the Home workspace is never one) leaves the folders and the list, with its worktrees, whether the
 * section is on or not; the ones at `shown` — the bots the section draws, in its order — come after the list.
 * Paths as utils/bots `comparablePath` gives them.
 */
export interface SidebarBotHomes {
    all: ReadonlySet<string>
    shown: readonly string[]
}

/**
 * Workspaces in the order the sidebar draws them, so Cmd+Shift+[ / ] moves to
 * the row above or below instead of jumping by an order the user never sees.
 *
 * Mirrors Sidebar/index.tsx: home, pinned, folders (in folder order), unfoldered,
 * then the bot homes the Bots section draws, then playgrounds — each top-level workspace and bot home
 * followed by its worktrees when those are shown (playgrounds only while `showPlayground`).
 * Without `botHomes` a bot's home is an ordinary workspace (All sessions, the phone).
 * `workspaces` must already be in display order (sortedWorkspaces).
 */
export function sidebarWorkspaceOrder(
    workspaces: Workspace[],
    folders: WorkspaceFolder[],
    showWorktrees: boolean,
    showPlayground = SHOW_PLAYGROUND_DEFAULT,
    botHomes?: SidebarBotHomes
): Workspace[] {
    const homeOfBot = (w: Workspace): boolean => !!botHomes && botHomes.all.size > 0 && botHomes.all.has(comparablePath(w.path))
    const isTopLevel = (w: Workspace): boolean => !w.isPlayground && !w.parentWorkspaceId && !w.isHome && !homeOfBot(w)
    const withWorktrees = (w: Workspace): Workspace[] => showWorktrees
        ? [w, ...workspaces.filter(child => child.parentWorkspaceId === w.id)]
        : [w]

    const home = workspaces.filter(w => w.isHome)
    const pinned = workspaces.filter(w => isTopLevel(w) && w.isPinned)
    const inFolders = folders.flatMap(folder =>
        workspaces.filter(w => isTopLevel(w) && !w.isPinned && w.folderId === folder.id))
    // A folderId pointing at a deleted folder renders nowhere; skip it like the sidebar does.
    const unfoldered = workspaces.filter(w => isTopLevel(w) && !w.isPinned && !w.folderId)
    const bots = (botHomes?.shown ?? []).flatMap(path =>
        workspaces.filter(w => !w.isPlayground && !w.parentWorkspaceId && !w.isHome && comparablePath(w.path) === path).slice(0, 1))
        .flatMap(withWorktrees)
    const playgrounds = showPlayground ? workspaces.filter(w => w.isPlayground) : []

    return [
        ...home,
        ...[...pinned, ...inFolders, ...unfoldered].flatMap(withWorktrees),
        ...bots,
        ...playgrounds
    ]
}

/**
 * A drag's new order for the rows it showed, merged into the whole list: the rows `kept` marks (not drawn there — a
 * bot's home) stay at their places and the others are filled in from `shown`, in its order.
 */
export function withKeptInPlace<T>(full: readonly T[], shown: readonly T[], kept: (item: T) => boolean): T[] {
    const queue = [...shown]
    const merged = full.map(item => (kept(item) ? item : queue.shift() ?? item))
    return [...merged, ...queue.filter(item => !merged.includes(item))]
}

/**
 * The tab to show after `sessionId` goes away: the one above it, or the one
 * below when it was first. Both Cmd+W and the sidebar's delete use this, so the
 * two never disagree about where the user lands.
 */
export function neighborSession(sessions: TerminalSession[], sessionId: string): TerminalSession | null {
    const index = sessions.findIndex(s => s.id === sessionId)
    if (index < 0) return null
    return sessions[index - 1] ?? sessions[index + 1] ?? null
}

/** Where closing the session on screen takes the user — see App's handleRemoveSession. */
/** `tab`: the tab beside it in the tab row (⌘W while the row is on), else as `neighbor`. */
export type SessionLanding = 'neighbor' | 'recent' | 'tab'

/** A session together with the workspace row it lives under. */
export interface SessionEntry {
    workspace: Workspace
    session: TerminalSession
}

/**
 * Every session in the order All sessions starts from (workspace order, then each workspace's own session order).
 * Bot homes are ordinary workspaces here; the Folders view's Bots section walks a row a step (utils/bots `botRowOfSession`).
 */
export function sessionsInSidebarOrder(
    workspaces: Workspace[],
    folders: WorkspaceFolder[],
    showWorktrees: boolean,
    showPlayground = SHOW_PLAYGROUND_DEFAULT
): SessionEntry[] {
    return sidebarWorkspaceOrder(workspaces, folders, showWorktrees, showPlayground)
        .flatMap(workspace => (workspace.sessions ?? []).map(session => ({ workspace, session })))
}

/**
 * The "All sessions" order: sessions the user looked at lately first (newest
 * first), then the ones never looked at in sidebar order. Ids that no longer
 * exist are ignored.
 */
export function orderByRecent(entries: SessionEntry[], recentIds: string[]): SessionEntry[] {
    const byId = new Map(entries.map(entry => [entry.session.id, entry]))
    const seen = new Set<string>()
    const recent: SessionEntry[] = []
    for (const id of recentIds) {
        const entry = byId.get(id)
        if (entry && !seen.has(id)) {
            seen.add(id)
            recent.push(entry)
        }
    }
    return [...recent, ...entries.filter(entry => !seen.has(entry.session.id))]
}

/**
 * The "All sessions" list: pinned sessions first, in sidebar order so they stay
 * where the user put them, then everything else by `orderByRecent`.
 */
export function orderForAllSessions(entries: SessionEntry[], recentIds: string[]): SessionEntry[] {
    const pinned = entries.filter(entry => entry.session.isPinned)
    const rest = entries.filter(entry => !entry.session.isPinned)
    return [...pinned, ...orderByRecent(rest, recentIds)]
}

/** The session folder an entry is listed under; a folder that no longer exists counts as none. */
export function sessionFolderOf(entry: SessionEntry, folderIds: Set<string>): string | null {
    const id = entry.session.sessionFolderId
    return id && folderIds.has(id) ? id : null
}

/**
 * The All sessions List as it is drawn top to bottom: each session folder in
 * folder order holding its sessions in list order, then the sessions in no
 * folder. `entries` must already be in list order (`orderForAllSessions`).
 * The sidebar (SidebarAllSessions) and the phone's session list both read it,
 * so the phone shows the Mac's order exactly.
 */
export function groupBySessionFolder<F extends { id: string }>(
    entries: SessionEntry[],
    sessionFolders: F[]
): { folders: Array<{ folder: F; rows: SessionEntry[] }>; unfiled: SessionEntry[] } {
    const folderIds = new Set(sessionFolders.map(folder => folder.id))
    return {
        folders: sessionFolders.map(folder => ({ folder, rows: entries.filter(entry => sessionFolderOf(entry, folderIds) === folder.id) })),
        unfiled: entries.filter(entry => sessionFolderOf(entry, folderIds) === null)
    }
}

/**
 * Where to land after closing `closingId` from the "All sessions" list: the
 * session looked at most recently before it that still exists. Null when the
 * user has looked at no other session yet.
 */
export function mostRecentOtherSession(entries: SessionEntry[], recentIds: string[], closingId: string): SessionEntry | null {
    const byId = new Map(entries.map(entry => [entry.session.id, entry]))
    for (const id of recentIds) {
        if (id === closingId) continue
        const entry = byId.get(id)
        if (entry) return entry
    }
    return null
}
