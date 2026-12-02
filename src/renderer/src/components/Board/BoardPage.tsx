import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Columns3, Eye, X } from 'lucide-react'
import type { SessionScreenState, Workspace, WorkspaceFolder } from '../../../../shared/types'
import { chatAgentOf } from '../../../../shared/conversation'
import { agentOfCommand, AGENT_CLIS, type AgentCli } from '../../../../shared/gettingStarted'
import { SESSION_WORK_ROLES, SESSION_WORK_ROLE_LABELS } from '../../../../shared/sessionLabels'
import { useSessionRelations } from '../../hooks/useSessionRelations'
import { useAllSessionScreenStatuses } from '../../hooks/useSessionScreenStatus'
import { useBoardPeeks } from '../../hooks/useBoardPeeks'
import { sessionForestFor, unlistedSessionIds, withoutThreadSessions } from '../../utils/relatedSessions'
import { orderForAllSessions, sessionsInSidebarOrder } from '../../utils/sessionNavigation'
import {
    BOARD_DISPLAY_KEYS,
    boardDisplayStorageKey,
    countStates,
    defaultBoardDisplay,
    EMPTY_BOARD_FILTER,
    filterLeadBoard,
    formatAgo,
    isFilterActive,
    leadBoard,
    leadIndex,
    matchesBoardFilter,
    nodeIndex,
    parseBoardDisplay,
    parseBoardGroup,
    statusBoard,
    subProgress,
    treeFromRows,
    type BoardDisplay,
    type BoardFilter,
    type BoardGroup,
    type BoardStateFilter
} from '../../utils/board'
import type { BoardCardModel } from './BoardCard'
import { BoardList, LeadLanes, StatusColumns } from './BoardLanes'
import { BoardMenuButton } from './BoardMenu'

const GROUP_KEY = 'board-group'
const LAYOUT_KEY = 'board-layout'

const DISPLAY_LABELS: Record<keyof BoardDisplay, { label: string; hint?: string }> = {
    statusIcon: { label: 'Status icon' },
    lastLine: { label: 'Last line', hint: 'or question' },
    agentLogo: { label: 'Agent logo' },
    time: { label: 'Time' },
    subDone: { label: 'Sub-sessions done', hint: '↳ 1/3' },
    sessionId: { label: 'Session ID', hint: '#7e61' },
    leadName: { label: 'Lead name', hint: 'By status only' },
    tags: { label: 'Tags' },
    workspace: { label: 'Workspace' },
    progressBar: { label: 'Progress bar' },
    counts: { label: 'Counts' }
}
const LANE_HEADER_KEYS: Array<keyof BoardDisplay> = ['progressBar', 'counts']

const AGENT_LABELS: Record<AgentCli | 'none', string> = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode', none: 'Shell (no agent)' }

const PILLS: Array<{ state: BoardStateFilter; label: string; tone: string }> = [
    { state: 'waiting', label: 'waiting', tone: 'text-amber-300 border-amber-400/45 bg-amber-400/10' },
    { state: 'error', label: 'error', tone: 'text-red-300 border-red-500/45 bg-red-500/10' },
    { state: 'done', label: 'not seen', tone: 'text-emerald-300 border-emerald-400/40 bg-emerald-400/[0.08]' }
]

function readStorage(key: string): string | null {
    try {
        return localStorage.getItem(key)
    } catch {
        return null
    }
}

function writeStorage(key: string, value: string | null): void {
    try {
        if (value === null) localStorage.removeItem(key)
        else localStorage.setItem(key, value)
    } catch {
        // a full or blocked storage only loses the choice
    }
}

function toggleIn<T>(list: T[], value: T): T[] {
    return list.includes(value) ? list.filter(item => item !== value) : [...list, value]
}

interface BoardPageProps {
    /** in front of the sessions; behind, it stays mounted but reads nothing */
    active: boolean
    workspaces: Workspace[]
    folders: WorkspaceFolder[]
    showWorktrees: boolean
    showPlayground: boolean
    /** shows a session (the Board goes to the back) */
    onShowSession: (id: string) => void
    onClose: () => void
}

/**
 * The Board tab (agent visualisation ③, mocks A · A' · V): every session as a card, by lead or by status. A page tab
 * like a plugin's (decision 0016): it covers the session area, the terminals stay underneath at their size.
 *
 * The sessions are the sidebar's (threads and Autocron's background sessions left out) in the sidebar's tree. States
 * come from main's status poller (the store), which runs while this tab is open even with the sidebar's dots off;
 * the last line and time from a peek every few seconds, only while the page is in front.
 */
export function BoardPage({ active, workspaces, folders, showWorktrees, showPlayground, onShowSession, onClose }: BoardPageProps): React.ReactElement {
    const relations = useSessionRelations()
    const { statuses } = useAllSessionScreenStatuses()

    const [group, setGroupState] = useState<BoardGroup>(() => parseBoardGroup(readStorage(GROUP_KEY)))
    const [layout, setLayoutState] = useState<'board' | 'list'>(() => (readStorage(LAYOUT_KEY) === 'list' ? 'list' : 'board'))
    const [display, setDisplay] = useState<BoardDisplay>(() => parseBoardDisplay(readStorage(boardDisplayStorageKey(group)), group))
    const [filter, setFilter] = useState<BoardFilter>(EMPTY_BOARD_FILTER)

    const setGroup = (next: BoardGroup): void => {
        setGroupState(next)
        writeStorage(GROUP_KEY, next)
        // each grouping keeps its own eye-menu choices
        setDisplay(parseBoardDisplay(readStorage(boardDisplayStorageKey(next)), next))
    }
    const setLayout = (next: 'board' | 'list'): void => {
        setLayoutState(next)
        writeStorage(LAYOUT_KEY, next)
    }
    const toggleDisplay = (key: keyof BoardDisplay): void => {
        setDisplay(current => {
            const next = { ...current, [key]: !current[key] }
            writeStorage(boardDisplayStorageKey(group), JSON.stringify(next))
            return next
        })
    }
    const resetDisplay = (): void => {
        writeStorage(boardDisplayStorageKey(group), null)
        setDisplay(defaultBoardDisplay(group))
    }

    // The sidebar's sessions, in its order (pinned first, as its Tree), threads and background sessions left out.
    const entries = useMemo(() => {
        const unlisted = unlistedSessionIds(relations, workspaces)
        const listed = withoutThreadSessions(workspaces, unlisted)
        return orderForAllSessions(sessionsInSidebarOrder(listed, folders, showWorktrees, showPlayground), [])
    }, [relations, workspaces, folders, showWorktrees, showPlayground])
    const ids = useMemo(() => entries.map(entry => entry.session.id), [entries])
    const sessionById = useMemo(() => new Map(entries.map(entry => [entry.session.id, entry.session])), [entries])
    const forest = useMemo(() => sessionForestFor(relations, entries), [relations, entries])
    const treeRows = useMemo(() => forest.rows.map(row => ({ id: row.session.id, depth: row.depth })), [forest])
    const nodes = useMemo(() => nodeIndex(treeFromRows(treeRows)), [treeRows])

    const peeks = useBoardPeeks(ids, active)
    const stateOf = useCallback((id: string): SessionScreenState => statuses.get(id)?.state ?? 'idle', [statuses])
    const fullLead = useMemo(() => leadBoard(treeRows, forest.unlinked.map(entry => entry.session.id), stateOf), [treeRows, forest, stateOf])
    const leads = useMemo(() => leadIndex(fullLead), [fullLead])

    const now = Date.now()
    // last render's cards: an unchanged card keeps its object, so its memoised component skips the render
    const previousCards = useRef<ReadonlyMap<string, BoardCardModel>>(new Map())
    const cards = useMemo(() => {
        const map = new Map<string, BoardCardModel>()
        for (const { session, workspace } of entries) {
            const status = statuses.get(session.id)
            const state = status?.state ?? 'idle'
            const peek = peeks.get(session.id)
            const leadId = leads.get(session.id)
            const line = state === 'waiting' && status?.question ? { line: status.question, lineKind: 'question' as const }
                : state === 'error' && status?.error ? { line: status.error, lineKind: 'error' as const }
                : { line: peek?.lastLine ?? '', lineKind: 'line' as const }
            const model: BoardCardModel = {
                id: session.id,
                name: session.name,
                state,
                ...line,
                ago: formatAgo(peek?.lastOutputAt, now),
                agent: chatAgentOf(session.cliToolName) ?? agentOfCommand(session.cliCommand ?? session.initialCommand),
                templateId: session.templateId,
                sub: subProgress(nodes.get(session.id), stateOf),
                leadName: leadId && leadId !== session.id ? sessionById.get(leadId)?.name ?? null : null,
                tags: session.tags ?? [],
                workspaceName: workspace.name
            }
            const before = previousCards.current.get(session.id)
            map.set(session.id, before && sameCard(before, model) ? before : model)
        }
        previousCards.current = map
        return map
    // `now` moves with every peek; re-reading it alone would rebuild for nothing
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [entries, sessionById, statuses, peeks, leads, nodes, stateOf])

    const passes = useCallback((id: string): boolean => {
        const card = cards.get(id)
        if (!card) return false
        return matchesBoardFilter({ state: card.state, agent: card.agent, role: sessionById.get(id)?.role ?? null }, filter)
    }, [cards, sessionById, filter])

    const counts = useMemo(() => countStates(ids, stateOf), [ids, stateOf])
    const filtered = isFilterActive(filter)
    const lead = useMemo(() => (filtered ? filterLeadBoard(fullLead, passes) : fullLead), [filtered, fullLead, passes])
    const columns = useMemo(() => statusBoard(filtered ? ids.filter(passes) : ids, stateOf), [filtered, ids, passes, stateOf])
    const listIds = useMemo(() => columns.flatMap(column => column.ids), [columns])

    const showSession = useCallback((id: string) => onShowSession(id), [onShowSession])
    // one object per choice, so the memoised cards skip the renders nothing changed for
    const laneDisplay = useMemo(() => ({ ...display, leadName: false }), [display])
    const listDisplay = useMemo(() => ({ ...display, leadName: true }), [display])

    // The terminal under the page must not keep the keyboard — nor get it back while the page is in front (as
    // PluginTabPage): focus that lands in the session area outside the page comes back to it.
    const root = useRef<HTMLDivElement>(null)
    useEffect(() => {
        if (!active) return
        const page = root.current
        page?.focus()
        const onFocusIn = (event: FocusEvent): void => {
            const target = event.target as Node | null
            if (!page || !target || page.contains(target) || !page.parentElement?.contains(target)) return
            page.focus()
        }
        document.addEventListener('focusin', onFocusIn)
        return () => document.removeEventListener('focusin', onFocusIn)
    }, [active])

    const usedAgents = useMemo(() => {
        const found = new Set<string>()
        for (const card of cards.values()) found.add(card.agent ?? 'none')
        return [...AGENT_CLIS, 'none'].filter(agent => found.has(agent)) as Array<AgentCli | 'none'>
    }, [cards])

    return (
        <div
            ref={root}
            tabIndex={-1}
            data-board-page
            data-board-group={layout === 'list' ? 'list' : group}
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden rounded-t bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            {/* wraps on a narrow window: the controls go to a second line rather than over the pills */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3.5 py-2.5 border-b border-white/10 shrink-0 min-w-0" data-board-bar>
                <Columns3 size={14} className="shrink-0 text-blue-300" />
                <b className="text-sm text-gray-100 shrink-0">Board</b>
                <span className="text-gray-500 text-xs shrink-0" data-board-total>{ids.length}</span>
                <div className="flex items-center gap-1 ml-1.5 min-w-0" data-board-pills>
                    {PILLS.map(pill => {
                        const on = filter.states.includes(pill.state)
                        return (
                            <button
                                key={pill.state}
                                type="button"
                                data-board-pill={pill.state}
                                aria-pressed={on}
                                title={on ? 'Show every session again' : `Only the sessions ${pill.state === 'done' ? 'that finished while you were not looking' : pill.state === 'waiting' ? 'waiting for you' : 'whose last turn failed'}`}
                                onClick={() => setFilter(current => ({ ...current, states: toggleIn(current.states, pill.state) }))}
                                className={`shrink-0 text-[10.5px] rounded-full px-1.5 py-px border whitespace-nowrap ${pill.tone} ${on ? 'ring-1 ring-current' : ''}`}
                            >
                                {counts[pill.state]} {pill.label}
                            </button>
                        )
                    })}
                </div>
                <div className="ml-auto flex items-center gap-1.5 shrink-0" data-board-controls>
                    <div className="flex border border-white/10 rounded-md overflow-hidden text-xs" role="radiogroup" aria-label="Layout">
                        {(['board', 'list'] as const).map(option => (
                            <button
                                key={option}
                                type="button"
                                role="radio"
                                aria-checked={layout === option}
                                data-board-layout={option}
                                onClick={() => setLayout(option)}
                                className={`px-2.5 py-[3px] ${layout === option ? 'bg-[#22222b] text-gray-100' : 'text-gray-400 hover:text-gray-200'}`}
                            >
                                {option === 'board' ? 'Board' : 'List'}
                            </button>
                        ))}
                    </div>
                    {layout === 'board' && (
                        <BoardMenuButton
                            id="group"
                            ariaLabel={`Group: ${group === 'lead' ? 'Lead' : 'Status'}`}
                            label={<>Group: <b className="text-gray-100 font-medium">{group === 'lead' ? 'Lead' : 'Status'}</b> <ChevronDown size={11} /></>}
                            kind="radio"
                            width={170}
                            sections={[{ items: [
                                { key: 'lead', label: 'Lead', checked: group === 'lead', hint: 'a lane per lead' },
                                { key: 'status', label: 'Status', checked: group === 'status', hint: 'what each needs' }
                            ] }]}
                            onToggle={key => setGroup(key === 'status' ? 'status' : 'lead')}
                        />
                    )}
                    <BoardMenuButton
                        id="agent"
                        ariaLabel="Filter by agent"
                        label={<>Agent{filter.agents.length > 0 ? ` · ${filter.agents.length}` : ''} <ChevronDown size={11} /></>}
                        kind="check"
                        active={filter.agents.length > 0}
                        width={190}
                        sections={[{ items: usedAgents.map(agent => ({ key: agent, label: AGENT_LABELS[agent], checked: filter.agents.includes(agent) })) }]}
                        onToggle={key => setFilter(current => ({ ...current, agents: toggleIn(current.agents, key) }))}
                    />
                    <BoardMenuButton
                        id="role"
                        ariaLabel="Filter by role"
                        label={<>Role{filter.roles.length > 0 ? ` · ${filter.roles.length}` : ''} <ChevronDown size={11} /></>}
                        kind="check"
                        active={filter.roles.length > 0}
                        width={170}
                        sections={[{ items: [...SESSION_WORK_ROLES, 'none' as const].map(role => ({
                            key: role,
                            label: role === 'none' ? 'No role' : SESSION_WORK_ROLE_LABELS[role],
                            checked: filter.roles.includes(role)
                        })) }]}
                        onToggle={key => setFilter(current => ({ ...current, roles: toggleIn(current.roles, key) }))}
                    />
                    <BoardMenuButton
                        id="display"
                        ariaLabel="Display — what the cards show"
                        title="Display — what the cards show"
                        label={<Eye size={14} />}
                        iconOnly
                        alignRight
                        kind="check"
                        width={250}
                        sections={[
                            { title: 'Show on cards', items: BOARD_DISPLAY_KEYS.filter(key => !LANE_HEADER_KEYS.includes(key)).map(key => ({ key, ...DISPLAY_LABELS[key], checked: display[key] })) },
                            { title: 'Lane header', items: LANE_HEADER_KEYS.map(key => ({ key, ...DISPLAY_LABELS[key], checked: display[key] })) }
                        ]}
                        onToggle={key => toggleDisplay(key as keyof BoardDisplay)}
                        footer={() => (
                            <div className="border-t border-white/10 mt-1 px-2 pt-[7px] pb-[3px] text-[11px] text-gray-500">
                                Saved for this board ·{' '}
                                <button type="button" data-board-display-reset onClick={resetDisplay} className="hover:text-gray-300 underline-offset-2 hover:underline">Reset</button>
                            </div>
                        )}
                    />
                    <button
                        type="button"
                        data-board-close
                        onClick={onClose}
                        className="p-1 rounded hover:bg-red-500/20 text-gray-400 hover:text-red-400"
                        title="Close tab"
                        aria-label="Close Board"
                    >
                        <X size={14} />
                    </button>
                </div>
            </div>
            {layout === 'list' ? (
                <BoardList ids={listIds} cards={cards} display={listDisplay} onShow={showSession} />
            ) : group === 'lead' ? (
                <LeadLanes board={lead} cards={cards} display={laneDisplay} onShow={showSession} />
            ) : (
                <StatusColumns columns={columns} cards={cards} display={display} onShow={showSession} />
            )}
        </div>
    )
}

function sameCard(a: BoardCardModel, b: BoardCardModel): boolean {
    return a.name === b.name && a.state === b.state && a.line === b.line && a.lineKind === b.lineKind && a.ago === b.ago
        && a.agent === b.agent && a.templateId === b.templateId && a.leadName === b.leadName && a.workspaceName === b.workspaceName
        && a.sub?.finished === b.sub?.finished && a.sub?.total === b.sub?.total && a.tags.join('\n') === b.tags.join('\n')
}
