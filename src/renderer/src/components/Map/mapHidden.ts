import type { SessionRelation, TerminalSession, Workspace } from '../../../../shared/types'
import { sessionForestFor, splitTreeRelations } from '../../utils/relatedSessions'

export type MapHideUnit = 'project' | 'branch' | 'session'

export interface MapHide {
    projects: string[]
    branches: string[]
    sessions: string[]
}

export interface MapFocusSet {
    name: string
    hide: MapHide
}

export const NO_HIDE: MapHide = { projects: [], branches: [], sessions: [] }

export const MAP_FOCUS_NAME_MAX = 40

const UNIT_KEY: Record<MapHideUnit, keyof MapHide> = { project: 'projects', branch: 'branches', session: 'sessions' }

function ids(value: unknown): string[] {
    if (!Array.isArray(value)) return []
    return [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0))]
}

function hideOf(value: unknown): MapHide {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return NO_HIDE
    const raw = value as Record<string, unknown>
    return { projects: ids(raw.projects), branches: ids(raw.branches), sessions: ids(raw.sessions) }
}

function parse(raw: string | null): unknown {
    if (!raw) return null
    try {
        return JSON.parse(raw) as unknown
    } catch {
        return null
    }
}

export function readMapHide(raw: string | null): MapHide {
    return hideOf(parse(raw))
}

export function readFocusSets(raw: string | null): MapFocusSet[] {
    const value = parse(raw)
    if (!Array.isArray(value)) return []
    const sets: MapFocusSet[] = []
    for (const item of value) {
        if (!item || typeof item !== 'object') continue
        const name = typeof (item as { name?: unknown }).name === 'string' ? cleanFocusName((item as { name: string }).name) : ''
        if (!name || sets.some(set => sameName(set.name, name))) continue
        sets.push({ name, hide: hideOf((item as { hide?: unknown }).hide) })
    }
    return sets
}

export function cleanFocusName(name: string): string {
    return name.replace(/\s+/g, ' ').trim().slice(0, MAP_FOCUS_NAME_MAX)
}

function sameName(a: string, b: string): boolean {
    return a.toLocaleLowerCase() === b.toLocaleLowerCase()
}

export function hideIsEmpty(hide: MapHide): boolean {
    return hide.projects.length === 0 && hide.branches.length === 0 && hide.sessions.length === 0
}

export function withHidden(hide: MapHide, unit: MapHideUnit, id: string): MapHide {
    const key = UNIT_KEY[unit]
    if (hide[key].includes(id)) return hide
    return { ...hide, [key]: [...hide[key], id] }
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false
    const set = new Set(a)
    return b.every(id => set.has(id))
}

export function sameHide(a: MapHide, b: MapHide): boolean {
    return sameIds(a.projects, b.projects) && sameIds(a.branches, b.branches) && sameIds(a.sessions, b.sessions)
}

export function focusSetFor(sets: readonly MapFocusSet[], hide: MapHide): MapFocusSet | undefined {
    if (hideIsEmpty(hide)) return undefined
    return sets.find(set => sameHide(set.hide, hide))
}

export function savedFocusSets(sets: readonly MapFocusSet[], name: string, hide: MapHide): MapFocusSet[] {
    const clean = cleanFocusName(name)
    if (!clean) return [...sets]
    const at = sets.findIndex(set => sameName(set.name, clean))
    const entry = { name: clean, hide: { projects: [...hide.projects], branches: [...hide.branches], sessions: [...hide.sessions] } }
    if (at < 0) return [...sets, entry]
    return sets.map((set, i) => (i === at ? entry : set))
}

export function withoutFocusSet(sets: readonly MapFocusSet[], name: string): MapFocusSet[] {
    return sets.filter(set => !sameName(set.name, name))
}

export function projectOf(workspaces: readonly Workspace[], workspaceId: string): Workspace | undefined {
    const byId = new Map(workspaces.map(workspace => [workspace.id, workspace]))
    let workspace = byId.get(workspaceId)
    const seen = new Set<string>()
    while (workspace?.parentWorkspaceId && byId.has(workspace.parentWorkspaceId) && !seen.has(workspace.id)) {
        seen.add(workspace.id)
        workspace = byId.get(workspace.parentWorkspaceId)
    }
    return workspace
}

export function hiddenSessionIds(
    hide: MapHide,
    workspaces: readonly Workspace[],
    entries: Array<{ session: TerminalSession; workspace: Workspace }>,
    relations: SessionRelation[]
): Set<string> {
    const hidden = new Set<string>()
    if (hideIsEmpty(hide)) return hidden

    if (hide.projects.length > 0) {
        const projects = new Set(hide.projects)
        for (const workspace of workspaces) {
            const project = projectOf(workspaces, workspace.id)
            if (!projects.has(workspace.id) && !(project && projects.has(project.id))) continue
            for (const session of workspace.sessions ?? []) hidden.add(session.id)
        }
    }

    if (hide.branches.length > 0) {
        const { rows } = sessionForestFor(relations, entries)
        const roots = new Set(hide.branches)
        for (let at = 0; at < rows.length; at++) {
            if (!roots.has(rows[at].session.id)) continue
            hidden.add(rows[at].session.id)
            for (let i = at + 1; i < rows.length && rows[i].depth > rows[at].depth; i++) hidden.add(rows[i].session.id)
        }
        const listed = new Set(entries.map(entry => entry.session.id))
        for (const root of roots) if (listed.has(root)) hidden.add(root)
    }

    const known = new Set<string>()
    for (const workspace of workspaces) for (const session of workspace.sessions ?? []) known.add(session.id)
    for (const id of hide.sessions) if (known.has(id)) hidden.add(id)
    return hidden
}

export function withoutHiddenSessions(workspaces: Workspace[], hidden: ReadonlySet<string>, keep: string | null): Workspace[] {
    if (hidden.size === 0) return workspaces
    return workspaces.map(workspace => {
        const sessions = (workspace.sessions ?? []).filter(session => !hidden.has(session.id) || session.id === keep)
        return sessions.length === (workspace.sessions ?? []).length ? workspace : { ...workspace, sessions }
    })
}

export function bridgedRelations(relations: SessionRelation[], hidden: ReadonlySet<string>, present: ReadonlySet<string>): SessionRelation[] {
    if (hidden.size === 0) return relations
    const split = splitTreeRelations(relations, id => present.has(id))
    let edges = split.tree
    for (const id of hidden) {
        if (!present.has(id)) continue
        const up = edges.filter(edge => edge.to === id)
        const down = edges.filter(edge => edge.from === id)
        if (up.length === 0 && down.length === 0) continue
        const kept = edges.filter(edge => edge.from !== id && edge.to !== id)
        const known = new Set(kept.map(edge => `${edge.from}>${edge.to}`))
        for (const parent of up) {
            for (const child of down) {
                const key = `${parent.from}>${child.to}`
                if (parent.from === child.to || known.has(key)) continue
                known.add(key)
                kept.push({ ...child, from: parent.from })
            }
        }
        edges = kept
    }
    const aside = split.aside.filter(edge => !hidden.has(edge.from) && !hidden.has(edge.to))
    return [...edges, ...aside]
}

export function countHidden(
    hidden: ReadonlySet<string>,
    hide: MapHide,
    entries: Array<{ session: TerminalSession }>,
    centerId: string | null
): number {
    const counted = new Set<string>()
    for (const entry of entries) if (hidden.has(entry.session.id)) counted.add(entry.session.id)
    for (const id of hide.sessions) if (hidden.has(id)) counted.add(id)
    if (centerId) counted.delete(centerId)
    return counted.size
}
