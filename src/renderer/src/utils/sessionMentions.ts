import type { SessionMention } from '../../../shared/conversation'
import type { SessionRelation, TerminalSession, Workspace } from '../../../shared/types'
import { sessionTreeFor, unlistedSessionIds, type RelatedEntry } from './relatedSessions'
import { truncateGraphemes } from './middleTruncate'

/** How many sessions the `@` menu lists: the files below it keep their room. */
export const MAX_SESSION_MENTIONS = 8

/** What the transport knows about the app's sessions; App keeps it current. */
export interface SessionCatalog {
    workspaces: Workspace[]
    relations: SessionRelation[]
}

let catalog: SessionCatalog = { workspaces: [], relations: [] }
export function setSessionCatalog(next: SessionCatalog): void {
    catalog = next
}
export function getSessionCatalog(): SessionCatalog {
    return catalog
}

/**
 * The sessions the `@` menu offers for `sessionId` (89755e23). Order: what this session opened (Below, in
 * the Related window's tree order) → Beside → Above → Also related → every other session, the ones looked
 * at most recently first (`viewedIds`). The session itself, answer threads and hidden Autocron runs are left out —
 * what the sidebar leaves out (`unlistedSessionIds`). `query`: every word must be in the session's or its workspace's name, any case.
 */
export function sessionMentionsFor(input: {
    relations: SessionRelation[]
    sessionId: string
    workspaces: Workspace[]
    viewedIds?: string[]
    query?: string
    limit?: number
    /** Another Mac's bot carries no `bot` on its session here: who knows those bots says so. */
    isRemoteBot?: (session: TerminalSession) => boolean
}): SessionMention[] {
    const { relations, sessionId, workspaces, viewedIds = [], query = '', limit = MAX_SESSION_MENTIONS, isRemoteBot } = input
    const unlisted = unlistedSessionIds(relations, workspaces)
    const tree = sessionTreeFor(relations, sessionId, workspaces)
    const rows: SessionMention[] = []
    const placed = new Set<string>([sessionId, ...unlisted])
    const add = (entries: RelatedEntry[], relation: SessionMention['relation']): void => {
        for (const entry of entries) {
            if (placed.has(entry.session.id)) continue
            placed.add(entry.session.id)
            rows.push({ id: entry.session.id, name: entry.session.name, workspace: entry.workspace.name, ...(relation ? { relation } : {}), ...(entry.session.bot || isRemoteBot?.(entry.session) ? { bot: true as const } : {}) })
        }
    }
    add(tree.descendants, 'below')
    add(tree.siblings, 'beside')
    add(tree.ancestors, 'above')
    add(tree.other, 'also')

    const all = workspaces.flatMap((workspace) => (workspace.sessions ?? []).map((session) => ({ session, workspace })))
    const byId = new Map(all.map((entry) => [entry.session.id, entry]))
    const rest = [...viewedIds.map((id) => byId.get(id)), ...all].filter((entry): entry is (typeof all)[number] => entry !== undefined)
    add(rest.map((entry) => ({ ...entry, kind: 'manual' as const, at: 0 })), undefined)

    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return rows
        .filter((row) => {
            const haystack = `${row.name} ${row.workspace}`.toLowerCase()
            return words.every((word) => haystack.includes(word))
        })
        .slice(0, limit)
}

/** A longer session name is cut here (with …) so it does not swamp the message. */
export const MAX_MENTION_NAME_LENGTH = 60

/**
 * What a picked session turns into in the box: its name and a session link the message keeps. The name is
 * folded to one line with single spaces (a name with a line break or a run of spaces would break the message
 * and the link's detection) and cut at MAX_MENTION_NAME_LENGTH.
 */
export function sessionMentionText(mention: Pick<SessionMention, 'id' | 'name'>): string {
    const folded = mention.name.replace(/\s+/g, ' ').trim() || 'session'
    const name = truncateGraphemes(folded, MAX_MENTION_NAME_LENGTH)
    return `${name} (climanager://session/${mention.id.slice(0, 8)})`
}

/**
 * The name the `@` menu writes before `ref`'s link (sessionMentionText), for painting the whole mention blue
 * in the box (a9ed0f1c). A ref is a full id or its first 8+ characters; undefined when no session (or more
 * than one) starts with it.
 */
export function mentionNameFor(ref: string): string | undefined {
    const wanted = ref.toLowerCase()
    const found = catalog.workspaces.flatMap((workspace) => (workspace.sessions ?? []).filter((session) => session.id.toLowerCase().startsWith(wanted)))
    if (found.length !== 1) return undefined
    const written = sessionMentionText(found[0])
    return written.slice(0, written.lastIndexOf(' ('))
}
