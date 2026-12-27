import type { SessionScreenState } from '../../../shared/types'

/**
 * The Work tab (`app:board`): every session, by who opened it (Lead) or by what it needs (Status). Its bots, questions
 * and opened trees are in utils/work. Pure functions only — the page (components/Board) feeds them the sidebar's session tree and the
 * screen status store.
 *
 * Card order inside a lane follows the backlog's 「보드 보기」 rule: a question waiting > an error > a turn that
 * ended unseen > working > idle. Whosup (fivetaku/whosup, MIT) sorts its board the same way; no code was copied.
 */

export type BoardGroup = 'lead' | 'status'

/** Lower comes first. */
export const BOARD_STATE_ORDER: Record<SessionScreenState, number> = { waiting: 0, error: 1, done: 2, working: 3, idle: 4 }

/** One row of the sidebar's session forest (utils/relatedSessions `sessionForestFor`): a root at depth 0, each row followed by the rows under it. */
export interface BoardTreeRow {
    id: string
    depth: number
}

export interface BoardNode {
    id: string
    children: BoardNode[]
}

/** The forest's flat rows back into nodes: a row's parent is the nearest row above it one level up. */
export function treeFromRows(rows: readonly BoardTreeRow[]): BoardNode[] {
    const roots: BoardNode[] = []
    const path: BoardNode[] = []
    for (const row of rows) {
        const node: BoardNode = { id: row.id, children: [] }
        const depth = Math.max(0, Math.min(row.depth, path.length))
        path.length = depth
        if (depth === 0) roots.push(node)
        else path[depth - 1].children.push(node)
        path.push(node)
    }
    return roots
}

/** Every session under a node (not the node itself), top to bottom. */
export function descendantIds(node: BoardNode): string[] {
    const out: string[] = []
    const walk = (n: BoardNode): void => {
        for (const child of n.children) {
            out.push(child.id)
            walk(child)
        }
    }
    walk(node)
    return out
}

type StateOf = (id: string) => SessionScreenState

/** The most urgent state among a node and everything under it — a quiet worker whose helper waits sorts as waiting. */
export function urgencyOf(node: BoardNode, stateOf: StateOf): number {
    let best = BOARD_STATE_ORDER[stateOf(node.id)]
    for (const id of descendantIds(node)) best = Math.min(best, BOARD_STATE_ORDER[stateOf(id)])
    return best
}

/** Stable sort by urgency: equal urgency keeps the tree's order (the sidebar's). */
function byUrgency(nodes: readonly BoardNode[], stateOf: StateOf): BoardNode[] {
    return nodes
        .map((node, index) => ({ node, index, rank: urgencyOf(node, stateOf) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(entry => entry.node)
}

/** A card in a lane: `depth` 0 for the lead's own sessions, 1+ for the ones they opened (drawn indented). */
export interface LaneCard {
    id: string
    depth: number
}

export interface LeadLane {
    leadId: string
    cards: LaneCard[]
    /** Everything under the lead, for the lane header's progress and counts. */
    members: string[]
}

/** A chief's own sessions that opened nothing: one group beside 「Not in a tree」, not an empty lane each. */
export interface ChiefDirect {
    chiefId: string
    /** most urgent first */
    ids: string[]
}

export interface LeadBoard {
    /** Roots shown in the strip above the lanes (the sessions that opened the leads). */
    chiefs: string[]
    lanes: LeadLane[]
    /** Per chief, its sessions that opened nothing — drawn as cards after the lanes. */
    direct: ChiefDirect[]
    /** Sessions in no tree, most urgent first. */
    loose: string[]
}

function laneFor(lead: BoardNode, stateOf: StateOf): LeadLane {
    const cards: LaneCard[] = []
    const place = (nodes: readonly BoardNode[], depth: number): void => {
        for (const node of byUrgency(nodes, stateOf)) {
            cards.push({ id: node.id, depth })
            place(node.children, depth + 1)
        }
    }
    place(lead.children, 0)
    return { leadId: lead.id, cards, members: descendantIds(lead) }
}

export function mostUrgentFirst(ids: readonly string[], stateOf: StateOf): string[] {
    return ids
        .map((id, index) => ({ id, index, rank: BOARD_STATE_ORDER[stateOf(id)] }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(entry => entry.id)
}

/**
 * Group: Lead. A root whose sessions opened sessions of their own is a chief: it goes in the strip and each session
 * it opened that opened sessions too gets a lane. A root whose sessions opened nothing is a lead itself — one lane,
 * its sessions as cards. So a two-level tree (lead → workers) is one lane, not a row of empty lanes.
 *
 * A chief's own sessions that opened nothing (a worker straight under the chief) would be a lane of a header and no
 * cards; they go together as cards in one group per chief, beside 「Not in a tree」.
 *
 * A session marked role lead (decision 0015, `isLead`) is a lead whether or not it opened anything yet: under a chief
 * it gets its own lane (an empty one says so), one under a root makes that root a chief, and one in no tree at all is a
 * lane of its own after the trees rather than a card in 「Not in a tree」 (board-lead-role-1204).
 */
export function leadBoard(
    rows: readonly BoardTreeRow[],
    unlinked: readonly string[],
    stateOf: StateOf,
    isLead: (id: string) => boolean = () => false
): LeadBoard {
    const chiefs: string[] = []
    const lanes: LeadLane[] = []
    const direct: ChiefDirect[] = []
    for (const root of treeFromRows(rows)) {
        const leadsLane = (child: BoardNode): boolean => child.children.length > 0 || isLead(child.id)
        const isChief = root.children.some(leadsLane)
        if (isChief) {
            chiefs.push(root.id)
            const leaves: string[] = []
            for (const lead of root.children) {
                if (leadsLane(lead)) lanes.push(laneFor(lead, stateOf))
                else leaves.push(lead.id)
            }
            if (leaves.length > 0) direct.push({ chiefId: root.id, ids: mostUrgentFirst(leaves, stateOf) })
        } else {
            lanes.push(laneFor(root, stateOf))
        }
    }
    // a lead in no tree yet (nothing opened, nobody opened it) is still a lead: its own lane, after the trees
    for (const id of unlinked) if (isLead(id)) lanes.push({ leadId: id, cards: [], members: [] })
    return { chiefs, lanes, direct, loose: mostUrgentFirst(unlinked.filter(id => !isLead(id)), stateOf) }
}

export interface StatusColumn {
    key: 'needs' | 'done' | 'working' | 'idle'
    title: string
    states: SessionScreenState[]
    ids: string[]
}

const STATUS_COLUMNS: Array<Omit<StatusColumn, 'ids'>> = [
    { key: 'needs', title: 'Needs you', states: ['waiting', 'error'] },
    { key: 'done', title: 'Done, not seen', states: ['done'] },
    { key: 'working', title: 'Working', states: ['working'] },
    { key: 'idle', title: 'Idle', states: ['idle'] }
]

/** Group: Status. `ids` in the sidebar's order; each column puts its most urgent state first (waiting before error). */
export function statusBoard(ids: readonly string[], stateOf: StateOf): StatusColumn[] {
    return STATUS_COLUMNS.map(column => ({
        ...column,
        ids: ids
            .map((id, index) => ({ id, index, state: stateOf(id) }))
            .filter(entry => column.states.includes(entry.state))
            .sort((a, b) => BOARD_STATE_ORDER[a.state] - BOARD_STATE_ORDER[b.state] || a.index - b.index)
            .map(entry => entry.id)
    }))
}

/** A column longer than this shows its first cards and 「+N more」 (until the person opens it). */
export const STATUS_COLUMN_LIMIT = 10

export function splitMore<T>(items: readonly T[], limit: number, expanded: boolean): { shown: T[]; more: number } {
    if (expanded || items.length <= limit) return { shown: [...items], more: 0 }
    return { shown: items.slice(0, limit), more: items.length - limit }
}

/** How many of a set are in each state. */
export function countStates(ids: readonly string[], stateOf: StateOf): Record<SessionScreenState, number> {
    const counts: Record<SessionScreenState, number> = { waiting: 0, error: 0, done: 0, working: 0, idle: 0 }
    for (const id of ids) counts[stateOf(id)]++
    return counts
}

/** Lookup from id to its node. */
export function nodeIndex(roots: readonly BoardNode[]): Map<string, BoardNode> {
    const index = new Map<string, BoardNode>()
    const walk = (node: BoardNode): void => {
        index.set(node.id, node)
        node.children.forEach(walk)
    }
    roots.forEach(walk)
    return index
}

/** The lead a session sits under (the first level below a chief, or the root of a chief-less tree); null outside a tree. */
export function leadIndex(board: LeadBoard): Map<string, string> {
    const index = new Map<string, string>()
    for (const lane of board.lanes) {
        index.set(lane.leadId, lane.leadId)
        for (const id of lane.members) index.set(id, lane.leadId)
    }
    return index
}

// ---------------------------------------------------------------------------------------------------------------
// The eye menu: what a row shows. Saved in localStorage; a bad value falls back.
// ---------------------------------------------------------------------------------------------------------------

export interface BoardDisplay {
    lastLine: boolean
    counts: boolean
    leadName: boolean
    time: boolean
    agentLogo: boolean
    sessionId: boolean
    tags: boolean
    workspace: boolean
}

export const BOARD_DISPLAY_KEYS: Array<keyof BoardDisplay> = ['lastLine', 'counts', 'leadName', 'time', 'agentLogo', 'sessionId', 'tags', 'workspace']

export const DEFAULT_BOARD_DISPLAY: Readonly<BoardDisplay> = {
    lastLine: true, counts: true, leadName: true, time: true, agentLogo: false, sessionId: false, tags: false, workspace: false
}

export const BOARD_DISPLAY_KEY = 'work-display'

/** A saved value read defensively: unknown keys dropped, non-booleans and bad JSON fall back to the default. */
export function parseBoardDisplay(raw: string | null, defaults: Readonly<BoardDisplay> = DEFAULT_BOARD_DISPLAY): BoardDisplay {
    const fallback = { ...defaults }
    if (!raw) return fallback
    let parsed: unknown
    try {
        parsed = JSON.parse(raw)
    } catch {
        return fallback
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback
    const saved = parsed as Record<string, unknown>
    const out = { ...fallback }
    for (const key of BOARD_DISPLAY_KEYS) {
        if (typeof saved[key] === 'boolean') out[key] = saved[key] as boolean
    }
    return out
}

/** What the Board saved for each grouping before Work took its place; left as they are, for a way back. */
const OLD_DISPLAY_KEYS: Record<BoardGroup, string> = { lead: 'board-display-lead', status: 'board-display-status' }
const OLD_DISPLAY_DEFAULTS: Record<BoardGroup, Readonly<BoardDisplay>> = {
    lead: { ...DEFAULT_BOARD_DISPLAY, agentLogo: true, leadName: false },
    status: { ...DEFAULT_BOARD_DISPLAY, agentLogo: true, leadName: true }
}

/**
 * The Board's two saved choices as one; null when it saved none. Only what the person changed counts, and where the two
 * groupings differ, off wins: a line they took off the screen does not come back.
 */
export function displayFromOldBoard(read: (key: string) => string | null): BoardDisplay | null {
    const saved = (['lead', 'status'] as const).flatMap(group => {
        const raw = read(OLD_DISPLAY_KEYS[group])
        return raw === null ? [] : [{ display: parseBoardDisplay(raw, OLD_DISPLAY_DEFAULTS[group]), before: OLD_DISPLAY_DEFAULTS[group] }]
    })
    if (saved.length === 0) return null
    const out = { ...DEFAULT_BOARD_DISPLAY }
    for (const key of BOARD_DISPLAY_KEYS) {
        if (saved.some(({ display, before }) => display[key] !== before[key])) out[key] = saved.every(({ display }) => display[key])
    }
    return out
}

export function parseBoardGroup(raw: string | null): BoardGroup {
    return raw === 'status' ? 'status' : 'lead'
}

// ---------------------------------------------------------------------------------------------------------------
// Filters: the pills (waiting · error · not seen · working), and Filter ▾'s agents and roles. Empty = everything.
// ---------------------------------------------------------------------------------------------------------------

export type BoardStateFilter = Exclude<SessionScreenState, 'idle'>

export interface BoardFilter {
    states: BoardStateFilter[]
    /** agent names (`claude` · `codex` · `agy` · `opencode`) or `none` for a plain shell */
    agents: string[]
    /** work roles (`lead` · `work` · `talk` · `watch`) or `none` */
    roles: string[]
}

export const EMPTY_BOARD_FILTER: BoardFilter = { states: [], agents: [], roles: [] }

export interface FilterableSession {
    state: SessionScreenState
    agent: string | null
    role: string | null
}

export function matchesBoardFilter(session: FilterableSession, filter: BoardFilter): boolean {
    if (filter.states.length > 0 && !(filter.states as string[]).includes(session.state)) return false
    if (filter.agents.length > 0 && !filter.agents.includes(session.agent ?? 'none')) return false
    if (filter.roles.length > 0 && !filter.roles.includes(session.role ?? 'none')) return false
    return true
}

/** Agent ▾'s choices, always all five in this order (fb-1203 172d3f35): the agents the app knows, then a plain shell. */
export const BOARD_AGENT_CHOICES = ['claude', 'codex', 'agy', 'opencode', 'none'] as const
export type BoardAgentChoice = typeof BOARD_AGENT_CHOICES[number]

/**
 * How many sessions use each Agent ▾ choice — a session with no known agent counts as `none`. Every choice has a
 * count, 0 included: the menu lists them all and greys out the empty ones.
 */
export function countBoardAgents(agents: Iterable<string | null>): Record<BoardAgentChoice, number> {
    const counts = Object.fromEntries(BOARD_AGENT_CHOICES.map(choice => [choice, 0])) as Record<BoardAgentChoice, number>
    for (const agent of agents) {
        const choice = (BOARD_AGENT_CHOICES as readonly string[]).includes(agent ?? 'none') ? (agent ?? 'none') as BoardAgentChoice : 'none'
        counts[choice] += 1
    }
    return counts
}

export function isFilterActive(filter: BoardFilter): boolean {
    return filter.states.length > 0 || filter.agents.length > 0 || filter.roles.length > 0
}

/** Empty-state wording for the Board (fb-1205b a9c40760): only blame filters when a filter is active. */
export function boardEmptyMessage(filtered: boolean): string {
    return filtered ? 'No sessions match.' : 'No sessions yet.'
}

/** 「now」 under a minute, then minutes, hours, days — the mock's `ago`. */
export function formatAgo(at: number | undefined, now: number): string {
    if (!at || at <= 0) return ''
    const seconds = Math.max(0, Math.floor((now - at) / 1000))
    if (seconds < 60) return 'now'
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) return `${minutes}m`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours}h`
    return `${Math.floor(hours / 24)}d`
}

/** The short id on a card (`#` + the first four characters). */
export function shortSessionId(id: string): string {
    return id.replace(/[^a-z0-9]/gi, '').slice(0, 4).toLowerCase()
}
