import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SessionScreenState, Workspace, WorkspaceFolder } from '../../../../shared/types'
import { chatAgentOf } from '../../../../shared/conversation'
import { agentOfCommand, AGENT_CLIS, type AgentCli } from '../../../../shared/gettingStarted'
import { useSessionRelations } from '../../hooks/useSessionRelations'
import { useAllSessionScreenStatuses } from '../../hooks/useSessionScreenStatus'
import { useBoardPeeks } from '../../hooks/useBoardPeeks'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { sessionForestFor, unlistedSessionIds, withoutThreadSessions } from '../../utils/relatedSessions'
import { orderForAllSessions, sessionsInSidebarOrder } from '../../utils/sessionNavigation'
import {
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
    type BoardGroup
} from '../../utils/board'
import type { BoardCardModel } from './BoardCard'
import { BoardList, LeadLanes, StatusColumns } from './BoardLanes'
import { BoardToolbar } from './BoardToolbar'

/**
 * How often the cards' 「3m」 times are worked out again. They used to move with every peek; a peek that brings
 * nothing new no longer re-renders (③), so a quiet board needs its own clock. Coarser than the times themselves
 * (minutes) would let a 「now」 linger.
 */
const AGO_REFRESH_MS = 30_000

const GROUP_KEY = 'board-group'
const LAYOUT_KEY = 'board-layout'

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
    // behind the sessions it draws nothing: a status change there must not rebuild every card
    const { statuses, running } = useAllSessionScreenStatuses(active)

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

    const [clock, setClock] = useState(0)
    useEffect(() => {
        if (!active) return
        const timer = setInterval(() => setClock(tick => tick + 1), AGO_REFRESH_MS)
        return () => clearInterval(timer)
    }, [active])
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
    // `now` is read again when the peeks or the clock move; read on every render it would rebuild for nothing
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [entries, sessionById, statuses, peeks, leads, nodes, stateOf, clock])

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

    // The terminal under the page keeps no keyboard while the page is in front (as PluginTabPage).
    const root = useRef<HTMLDivElement>(null)
    usePageTabFocus(root, active)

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
            <BoardToolbar
                total={ids.length}
                counts={counts}
                filter={filter}
                onFilter={setFilter}
                layout={layout}
                onLayout={setLayout}
                group={group}
                onGroup={setGroup}
                display={display}
                onToggleDisplay={toggleDisplay}
                onResetDisplay={resetDisplay}
                agents={usedAgents}
                onClose={onClose}
            />
            {!running ? (
                // Main starts its status reader when the tab opens; until its first answer every card would read idle.
                <div className="flex-1 min-h-0 px-4 py-8 text-center text-xs text-gray-500" data-board-loading>
                    Loading…
                </div>
            ) : layout === 'list' ? (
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
