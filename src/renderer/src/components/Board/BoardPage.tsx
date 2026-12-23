import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SessionScreenState, Workspace, WorkspaceFolder } from '../../../../shared/types'
import { chatAgentOf, type ChatPreferences } from '../../../../shared/conversation'
import { agentOfCommand } from '../../../../shared/gettingStarted'
import { parseSessionWorkRole } from '../../../../shared/sessionLabels'
import { useSessionRelations } from '../../hooks/useSessionRelations'
import { useAllSessionScreenStatuses } from '../../hooks/useSessionScreenStatus'
import { AGO_REFRESH_MS, useBoardPeeks } from '../../hooks/useBoardPeeks'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { sessionForestFor, unlistedSessionIds, withoutThreadSessions } from '../../utils/relatedSessions'
import { orderForAllSessions, sessionsInSidebarOrder } from '../../utils/sessionNavigation'
import {
    boardDisplayStorageKey,
    countBoardAgents,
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
import { LeadLanes, StatusColumns } from './BoardLanes'
import { requestPageSessionMenu } from '../PageSessionMenu'
import { SessionPeekPanel } from '../SessionPeekPanel'
import { useBotFaces } from '../../hooks/useBotFaces'
import { otherLayerOpen } from '../../utils/pageEscapeLayers'
import { BoardToolbar } from './BoardToolbar'

const GROUP_KEY = 'board-group'
// `board-layout` (Board | List) is no longer read: the List view went (fb-1203 fbb437b1), so a saved `list` opens the board.

/** What a right-click on the Board opens the session menu for: a card, a lane's lead, a chief's row. */
const SESSION_TARGET = '[data-board-card], [data-board-lane-head], [data-board-chief]'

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
    /** shows a session (the Board goes to the back) — Enter on a card, «Go to session» in its panel */
    onShowSession: (id: string) => void
    /** the session panel's chat (fb-1203 cd60f1da): the terminals' font size and the Chat settings */
    fontSize?: number
    chatPreferences?: ChatPreferences
    onRenameSession?: (id: string, name: string) => Promise<boolean>
    onSessionLink?: (uri: string) => void
    /** The session the panel beside the Board shows, or null — ⌘W ends that session while the panel is open (fb-1204b 63e93f3f). */
    onPeekChange?: (sessionId: string | null) => void
}

/**
 * The Board tab (agent visualisation ③, mocks A · A' · V): every session as a card, by lead or by status. A page tab
 * like a plugin's (decision 0016): it covers the session area, the terminals stay underneath at their size.
 *
 * The sessions are the sidebar's (threads and Autocron's background sessions left out) in the sidebar's tree. States
 * come from main's status poller (the store), which runs while this tab is open even with the sidebar's dots off;
 * the last line and time from a peek every few seconds, only while the page is in front.
 */
export function BoardPage({ active, workspaces, folders, showWorktrees, showPlayground, onShowSession, fontSize, chatPreferences, onRenameSession, onSessionLink, onPeekChange }: BoardPageProps): React.ReactElement {
    const relations = useSessionRelations()
    // behind the sessions it draws nothing: a status change there must not rebuild every card
    const { statuses, running } = useAllSessionScreenStatuses(active)

    const [group, setGroupState] = useState<BoardGroup>(() => parseBoardGroup(readStorage(GROUP_KEY)))
    const [display, setDisplay] = useState<BoardDisplay>(() => parseBoardDisplay(readStorage(boardDisplayStorageKey(group)), group))
    const [filter, setFilter] = useState<BoardFilter>(EMPTY_BOARD_FILTER)

    const setGroup = (next: BoardGroup): void => {
        setGroupState(next)
        writeStorage(GROUP_KEY, next)
        // each grouping keeps its own eye-menu choices
        setDisplay(parseBoardDisplay(readStorage(boardDisplayStorageKey(next)), next))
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
    // a session marked lead (0015) has its own lane even before it opens anything (board-lead-role-1204)
    const isLead = useCallback((id: string): boolean => parseSessionWorkRole(sessionById.get(id)?.role) === 'lead', [sessionById])
    const fullLead = useMemo(() => leadBoard(treeRows, forest.unlinked.map(entry => entry.session.id), stateOf, isLead), [treeRows, forest, stateOf, isLead])
    const leads = useMemo(() => leadIndex(fullLead), [fullLead])

    const botFaces = useBotFaces()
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
                : state === 'working' && status?.retry ? { line: status.retry, lineKind: 'error' as const }
                : { line: peek?.lastLine ?? '', lineKind: 'line' as const }
            const model: BoardCardModel = {
                id: session.id,
                name: botFaces.titleOf(session),
                bot: botFaces.faceOf(session),
                state,
                ...line,
                ago: formatAgo(peek?.lastOutputAt, now),
                agent: chatAgentOf(session.cliToolName) ?? session.remote?.conversation?.agent ?? agentOfCommand(session.cliCommand ?? session.initialCommand ?? session.remote?.command),
                templateId: session.templateId,
                sub: subProgress(nodes.get(session.id), stateOf),
                leadName: leadId && leadId !== session.id ? (lead => lead ? botFaces.titleOf(lead) : null)(sessionById.get(leadId)) : null,
                tags: session.tags ?? [],
                workspaceName: workspace.name,
                remoteHost: session.remote?.host,
                remoteCwd: session.remote?.cwd,
                ...(peek?.state === 'exited' ? { exited: true } : {})
            }
            const before = previousCards.current.get(session.id)
            map.set(session.id, before && sameCard(before, model) ? before : model)
        }
        previousCards.current = map
        return map
    // `now` is read again when the peeks or the clock move; read on every render it would rebuild for nothing
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [entries, sessionById, statuses, peeks, leads, nodes, stateOf, clock, botFaces])

    const passes = useCallback((id: string): boolean => {
        const card = cards.get(id)
        if (!card) return false
        return matchesBoardFilter({ state: card.state, agent: card.agent, role: sessionById.get(id)?.role ?? null }, filter)
    }, [cards, sessionById, filter])

    const counts = useMemo(() => countStates(ids, stateOf), [ids, stateOf])
    const filtered = isFilterActive(filter)
    const lead = useMemo(() => (filtered ? filterLeadBoard(fullLead, passes) : fullLead), [filtered, fullLead, passes])
    const columns = useMemo(() => statusBoard(filtered ? ids.filter(passes) : ids, stateOf), [filtered, ids, passes, stateOf])

    // A click opens the session beside the Board (fb-1203 cd60f1da: going there made the Board hard to use); Enter
    // still goes to it, as «Go to session» does. One stable function: the App passes a new onShowSession each render,
    // and the memoised cards would all render again with it.
    const [peekId, setPeekId] = useState<string | null>(null)
    const onShowSessionRef = useRef(onShowSession)
    onShowSessionRef.current = onShowSession
    const showSession = useCallback((id: string, byKeyboard: boolean) => {
        if (byKeyboard) {
            setPeekId(null)
            onShowSessionRef.current(id)
        } else {
            setPeekId(id)
        }
    }, [])
    const peekSession = peekId ? sessionById.get(peekId) ?? null : null
    // the session ended or left the Board's list: its panel goes with it
    useEffect(() => {
        if (peekId && !peekSession) setPeekId(null)
    }, [peekId, peekSession])
    // the Board went behind (a session came on screen by any path): back on it, no panel (#262 review 5)
    useEffect(() => {
        if (!active) setPeekId(null)
    }, [active])
    // The App's ⌘W reads the panel drawn now: the one in front, for a session still listed (fb-1204b 63e93f3f).
    const onPeekChangeRef = useRef(onPeekChange)
    onPeekChangeRef.current = onPeekChange
    const shownPeekId = active && peekSession ? peekSession.id : null
    useEffect(() => {
        onPeekChangeRef.current?.(shownPeekId)
    }, [shownPeekId])
    useEffect(() => () => onPeekChangeRef.current?.(null), [])
    /** Closes the panel and gives the focus back to the card it came from, so Enter and the arrows go on from there. */
    const closePeek = useCallback(() => {
        setPeekId(current => {
            if (current) {
                const id = CSS.escape(current)
                window.requestAnimationFrame(() => {
                    root.current?.querySelector<HTMLElement>(`[data-board-card="${id}"], [data-board-lane-head="${id}"], [data-board-chief="${id}"]`)?.focus()
                })
            }
            return null
        })
    }, [])
    // Esc with the focus on the Board (not in the panel, which closes itself) closes the panel — unless another layer
    // (the inbox, a checklist, a menu) is open and the focus is on the body: that Esc is the layer's (#262 review 4)
    useEffect(() => {
        if (!active || !peekId) return
        let layerOpenAtKeyDown = false
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape' || event.defaultPrevented) return
            const target = event.target as Node | null
            if (target && target !== document.body && !root.current?.contains(target)) return
            if ((!target || target === document.body) && layerOpenAtKeyDown) return
            event.preventDefault()
            closePeek()
        }
        const beforeAnyone = (event: KeyboardEvent): void => {
            layerOpenAtKeyDown = event.key === 'Escape' && root.current !== null && otherLayerOpen(root.current)
        }
        window.addEventListener('keydown', beforeAnyone, true)
        window.addEventListener('keydown', onKeyDown)
        return () => {
            window.removeEventListener('keydown', beforeAnyone, true)
            window.removeEventListener('keydown', onKeyDown)
        }
    }, [active, peekId])
    // one object per choice, so the memoised cards skip the renders nothing changed for
    const laneDisplay = useMemo(() => ({ ...display, leadName: false }), [display])

    // The terminal under the page keeps no keyboard while the page is in front (as PluginTabPage).
    const root = useRef<HTMLDivElement>(null)
    usePageTabFocus(root, active)

    const agentCounts = useMemo(() => countBoardAgents([...cards.values()].map(card => card.agent)), [cards])

    // Right-click on a card: the sidebar row's session menu (fb-1203 6d9a9b3b), drawn by the App. One listener on the
    // page rather than a prop on every card — the memoised cards keep their props.
    const onContextMenu = (event: React.MouseEvent): void => {
        const target = (event.target as Element).closest<HTMLElement>(SESSION_TARGET)
        const id = target?.dataset.boardCard ?? target?.dataset.boardLaneHead ?? target?.dataset.boardChief
        if (!id) return
        event.preventDefault()
        requestPageSessionMenu({ x: event.clientX, y: event.clientY, sessionId: id })
    }

    return (
        <div
            ref={root}
            tabIndex={-1}
            data-board-page
            data-board-group={group}
            data-board-peek={peekId ?? undefined}
            onContextMenu={onContextMenu}
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            <BoardToolbar
                total={ids.length}
                counts={counts}
                filter={filter}
                onFilter={setFilter}
                group={group}
                onGroup={setGroup}
                display={display}
                onToggleDisplay={toggleDisplay}
                onResetDisplay={resetDisplay}
                agentCounts={agentCounts}
            />
            <div className="flex-1 min-h-0 session-peek-row">
                <div className="flex-1 min-w-0 min-h-0 flex flex-col">
                    {!running ? (
                        // Main starts its status reader when the tab opens; until its first answer every card would read idle.
                        <div className="flex-1 min-h-0 px-4 py-8 text-center text-xs text-gray-500" data-board-loading>
                            Loading…
                        </div>
                    ) : group === 'lead' ? (
                        <LeadLanes board={lead} cards={cards} display={laneDisplay} filtered={filtered} onShow={showSession} />
                    ) : (
                        <StatusColumns columns={columns} cards={cards} display={display} filtered={filtered} onShow={showSession} />
                    )}
                </div>
                {/* in front only — a Board behind draws nothing; its panel is cleared when it goes behind */}
                {peekSession && active && (
                    <SessionPeekPanel
                        session={peekSession}
                        state={stateOf(peekSession.id)}
                        exited={peeks.get(peekSession.id)?.state === 'exited'}
                        lastOutputAt={peeks.get(peekSession.id)?.lastOutputAt}
                        fontSize={fontSize}
                        preferences={chatPreferences}
                        onClose={closePeek}
                        onGoToSession={id => { setPeekId(null); onShowSessionRef.current(id) }}
                        onRename={onRenameSession}
                        onSessionLink={onSessionLink}
                    />
                )}
            </div>
        </div>
    )
}

function sameCard(a: BoardCardModel, b: BoardCardModel): boolean {
    return a.name === b.name && a.state === b.state && a.line === b.line && a.lineKind === b.lineKind && a.ago === b.ago
        && a.agent === b.agent && a.templateId === b.templateId && a.leadName === b.leadName && a.workspaceName === b.workspaceName
        && a.remoteHost === b.remoteHost && a.remoteCwd === b.remoteCwd && a.exited === b.exited && a.bot?.name === b.bot?.name && a.bot?.picture === b.bot?.picture
        && a.sub?.finished === b.sub?.finished && a.sub?.total === b.sub?.total && a.tags.join('\n') === b.tags.join('\n')
}
