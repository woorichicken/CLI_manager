import type { PhoneRelatedResponse, PhoneRelatedRow } from '../../shared/phone'
import type { SessionRelation, Workspace } from '../../shared/types'
import { sessionTreeFor, type RelatedEntry, type TreeEntry } from '../../renderer/src/utils/relatedSessions'
import type { HostReachView } from '../../shared/hostCatalog'
import { withHostParents } from '../../renderer/src/utils/otherMacs'
import type { SessionEntry } from '../../renderer/src/utils/sessionNavigation'

/**
 * The phone's Related sheet (agent visualisation ④, phone gap): what the Mac's Map tab lists around one session —
 * «Around <session> › List», RelationTree's groups in its order (Below, Above, Beside, Also related) and its indents.
 *
 * The tree is built over `listed`, the sessions the phone's list sends as rows (threads and Autocron's background
 * sessions left out — phoneSetup listSessions), so a row is always a session the phone can open. That is where it
 * differs from the Mac, whose Around list takes every session: a reply thread shows under its parent there, not here.
 * The session asked about joins the tree even when it is not listed itself (a thread opened from a link).
 *
 * Sort is the Mac's default, Newest first: the Mac's choice lives in the renderer's localStorage, out of main's reach.
 * Pure, so it is tested without Electron. Null for no such session.
 */
export function relatedForPhone(
    relations: SessionRelation[],
    listed: ReadonlyArray<SessionEntry>,
    all: ReadonlyArray<Workspace>,
    sessionId: string,
    hosts: readonly HostReachView[] = []
): PhoneRelatedResponse | null {
    let self: SessionEntry | null = null
    for (const workspace of all) {
        const session = workspace.sessions?.find((s) => s.id === sessionId)
        if (session) {
            self = { workspace, session }
            break
        }
    }
    if (!self) return null

    const entries = listed.some((entry) => entry.session.id === sessionId) ? listed : [...listed, self]
    // sessionTreeFor reads workspaces: the listed sessions regrouped (sessionForestFor does the same)
    const grouped = new Map<string, Workspace>()
    for (const { workspace, session } of entries) {
        const holder = grouped.get(workspace.id) ?? { ...workspace, sessions: [] }
        holder.sessions = [...holder.sessions, session]
        grouped.set(workspace.id, holder)
    }
    const tree = sessionTreeFor(withHostParents(relations, entries, hosts), sessionId, [...grouped.values()], 'newest')

    const row = (entry: RelatedEntry, indent: number): PhoneRelatedRow => ({
        id: entry.session.id,
        name: entry.session.name,
        workspaceName: entry.workspace.name,
        kind: entry.kind,
        ...(entry.session.role ? { role: entry.session.role } : {}),
        indent
    })
    const deepestAbove = tree.ancestors.reduce((max, entry) => Math.max(max, entry.depth), 0)
    return {
        name: self.session.name,
        below: tree.descendants.map((entry: TreeEntry) => row(entry, entry.depth - 1)),
        // the root at the edge, each step down moves in toward this session (RelationTree)
        above: tree.ancestors.map((entry: TreeEntry) => row(entry, deepestAbove - entry.depth)),
        beside: tree.siblings.map((entry) => row(entry, 0)),
        also: tree.other.map((entry) => row(entry, 0))
    }
}
