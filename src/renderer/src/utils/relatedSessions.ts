import type { SessionRelation, SessionRelationKind, TerminalSession, Workspace } from '../../../shared/types'
import type { SessionWorkRole } from '../../../shared/sessionLabels'
import type { ThreadOrigin } from '../../../shared/conversation'

/**
 * Related sessions: what the session header's dialog lists for one session.
 *
 * Main keeps the relations (SessionRelations); this turns them into the three
 * groups the dialog shows. Pure, so the grouping is tested without Electron.
 */

/**
 * Sessions named like this before roles existed were opened for the user to talk in (study, discussion).
 * Read only as a fallback for a session with no role (decision 0015): names no longer carry a prefix.
 */
export const TALK_SESSION_PREFIX = '대화:'

/**
 * A session opened for the user to talk in — agents leave it open until the user asks to close it, so the Related
 * list marks it «Talk» to tell it apart from a worker. The role decides (decision 0015, the person 2026-12-04: the
 * prefixes go from session names); only a session with no role falls back to an old «대화:» name.
 */
export function isTalkSession(session: { name: string; role?: SessionWorkRole | null }): boolean {
    if (session.role) return session.role === 'talk'
    return session.name.trim().startsWith(TALK_SESSION_PREFIX)
}

export interface RelatedEntry {
    session: TerminalSession
    workspace: Workspace
    kind: SessionRelationKind
    /** When it was recorded (epoch ms). */
    at: number
}

function sessionIndex(workspaces: Workspace[]): Map<string, { session: TerminalSession; workspace: Workspace }> {
    const index = new Map<string, { session: TerminalSession; workspace: Workspace }>()
    for (const workspace of workspaces) {
        for (const session of workspace.sessions ?? []) index.set(session.id, { session, workspace })
    }
    return index
}

/**
 * Sessions that can still be added to `sessionId`'s list, filtered by a
 * case-insensitive match on the session or workspace name.
 */
export function addableSessions(
    workspaces: Workspace[],
    sessionId: string,
    relatedIds: Set<string>,
    query: string
): Array<{ session: TerminalSession; workspace: Workspace }> {
    const needle = query.trim().toLowerCase()
    return workspaces.flatMap(workspace =>
        (workspace.sessions ?? [])
            .filter(session => session.id !== sessionId && !relatedIds.has(session.id))
            .filter(session =>
                !needle ||
                session.name.toLowerCase().includes(needle) ||
                workspace.name.toLowerCase().includes(needle)
            )
            .map(session => ({ session, workspace }))
    )
}

/** How many levels the tree follows up and down; a longer chain is cut here. */
export const MAX_TREE_DEPTH = 6

export interface TreeEntry extends RelatedEntry {
    /** Levels away from the session: 1 is its parent / child, 2 the grandparent / grandchild. */
    depth: number
}

/** How the Relations tab orders the sessions on one level of the tree. */
export type RelatedOrder = 'newest' | 'oldest' | 'name' | 'viewed'

export const RELATED_ORDERS: Array<{ key: RelatedOrder; label: string }> = [
    { key: 'newest', label: 'Newest first' },
    { key: 'oldest', label: 'Oldest first' },
    { key: 'name', label: 'Name' },
    { key: 'viewed', label: 'Recently viewed' }
]

export interface SessionTree {
    /** Who opened this session, farthest first (the root of the chain on top). */
    ancestors: TreeEntry[]
    /** Sessions sharing a parent with this one. */
    siblings: TreeEntry[]
    /** What this session opened, children before their own children. */
    descendants: TreeEntry[]
    /** Related to this session, but placed under another parent in the tree (see `splitTreeRelations`). */
    other: RelatedEntry[]
}

export interface TreeRelations {
    /** The pairs the tree is made of: `from` is the parent. */
    tree: SessionRelation[]
    /** Shown pairs that lost their place in the tree to a hand-added parent. */
    aside: SessionRelation[]
}

/**
 * Which of the shown relations between `present` sessions make the tree. `from` is the parent for
 * every kind; a hand-added pair is stored as "dropped on → dragged", so the session it was dropped
 * on (or whose dialog it was added in) is the parent.
 *
 * A session with a hand-added parent sits only there: the newest hand-added pair wins over who
 * opened it and over older hand-added ones (report 9fa825e7). The pairs that lose stay related —
 * they are returned in `aside` rather than dropped.
 */
export function splitTreeRelations(relations: SessionRelation[], present: (sessionId: string) => boolean): TreeRelations {
    const shown = relations.filter(r => !r.dismissed && r.from !== r.to && present(r.from) && present(r.to))
    const handParent = new Map<string, SessionRelation>()
    for (const relation of shown) {
        if (relation.kind !== 'manual') continue
        const known = handParent.get(relation.to)
        if (!known || known.at < relation.at) handParent.set(relation.to, relation)
    }
    const split: TreeRelations = { tree: [], aside: [] }
    for (const relation of shown) {
        const winner = handParent.get(relation.to)
        if (!winner || winner === relation) split.tree.push(relation)
        else split.aside.push(relation)
    }
    return split
}

/**
 * Whether putting `childId` under `parentId` would close a loop: `parentId` is `childId` itself or
 * already sits below it in the tree. A drop like that is refused rather than stored.
 */
export function wouldMakeLoop(relations: SessionRelation[], parentId: string, childId: string, workspaces: Workspace[]): boolean {
    const index = sessionIndex(workspaces)
    return wouldMakeLoopAmong(relations, parentId, childId, id => index.has(id))
}

/** `wouldMakeLoop` over the sessions `present` says exist, for a caller that has their ids rather than the workspaces. */
export function wouldMakeLoopAmong(relations: SessionRelation[], parentId: string, childId: string, present: (sessionId: string) => boolean): boolean {
    if (parentId === childId) return true
    const parentsOf = new Map<string, string[]>()
    for (const relation of splitTreeRelations(relations, present).tree) {
        parentsOf.set(relation.to, [...(parentsOf.get(relation.to) ?? []), relation.from])
    }
    const seen = new Set<string>([parentId])
    const queue = [parentId]
    while (queue.length > 0) {
        for (const above of parentsOf.get(queue.shift()!) ?? []) {
            if (above === childId) return true
            if (seen.has(above)) continue
            seen.add(above)
            queue.push(above)
        }
    }
    return false
}

/**
 * `childId` dropped on `parentId` when that pair is already stored, but a newer hand-added parent
 * holds `childId` elsewhere — dragged back onto the session that opened it, say. These are the
 * hand-added pairs in the way: removing them puts `childId` back under `parentId`. Empty when the
 * pair is not stored or nothing is in the way.
 */
export function handParentsInTheWay(relations: SessionRelation[], parentId: string, childId: string, workspaces: Workspace[]): SessionRelation[] {
    const index = sessionIndex(workspaces)
    const shown = relations.filter(r => !r.dismissed && index.has(r.from) && index.has(r.to))
    const own = shown.find(r => r.from === parentId && r.to === childId)
    if (!own) return []
    // Any hand-added parent beats an opener; among hand-added ones the newest wins.
    // Of two with one time (both moved up when the session between closed) the first in the list wins, as in splitTreeRelations.
    const isAhead = (r: SessionRelation): boolean => r.at > own.at || (r.at === own.at && shown.indexOf(r) < shown.indexOf(own))
    return shown.filter(r => r !== own && r.kind === 'manual' && r.to === childId && (own.kind !== 'manual' || isAhead(r)))
}

/**
 * The relations around `sessionId` as one tree, built from `splitTreeRelations`: `from` is the
 * parent, a hand-added pair included. A pair that lost its place to a hand-added parent is listed
 * apart in `other`.
 *
 * A session shows once: `connected` can point both ways (A→B, B→C, C→A), so
 * the walk marks what it has placed. Below is placed first, then above, then
 * beside — in a ring the others land below. A closed session is not in
 * `workspaces`, which cuts the walk there, and what hung under it is lost.
 */
export function sessionTreeFor(
    relations: SessionRelation[],
    sessionId: string,
    workspaces: Workspace[],
    order: RelatedOrder = 'newest',
    /** Session ids the user looked at, newest first — for the 'viewed' order. */
    viewedIds: string[] = []
): SessionTree {
    const index = sessionIndex(workspaces)
    const viewedRank = new Map(viewedIds.map((id, rank) => [id, rank]))
    // Only the order within one level changes: a child stays under its parent.
    const compare = (aId: string, aAt: number, bId: string, bAt: number): number => {
        if (order === 'oldest') return aAt - bAt
        if (order === 'name') {
            const byName = index.get(aId)!.session.name.localeCompare(index.get(bId)!.session.name, undefined, { numeric: true })
            if (byName !== 0) return byName
        }
        if (order === 'viewed') {
            const aRank = viewedRank.get(aId) ?? Number.MAX_SAFE_INTEGER
            const bRank = viewedRank.get(bId) ?? Number.MAX_SAFE_INTEGER
            if (aRank !== bRank) return aRank - bRank
        }
        return bAt - aAt
    }
    const tree: SessionTree = { ancestors: [], siblings: [], descendants: [], other: [] }
    if (!index.has(sessionId)) return tree

    const split = splitTreeRelations(relations, id => index.has(id))
    const children = new Map<string, SessionRelation[]>()
    const parents = new Map<string, SessionRelation[]>()
    for (const relation of split.tree) {
        children.set(relation.from, [...(children.get(relation.from) ?? []), relation])
        parents.set(relation.to, [...(parents.get(relation.to) ?? []), relation])
    }

    const placed = new Set<string>([sessionId])
    const entryOf = (relation: SessionRelation, otherId: string, depth: number): TreeEntry => ({
        ...index.get(otherId)!,
        kind: relation.kind,
        at: relation.at,
        depth
    })
    const childOrder = (a: SessionRelation, b: SessionRelation): number => compare(a.to, a.at, b.to, b.at)
    const parentOrder = (a: SessionRelation, b: SessionRelation): number => compare(a.from, a.at, b.from, b.at)

    const walkDown = (id: string, depth: number): void => {
        if (depth > MAX_TREE_DEPTH) return
        for (const relation of [...(children.get(id) ?? [])].sort(childOrder)) {
            if (placed.has(relation.to)) continue
            placed.add(relation.to)
            tree.descendants.push(entryOf(relation, relation.to, depth))
            walkDown(relation.to, depth + 1)
        }
    }
    walkDown(sessionId, 1)

    let level = [sessionId]
    for (let depth = 1; depth <= MAX_TREE_DEPTH && level.length > 0; depth++) {
        const next: string[] = []
        for (const id of level) {
            for (const relation of [...(parents.get(id) ?? [])].sort(parentOrder)) {
                if (placed.has(relation.from)) continue
                placed.add(relation.from)
                tree.ancestors.push(entryOf(relation, relation.from, depth))
                next.push(relation.from)
            }
        }
        level = next
    }
    tree.ancestors.sort((a, b) => b.depth - a.depth || compare(a.session.id, a.at, b.session.id, b.at))

    for (const parent of tree.ancestors.filter(entry => entry.depth === 1)) {
        for (const relation of [...(children.get(parent.session.id) ?? [])].sort(childOrder)) {
            if (placed.has(relation.to)) continue
            placed.add(relation.to)
            tree.siblings.push(entryOf(relation, relation.to, 1))
        }
    }

    // What lost its place to a hand-added parent, unless the tree already shows that session.
    for (const relation of split.aside) {
        if (relation.from !== sessionId && relation.to !== sessionId) continue
        const otherId = relation.from === sessionId ? relation.to : relation.from
        if (placed.has(otherId)) continue
        placed.add(otherId)
        tree.other.push({ ...index.get(otherId)!, kind: relation.kind, at: relation.at })
    }
    tree.other.sort((a, b) => compare(a.session.id, a.at, b.session.id, b.at))
    return tree
}

/**
 * The sessions right above `sessionId` in its tree, newest first — the header's ↰ shortcut. The tree's own rule
 * (`splitTreeRelations`): a session dragged onto another by hand sits only there, so a hand-added parent replaces the
 * one that opened it. The header used to leave hand-added pairs out and showed the opener, which the Map's
 * «Around» lists as «Also related» — two screens disagreeing about the same session (r3-pr5 blind QA).
 */
export function parentSessionsOf(relations: SessionRelation[], sessionId: string, workspaces: Workspace[]): RelatedEntry[] {
    const index = sessionIndex(workspaces)
    const parents = new Map<string, RelatedEntry>()
    for (const relation of splitTreeRelations(relations, id => index.has(id)).tree) {
        if (relation.to !== sessionId) continue
        const parent = index.get(relation.from)
        if (!parent) continue
        const known = parents.get(relation.from)
        if (!known || known.at < relation.at) parents.set(relation.from, { ...parent, kind: relation.kind, at: relation.at })
    }
    return [...parents.values()].sort((a, b) => b.at - a.at)
}

export interface ForestRow {
    session: TerminalSession
    workspace: Workspace
    /** 0 for a root; 1 for what it opened, and so on. */
    depth: number
}

/** What a tree is grown from: a session, or a list row of another Mac's. */
export interface ForestEntry {
    session: { id: string }
}

export interface SessionForest<E extends ForestEntry = { session: TerminalSession; workspace: Workspace }> {
    /** Every tree, root first and each session under its parent. */
    rows: Array<E & { depth: number }>
    /** Sessions with no parent or child in the tree. */
    unlinked: E[]
}

/** Each row's parent as the rows draw it: the nearest one above, one level up. Roots are left out. */
export function parentsInForest(rows: ReadonlyArray<ForestEntry & { depth: number }>): Map<string, string> {
    const parents = new Map<string, string>()
    const open: string[] = []
    for (const { session, depth } of rows) {
        if (depth > 0) parents.set(session.id, open[depth - 1])
        open[depth] = session.id
    }
    return parents
}

/**
 * Every listed session as trees, for the sidebar's All sessions view. Each tree
 * follows the descendant rules of `sessionTreeFor` for its root: the
 * same parents (a hand-added one winning), the depth limit, removed pairs left out.
 *
 * The order does not follow what the user looks at, so a click never moves rows (report d44191ed):
 * roots and the unlinked rows keep the order of `entries`, children come oldest relation first.
 * A session shows once: met again under a later root, it is skipped with what hangs under it
 * there. What no root reaches — a ring has no root, the depth limit cuts a long chain — starts a
 * tree of its own.
 */
export function sessionForestFor<E extends ForestEntry>(
    relations: SessionRelation[],
    entries: E[]
): SessionForest<E> {
    const listed = new Map(entries.map(entry => [entry.session.id, entry]))
    const children = new Map<string, SessionRelation[]>()
    const hasParent = new Set<string>()
    for (const relation of splitTreeRelations(relations, id => listed.has(id)).tree) {
        const siblings = children.get(relation.from)
        if (siblings) siblings.push(relation)
        else children.set(relation.from, [relation])
        hasParent.add(relation.to)
    }
    for (const siblings of children.values()) {
        if (siblings.length > 1) siblings.sort((a, b) => a.at - b.at)
    }

    const rows: Array<E & { depth: number }> = []
    const placed = new Set<string>()
    const plant = (rootId: string): void => {
        const seenFromRoot = new Set<string>()
        const visit = (id: string, depth: number, underPlaced: boolean): void => {
            if (seenFromRoot.has(id)) return
            seenFromRoot.add(id)
            const skipBranch = underPlaced || placed.has(id)
            if (!skipBranch) {
                placed.add(id)
                rows.push({ ...listed.get(id)!, depth })
            }
            if (depth === MAX_TREE_DEPTH) return
            for (const child of children.get(id) ?? []) visit(child.to, depth + 1, skipBranch)
        }
        visit(rootId, 0, false)
    }
    for (const { session } of entries) {
        if (children.has(session.id) && !hasParent.has(session.id) && !placed.has(session.id)) plant(session.id)
    }
    for (const { session } of entries) {
        if (hasParent.has(session.id) && !placed.has(session.id)) plant(session.id)
    }
    return { rows, unlinked: entries.filter(entry => !placed.has(entry.session.id)) }
}

/** The lines of a file tree that join a Tree row to the rows around it (report a35f1aa1). */
export interface TreeGuide {
    /** Levels above the row's own (1 … depth − 1) whose line runs on past it: that ancestor has a sibling further down. */
    through: number[]
    /** Another row follows at this depth under the same parent: ├ rather than └. Always false for a root. */
    continues: boolean
    /** The next row is a child of this one, so a line runs down from under its fold button. */
    opensDown: boolean
}

/**
 * The guide lines of the rows on screen, from their depths alone. `depths` is the forest's order
 * with folded parts left out — each row followed by the rows under it — so a level's line runs on
 * past a row exactly when the next row at that level or shallower is at that level.
 */
export function treeGuidesFor(depths: readonly number[]): TreeGuide[] {
    return depths.map((depth, i) => {
        const runsOn = (level: number): boolean => {
            for (let next = i + 1; next < depths.length; next++) {
                if (depths[next] < level) return false
                if (depths[next] === level) return true
            }
            return false
        }
        const through: number[] = []
        for (let level = 1; level < depth; level++) if (runsOn(level)) through.push(level)
        return { through, continues: depth > 0 && runsOn(depth), opensDown: depths[i + 1] === depth + 1 }
    })
}

/**
 * Sessions that are a reply's thread: a fork opened from an answer with «Reply in thread» (an
 * `opened` relation that carries the reply's anchor — the same test as main's chatThreads.ts).
 * The sidebar's session lists leave them out (1b965ad1 — they read as stray sessions there);
 * they live under the reply, in the thread pane and in the Threads list, and search still finds
 * them. A fork without an anchor, or a session a lead opened, is an ordinary session.
 */
export function threadSessionIds(relations: SessionRelation[]): Set<string> {
    const ids = new Set<string>()
    for (const relation of relations) {
        if (!relation.dismissed && relation.kind === 'opened' && relation.anchor) ids.add(relation.to)
    }
    return ids
}

/** Each reply thread's parent and the moment it split off, by the thread's id; a parent that is gone gives none. */
export function threadOriginsOf(relations: SessionRelation[], workspaces: Workspace[]): Map<string, ThreadOrigin> {
    const names = new Map(workspaces.flatMap((workspace) => (workspace.sessions ?? []).map((session) => [session.id, session.name] as const)))
    const origins = new Map<string, ThreadOrigin>()
    for (const relation of relations) {
        const parentName = names.get(relation.from)
        if (relation.dismissed || relation.kind !== 'opened' || !relation.anchor || parentName === undefined) continue
        origins.set(relation.to, { parentId: relation.from, parentName, forkedAt: relation.at })
    }
    return origins
}

/**
 * Every session the session lists leave out: reply threads, sessions Autocron runs in the background
 * (TerminalSession.hidden, until a person opens one — another Mac's: hostHidden), and those a person hid (putAway).
 * Search still finds them, and the one on screen keeps
 * its row (withoutThreadSessions). The phone list follows the same set (phoneSetup.ts).
 */
export function unlistedSessionIds(relations: SessionRelation[], workspaces: Workspace[]): Set<string> {
    const ids = threadSessionIds(relations)
    for (const workspace of workspaces) {
        for (const session of workspace.sessions ?? []) if (session.hidden || session.hostHidden || session.putAway) ids.add(session.id)
    }
    return ids
}

/**
 * The workspaces as the sidebar lists them: thread sessions out, except those on screen (`onScreen`:
 * the active session, split panes) — a thread looked at keeps its row, so the selection, ⌘[ ] and
 * ⌘W do not lose it. Workspaces without a hidden thread keep their identity (memoised rows do not
 * re-render).
 */
export function withoutThreadSessions(workspaces: Workspace[], threadIds: ReadonlySet<string>, onScreen: ReadonlyArray<string | null | undefined> = []): Workspace[] {
    if (threadIds.size === 0) return workspaces
    const hides = (id: string): boolean => threadIds.has(id) && !onScreen.includes(id)
    return workspaces.map((workspace) =>
        (workspace.sessions ?? []).some((session) => hides(session.id))
            ? { ...workspace, sessions: workspace.sessions.filter((session) => !hides(session.id)) }
            : workspace
    )
}

/**
 * The sessions under `sessionId` as the sidebar's Tree draws them, children before their own children (fb-1204b
 * e2cc5193): what ending it asks about. `entries` are the sidebar's listed sessions in its order (PR #291 review 1 —
 * hidden worktrees, the Playground when hidden, reply threads and Autocron's background sessions are not among them),
 * and the forest is the Tree's own (`sessionForestFor`): a session with two parents counts under the one the Tree puts
 * it under, never under both (review 5). A chain cut by the depth limit starts a tree of its own in the forest, so
 * what lies past the limit is not «under» it here either — as the Tree shows it.
 */
export function sessionsBelow(
    relations: SessionRelation[],
    sessionId: string,
    entries: Array<{ session: TerminalSession; workspace: Workspace }>
): ForestRow[] {
    const { rows } = sessionForestFor(relations, entries)
    const at = rows.findIndex(row => row.session.id === sessionId)
    if (at < 0) return []
    const below: ForestRow[] = []
    for (let i = at + 1; i < rows.length && rows[i].depth > rows[at].depth; i++) below.push(rows[i])
    return below
}
