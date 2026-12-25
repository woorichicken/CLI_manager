import type { PhoneOtherMac, PhoneOtherSession, PhoneSession, PhoneSessionState, PhoneSessionsResponse } from '../../../shared/phone'
import { sessionIdQuery } from '../utils/sessionLink'

/**
 * The phone's session list as lines to draw: the rows exactly in the order main sent them
 * (the Mac's All sessions List), with the Mac's own marks between them — a heading where a
 * session folder's sessions start (and "No folder" before the rest, once folders exist) and
 * one line under the pinned sessions of each part, as the sidebar's `dividePinned` draws it.
 */

export type ListLine =
    | {
          kind: 'folder'
          key: string
          title: string
          folderId: string | null
          /** List only: a heading a tap folds (b61af757) — «Not in a tree» is a plain label */
          collapsible?: boolean
          /** how many sessions the part holds, whether or not they are shown */
          count?: number
          collapsed?: boolean
          /** a folded part's sessions waiting for you (agent visualisation ②'s «· k waiting»); 0 when open */
          waiting?: number
      }
    | { kind: 'divider'; key: string }
    | {
          kind: 'row'
          key: string
          session: PhoneSession
          /** Tree only: levels under its root (0 = a root) */
          depth?: number
          branch?: TreeBranch | null
      }
    /** another Mac's name over its sessions (decision 0030) */
    | { kind: 'mac'; key: string; mac: PhoneOtherMac; part: string; collapsed: boolean }
    /** a session of another Mac: dimmed, read only */
    | { kind: 'other'; key: string; session: PhoneOtherSession; mac: PhoneOtherMac; depth: number; branch?: TreeBranch | null; underOwnHeading: boolean }

export interface TreeBranch {
    collapsed: boolean
    holdsActive: boolean
    count: number
    waiting: number
    error: number
    done: number
}

/** The sessions the list shows: all but reply threads (1b965ad1). */
export function listedSessions(data: PhoneSessionsResponse): PhoneSession[] {
    return data.sessions.filter((session) => !session.thread)
}

/** What a folded part is called in the saved list: a session folder's id, or this for «No folder». */
export const NO_FOLDER_PART = 'none'

/**
 * The states the status summary filters by (agent visualisation ②, the Mac sidebar's three pills). A session's
 * `state` is all the phone has to go on — the list main sends — so filtering needs no server.
 */
export type ListFilter = Extract<PhoneSessionState, 'waiting' | 'error' | 'done'>

export interface StateCounts {
    waiting: number
    error: number
    done: number
    working: number
}

/** What the summary line counts: the sessions the list shows (threads and Autocron's hidden ones left out). */
export function countStates(data: PhoneSessionsResponse): StateCounts {
    const counts: StateCounts = { waiting: 0, error: 0, done: 0, working: 0 }
    for (const session of listedSessions(data)) {
        if (session.state === 'waiting' || session.state === 'error' || session.state === 'done' || session.state === 'working') counts[session.state] += 1
    }
    return counts
}

/** `keep`: a session drawn whatever its state — its name is being changed, and a list read must not take the box away. */
const passes = (session: PhoneSession, filter: ListFilter | null, keep: string | null = null): boolean => !filter || session.state === filter || session.id === keep

/**
 * The rows with the Mac's folder headings and pinned lines between them; the order is untouched.
 * `collapsed` names the parts folded shut (b61af757, as the Mac sidebar's cbc0ee48): their heading stays
 * with its count, their rows and pinned line do not.
 */
export function listLines(data: PhoneSessionsResponse, collapsed: ReadonlySet<string> = new Set(), filter: ListFilter | null = null, keep: string | null = null): ListLine[] {
    const folderName = new Map(data.sessionFolders.map((folder) => [folder.id, folder.name]))
    const lines: ListLine[] = []
    let part: string | null | undefined
    let pinnedInPart = false
    let heading: (ListLine & { kind: 'folder' }) | null = null
    for (const session of data.sessions) {
        // a reply's thread is not a row, as in the Mac sidebar (1b965ad1); search still finds it
        if (session.thread) continue
        // the status summary's filter (agent visualisation ②): a part with no session in that state gets no heading,
        // and the heading's count is what the filter left — as the Mac sidebar draws its folders while filtering
        if (!passes(session, filter, keep)) continue
        const folderId = session.sessionFolderId && folderName.has(session.sessionFolderId) ? session.sessionFolderId : null
        if (folderId !== part) {
            part = folderId
            pinnedInPart = false
            // the Mac shows folder headings only once there are session folders; "No folder" then heads the rest
            heading = null
            if (data.sessionFolders.length > 0) {
                heading = {
                    kind: 'folder',
                    key: `folder-${folderId ?? 'none'}`,
                    title: folderId ? folderName.get(folderId)! : 'No folder',
                    folderId,
                    collapsible: true,
                    count: 0,
                    collapsed: collapsed.has(folderId ?? NO_FOLDER_PART),
                    waiting: 0
                }
                lines.push(heading)
            }
        }
        if (heading) heading.count = (heading.count ?? 0) + 1
        if (heading?.collapsed) {
            // a question in a folded folder is not missed: the heading says how many wait (the Mac's folded-branch rule)
            if (session.state === 'waiting') heading.waiting = (heading.waiting ?? 0) + 1
            continue
        }
        if (session.pinned) pinnedInPart = true
        else if (pinnedInPart) {
            // as the Mac's dividePinned: one line between the pinned sessions and the rest of a part
            lines.push({ kind: 'divider', key: `divider-${folderId ?? 'none'}` })
            pinnedInPart = false
        }
        lines.push({ kind: 'row', key: session.id, session })
    }
    // a status filter asks what needs a look on this Mac, as its counts do
    if (!filter) for (const mac of data.otherMacs ?? []) lines.push(...macLines(data, mac, mac.list, collapsed))
    return lines
}

/** What another Mac's heading is called in the saved list of folded parts. */
export const macPart = (id: string): string => `mac:${id}`

/** Another Mac's heading and its trees. Folded, this Mac's sessions among them stay. */
function macLines(data: PhoneSessionsResponse, mac: PhoneOtherMac, places: ReadonlyArray<{ id: string; depth: number }>, collapsed: ReadonlySet<string>): ListLine[] {
    if (places.length === 0 && !mac.unreachable) return []
    const part = macPart(mac.id)
    const shut = collapsed.has(part)
    const own = new Map(data.sessions.map((session) => [session.id, session]))
    const others = otherSessions(data)
    const lines: ListLine[] = [{ kind: 'mac', key: part, mac, part, collapsed: shut }]
    const open: Array<{ depth: number; kept: boolean }> = []
    for (const { id, depth } of places) {
        while (open.length > 0 && open[open.length - 1].depth >= depth) open.pop()
        const at = open.filter((level) => level.kept).length
        const session = own.get(id)
        const other = others.get(id)
        if (session) lines.push({ kind: 'row', key: id, session, depth: at })
        else if (other && !shut) lines.push({ kind: 'other', key: id, ...other, depth: at, underOwnHeading: other.mac.id === mac.id })
        open.push({ depth, kept: !!session || (!!other && !shut) })
    }
    return lines
}

function otherSessions(data: PhoneSessionsResponse): Map<string, { session: PhoneOtherSession; mac: PhoneOtherMac }> {
    return new Map((data.otherMacs ?? []).flatMap((mac) => mac.sessions.map((session) => [session.id, { session, mac }] as const)))
}

/**
 * The Mac's All sessions Tree (7c4165af) as lines: main sends the forest the sidebar draws
 * (`sessionForestFor`), so this only looks each id up — each row under its parent at its depth, then
 * «Not in a tree» and the rest, as the sidebar's SidebarSessionTree. A session gone since is skipped.
 * No tree in the response (the Mac's «Show Session Tree» off): null.
 */
export function treeLines(data: PhoneSessionsResponse, filter: ListFilter | null = null, collapsed: ReadonlySet<string> = new Set(), keep: string | null = null): ListLine[] | null {
    if (!data.tree) return null
    const byId = new Map(data.sessions.map((session) => [session.id, session]))
    const others = otherSessions(data)
    const lines: ListLine[] = []
    // The rows come depth-first, so a row's ancestors are the open levels above it. Filtering, the Mac rebuilds its
    // forest from the sessions left; the phone has only main's rows, so a kept row sits as deep as its kept
    // ancestors — a row whose lead was filtered out moves left under the nearest kept one, or to the edge. So does a row
    // whose lead was ended here: it left the sessions at once, and main's rows still have it until the next read.
    const open: Array<{ depth: number; kept: boolean }> = []
    // filtering, another Mac's rows go and this Mac's sessions among them stay
    const rows = filter ? [...data.tree.rows, ...(data.otherMacs ?? []).flatMap((mac) => mac.tree)] : data.tree.rows
    for (const { id, depth } of rows) {
        while (open.length > 0 && open[open.length - 1].depth >= depth) open.pop()
        const session = byId.get(id)
        const kept = !!session && !session.thread && passes(session, filter, keep)
        const at = open.filter((level) => level.kept).length
        if (kept) lines.push({ kind: 'row', key: id, session: session!, depth: at })
        const other = filter || session ? undefined : others.get(id)
        if (other) lines.push({ kind: 'other', key: id, ...other, depth: at, underOwnHeading: false })
        open.push({ depth, kept: kept || !!other })
    }
    const unlinked = data.tree.unlinked.flatMap((id) => (byId.has(id) && !byId.get(id)!.thread && passes(byId.get(id)!, filter, keep) ? [byId.get(id)!] : []))
    if (unlinked.length > 0 && lines.length > 0) lines.push({ kind: 'folder', key: 'tree-unlinked', title: 'Not in a tree', folderId: null })
    for (const session of unlinked) lines.push({ kind: 'row', key: session.id, session, depth: 0 })
    if (!filter) for (const mac of data.otherMacs ?? []) lines.push(...macLines(data, mac, mac.tree, collapsed))
    return lines
}

/** This Mac's sessions as the merged trees place them, another Mac's rows left out and what hung under those moved up. */
export function ownTree(data: PhoneSessionsResponse): { rows: Array<{ id: string; depth: number }>; unlinked: string[] } | null {
    const lines = treeLines(data, null, new Set((data.otherMacs ?? []).map((mac) => macPart(mac.id))))
    if (!lines) return null
    const rows: Array<{ id: string; depth: number }> = []
    const open: Array<{ depth: number; kept: boolean }> = []
    for (const line of lines) {
        if (line.kind === 'mac' || line.kind === 'folder') open.length = 0
        if (!isTreeRow(line)) continue
        const depth = line.depth ?? 0
        while (open.length > 0 && open[open.length - 1].depth >= depth) open.pop()
        if (line.kind === 'row') rows.push({ id: line.session.id, depth: open.filter((level) => level.kept).length })
        open.push({ depth, kept: line.kind === 'row' })
    }
    const unlinked = new Set(data.tree?.unlinked)
    return { rows: rows.filter((row) => !unlinked.has(row.id)), unlinked: rows.filter((row) => unlinked.has(row.id)).map((row) => row.id) }
}

type TreeRow = Extract<ListLine, { kind: 'row' | 'other' }>
const isTreeRow = (line: ListLine): line is TreeRow => line.kind === 'row' || line.kind === 'other'

/** Folds what is under a folded row; a tree ends at the next heading. */
export function foldTreeLines(lines: ListLine[], collapsed: ReadonlySet<string>, activeId: string | null = null): ListLine[] {
    const shown: ListLine[] = []
    let i = 0
    while (i < lines.length) {
        const line = lines[i]
        if (!isTreeRow(line)) {
            shown.push(line)
            i++
            continue
        }
        const depth = line.depth ?? 0
        const under: TreeRow[] = []
        for (let next = i + 1; next < lines.length; next++) {
            const below = lines[next]
            if (!isTreeRow(below) || (below.depth ?? 0) <= depth) break
            under.push(below)
        }
        const folded = under.length > 0 && collapsed.has(line.session.id)
        const count = (state: PhoneSessionState): number => (folded ? under.filter((row) => row.session.state === state).length : 0)
        shown.push({
            ...line,
            branch:
                under.length > 0
                    ? {
                          collapsed: folded,
                          holdsActive: folded && under.some((below) => below.session.id === activeId),
                          count: under.length,
                          waiting: count('waiting'),
                          error: count('error'),
                          done: count('done')
                      }
                    : null
        })
        i += 1 + (folded ? under.length : 0)
    }
    return shown
}

/**
 * The rows a search finds (1b92a570): every word of `query` in the session's name, its workspace's name
 * or its session folder's name, ignoring case. Flat — the headings would only split a short result —
 * and still in the Mac's order. An empty query is no search: null.
 */
export function searchLines(data: PhoneSessionsResponse, query: string): ListLine[] | null {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (words.length === 0) return null
    const folderName = new Map(data.sessionFolders.map((folder) => [folder.id, folder.name]))
    // The start of a session id, or a pasted session link, finds that session too (a74575ea — the sidebar's rule).
    const idPrefix = sessionIdQuery(query)
    const own = data.sessions
        .filter((session) => {
            const haystack = [session.name, session.workspaceName, session.sessionFolderId ? folderName.get(session.sessionFolderId) ?? '' : '']
                .join('\n')
                .toLowerCase()
            return words.every((word) => haystack.includes(word)) || (idPrefix !== null && session.id.toLowerCase().startsWith(idPrefix))
        })
        .map((session): ListLine => ({ kind: 'row', key: session.id, session }))
    const others = (data.otherMacs ?? []).flatMap((mac) =>
        mac.sessions
            .filter((session) => words.every((word) => `${session.name}\n${mac.name}`.toLowerCase().includes(word)) || (idPrefix !== null && session.id.toLowerCase().startsWith(idPrefix)))
            .map((session): ListLine => ({ kind: 'other', key: session.id, session, mac, depth: 0, underOwnHeading: false }))
    )
    return [...own, ...others]
}
