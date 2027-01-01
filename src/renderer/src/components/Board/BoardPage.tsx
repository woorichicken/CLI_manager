import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SessionScreenState, Workspace, WorkspaceFolder } from '../../../../shared/types'
import type { ChatPreferences } from '../../../../shared/conversation'
import { parseSessionWorkRole } from '../../../../shared/sessionLabels'
import { useHostCatalogHosts } from '../../hooks/useHostCatalog'
import { withHostParents } from '../../utils/otherMacs'
import { useSessionRelations } from '../../hooks/useSessionRelations'
import { judgedState, useAllSessionScreenStatuses } from '../../hooks/useSessionScreenStatus'
import { useBoardPeeks } from '../../hooks/useBoardPeeks'
import { useBotFaces } from '../../hooks/useBotFaces'
import { useInbox } from '../../hooks/useInbox'
import { useYourTurn } from '../../hooks/useYourTurn'
import { PageTabCovered, usePageTabFocus } from '../../hooks/usePageTabFocus'
import { sessionForestFor, unlistedSessionIds, withoutThreadSessions } from '../../utils/relatedSessions'
import { orderForAllSessions, sessionsInSidebarOrder } from '../../utils/sessionNavigation'
import {
    BOARD_DISPLAY_KEY, countBoardAgents, countStates, DEFAULT_BOARD_DISPLAY, descendantIds, EMPTY_BOARD_FILTER, displayFromOldBoard, isFilterActive, leadBoard, leadIndex,
    matchesBoardFilter, mostUrgentFirst, nodeIndex, parseBoardDisplay, parseBoardGroup, treeFromRows,
    type BoardDisplay, type BoardFilter, type BoardGroup
} from '../../utils/board'
import { botTrees, byBotThenOldest, idsUnderBots, matchesWorkName, waitingOutsideBots, WORK_SCOPE_KEY, workScopeOf, workTurns, type WorkScope } from '../../utils/work'
import { workMatch, workWords } from '../../utils/workSearch'
import { parseSessionLink } from '../../utils/sessionLink'
import { requestPageSessionMenu } from '../PageSessionMenu'
import { SessionPeekPanel } from '../SessionPeekPanel'
import { BoardToolbar } from './BoardToolbar'
import { useBoardCards } from './useBoardCards'
import { useBoardPeek } from './useBoardPeek'
import { useWakeBot, useWorkBots } from './useWorkBots'
import { BotSection, FilteredByLead, LeadSection, LooseSection, PinnedSection, StatusSections } from './WorkList'
import { Questions, type WorkQuestion } from './WorkQuestions'
import { WorkContext } from './WorkRows'
import { WorkTree, WorkTreeBar } from './WorkTree'
import { WorkEditors, YourTurn } from './WorkTurns'
import { moveWorkFocus, useWorkView } from './WorkViewSwitch'
import { useBotPanel, useWorkLayout } from './useWorkLayout'
import { WorkViews } from './WorkViews'
import { filterBranches, workForest, flatten } from '../../utils/workViews'

const GROUP_KEY = 'board-group'
/** What a right-click on the page opens the session menu for. */
const SESSION_TARGET = '[data-board-card], [data-work-question], [data-work-turn]'
const NO_SCHEMES: readonly string[] = []

function readStorage(key: string): string | null {
    try {
        return localStorage.getItem(key)
    } catch {
        return null
    }
}

function writeStorage(key: string, value: string): void {
    try {
        localStorage.setItem(key, value)
    } catch {
        // a full or blocked storage only loses the choice
    }
}

/** The rows' settings; the first time, taken over from the Board's. */
function savedDisplay(): BoardDisplay {
    const saved = readStorage(BOARD_DISPLAY_KEY)
    if (saved !== null) return parseBoardDisplay(saved)
    const old = displayFromOldBoard(readStorage)
    if (old) writeStorage(BOARD_DISPLAY_KEY, JSON.stringify(old))
    return old ?? { ...DEFAULT_BOARD_DISPLAY }
}

interface BoardPageProps {
    /** in front of the sessions; behind, it stays mounted but reads nothing */
    active: boolean
    workspaces: Workspace[]
    folders: WorkspaceFolder[]
    showWorktrees: boolean
    showPlayground: boolean
    /** Settings › Sidebar: the Bots section, and the bots taken off it */
    showBots: boolean
    hiddenBots: readonly string[]
    linkSchemes?: readonly string[]
    /** shows a session (the page goes to the back) */
    onShowSession: (id: string) => void
    onPin: (workspaceId: string, sessionId: string) => Promise<void>
    onOpenMap: (id: string) => void
    fontSize?: number
    chatPreferences?: ChatPreferences
    onRenameSession?: (id: string, name: string) => Promise<boolean>
    onSessionLink?: (uri: string) => void
    /** the session in the panel beside the page, or null — ⌘W ends that one while it is open */
    onPeekChange?: (sessionId: string | null) => void
}

/**
 * The Work tab (`app:board`): what waits on the person first, then the bots, the leads and the rest — the sidebar's
 * sessions in its tree, threads and background sessions left out. States come from main's status poller, which runs
 * while this tab is open; last lines from a peek every few seconds, only while the page is in front.
 */
export function BoardPage({ active, workspaces, folders, showWorktrees, showPlayground, showBots, hiddenBots, linkSchemes = NO_SCHEMES, onShowSession, onPin, onOpenMap, fontSize, chatPreferences, onRenameSession, onSessionLink, onPeekChange }: BoardPageProps): React.ReactElement {
    const relations = useSessionRelations()
    const { statuses, running } = useAllSessionScreenStatuses(active)
    const requests = useInbox()
    const marks = useYourTurn()
    const botFaces = useBotFaces()

    const [savedScope, setSavedScope] = useState(() => readStorage(WORK_SCOPE_KEY))
    const [group, setGroupState] = useState<BoardGroup>(() => parseBoardGroup(readStorage(GROUP_KEY)))
    const [display, setDisplay] = useState<BoardDisplay>(savedDisplay)
    const [filter, setFilter] = useState<BoardFilter>(EMPTY_BOARD_FILTER)
    const find = useRef<HTMLInputElement>(null)
    const [query, setQuery] = useState('')
    const clearFind = useCallback(() => setQuery(''), [])
    const words = useMemo(() => workWords(query), [query])
    const searching = words.length > 0
    const [openedId, setOpenedId] = useState<string | null>(null)
    const { view, onView, scroll } = useWorkView(openedId, running)
    const root = useRef<HTMLDivElement>(null)
    usePageTabFocus(root, active)
    const covered = React.useContext(PageTabCovered)

    const setScope = (next: WorkScope): void => {
        setSavedScope(next)
        writeStorage(WORK_SCOPE_KEY, next)
    }
    const setGroup = (next: BoardGroup): void => {
        setGroupState(next)
        writeStorage(GROUP_KEY, next)
    }
    const saveDisplay = (next: BoardDisplay): void => {
        setDisplay(next)
        writeStorage(BOARD_DISPLAY_KEY, JSON.stringify(next))
    }

    const entries = useMemo(() => {
        const listed = withoutThreadSessions(workspaces, unlistedSessionIds(relations, workspaces))
        return orderForAllSessions(sessionsInSidebarOrder(listed, folders, showWorktrees, showPlayground), [])
    }, [relations, workspaces, folders, showWorktrees, showPlayground])
    const sessions = useMemo(() => entries.map(entry => entry.session), [entries])
    const ids = useMemo(() => sessions.map(session => session.id), [sessions])
    const allEntries = useMemo(() => workspaces.flatMap(workspace => (workspace.sessions ?? []).map(session => ({ workspace, session }))), [workspaces])
    const sessionById = useMemo(() => new Map(allEntries.map(({ session }) => [session.id, session])), [allEntries])
    const hosts = useHostCatalogHosts()
    const forest = useMemo(() => sessionForestFor(withHostParents(relations, entries, hosts), entries), [relations, entries, hosts])
    const treeRows = useMemo(() => forest.rows.map(row => ({ id: row.session.id, depth: row.depth })), [forest])
    const roots = useMemo(() => treeFromRows(treeRows), [treeRows])
    const nodes = useMemo(() => nodeIndex(roots), [roots])
    const unlinked = useMemo(() => forest.unlinked.map(entry => entry.session.id), [forest])

    const peeks = useBoardPeeks(ids, active)
    const stateOf = useCallback((id: string): SessionScreenState => statuses.get(id)?.state ?? 'idle', [statuses])
    const isLead = useCallback((id: string): boolean => parseSessionWorkRole(sessionById.get(id)?.role) === 'lead', [sessionById])
    const isListed = useCallback((id: string): boolean => ids.includes(id), [ids])
    const leadOf = useMemo(() => leadIndex(leadBoard(treeRows, unlinked, stateOf, isLead)), [treeRows, unlinked, stateOf, isLead])
    const { cards, now } = useBoardCards({ active, entries: allEntries, statuses, peeks, marks, leads: leadOf, botFaces })
    const { bots, isBot, itemQuestions } = useWorkBots({ active, showBots, hiddenBots, sessions, botFaces })
    const scope = workScopeOf(savedScope, bots.length > 0)

    const stepBack = (): boolean => {
        setOpenedId(null)
        return openedId !== null
    }
    const { peekId, show, close, goTo, panelNow } = useBoardPeek({ active, covered, root, find, clearFind, isListed, hasSession: id => sessionById.has(id), onShowSession, onPeekChange, onStepBack: stepBack })
    useBotPanel(active, bots, peekId, cards, show)
    const { turnCards, teamNodes } = useWorkLayout(view, nodes, cards, unlinked, isBot, isLead)
    const openTree = useCallback((id: string, go: boolean) => {
        if (!go && (view === 'teams' ? teamNodes.has(id) : teamNodes.get(id)?.children.length)) setOpenedId(id)
        show(id, go)
    }, [teamNodes, show, view])
    const { waking, problem, wake } = useWakeBot(isListed, panelNow, useCallback((id: string) => show(id, false), [show]))
    const opened = openedId ? teamNodes.get(openedId) ?? null : null
    const openedCard = opened ? cards.get(opened.id) : undefined
    useEffect(() => {
        if (openedId && (!opened || (view !== 'teams' && !opened.children.length))) setOpenedId(null)
    }, [openedId, opened, view])

    const underBots = useMemo(() => idsUnderBots(roots, isBot), [roots, isBot])
    const leads = useMemo(() => [
        ...roots.filter(node => !isBot(node.id)).map(node => ({ id: node.id, below: descendantIds(node) })),
        ...unlinked.filter(id => isLead(id) && !isBot(id)).map(id => ({ id, below: [] }))
    ], [roots, unlinked, isBot, isLead])
    const loose = useMemo(() => mostUrgentFirst(unlinked.filter(id => !isLead(id) && !isBot(id)), stateOf), [unlinked, isLead, isBot, stateOf])

    const trees = useMemo(() => [...roots, ...unlinked.filter(id => isBot(id) || isLead(id)).map(id => ({ id, children: [] }))], [roots, unlinked, isBot, isLead])
    const canPin = scope === 'all'
    const pinned = useMemo(() => new Set(canPin ? sessions.filter(s => s.isPinned && !s.bot && !botFaces.faceOf(s) && !isBot(s.id)).map(s => s.id) : []), [canPin, sessions, botFaces, isBot])
    const branches = useMemo(() => view === 'list' || opened ? [] : workForest({
        trees, bots, scope, pinned, role: id => sessionById.get(id)?.role
    }), [trees, bots, scope, pinned, sessionById, opened, view])
    const scoped = useMemo(() => {
        if (opened) return [opened.id, ...descendantIds(opened)]
        if (view !== 'list' && scope === 'bots') return branches.flatMap(flatten).map(row => row.id).filter(isListed)
        return scope === 'bots' ? ids.filter(id => isBot(id) || (searching && underBots.has(id))) : ids
    }, [opened, scope, ids, isBot, searching, underBots, branches, view, isListed])
    const since = useCallback((id: string) => cards.get(id)?.quietSince, [cards])
    const questions = useMemo((): WorkQuestion[] => {
        const openedBot = openedCard?.bot
        const items = opened ? itemQuestions.filter(question => openedBot?.hostId === null && question.face.name === openedBot.name) : itemQuestions
        const waiting = scoped.filter(id => stateOf(id) === 'waiting').sort(byBotThenOldest(isBot, since)).flatMap((id): WorkQuestion[] => {
            const card = cards.get(id)
            return card ? [{ kind: 'screen', key: `screen:${id}`, card, by: card.bot ? 'Bot' : card.leadName ?? card.workspaceName }] : []
        })
        return [...waiting.filter(question => question.kind === 'screen' && isBot(question.card.id)), ...items, ...waiting.filter(question => question.kind === 'screen' && !isBot(question.card.id))]
    }, [opened, openedCard, itemQuestions, scoped, stateOf, isBot, since, cards])
    const turns = useMemo(() => workTurns({ ids: scoped, requests, marks, stateOf: id => judgedState(statuses.get(id)), isBot, since, now }), [scoped, requests, marks, statuses, isBot, since, now])

    const filtered = isFilterActive(filter)
    const counts = useMemo(() => countStates(scoped, stateOf), [scoped, stateOf])
    const highlights = useMemo(() => words.flatMap(word => word.startsWith('climanager:') ? parseSessionLink(word) ?? [] : [word]), [words])
    const matches = useMemo(() => {
        const result = new Map<string, number>()
        if (!words.length) return result
        const indexed = new Set<string>()
        const index = (id: string, leads: string[]): string[] => {
            indexed.add(id)
            const card = cards.get(id)
            if (!card) return leads
            const names = [card.name, sessionById.get(id)?.name, card.bot?.name].filter((name): name is string => !!name)
            const rank = workMatch(words, { id, names, leads, tags: card.tags })
            if (rank >= 0) result.set(id, rank)
            return [...leads, ...names]
        }
        const visit = (tree: (typeof roots)[number], leads: string[]): void => {
            const next = index(tree.id, leads)
            tree.children.forEach(child => visit(child, next))
        }
        roots.forEach(root => visit(root, []))
        unlinked.forEach(id => index(id, []))
        for (const id of cards.keys()) if (!indexed.has(id)) index(id, [])
        return result
    }, [words, cards, roots, unlinked, sessionById])
    const nameFirst = useCallback((a: string, b: string) => (matches.get(a) ?? 2) - (matches.get(b) ?? 2), [matches])
    const passes = useCallback((id: string): boolean => {
        const card = cards.get(id)
        return card !== undefined && (!searching || matches.has(id))
            && matchesBoardFilter({ state: card.state, agent: card.agent, role: sessionById.get(id)?.role ?? null }, filter)
    }, [cards, sessionById, filter, matches, searching])
    const listedTrees = useMemo(() => scope === 'bots' && searching ? botTrees(trees, isBot) : trees, [scope, searching, trees, isBot])
    const asleep = searching && !filtered ? bots.filter(bot => !bot.sessionId && matchesWorkName(words, bot.face.name, bot.face.displayName)) : []
    const agentCounts = useMemo(() => countBoardAgents(scoped.map(id => cards.get(id)?.agent ?? null)), [scoped, cards])
    const outside = useMemo(() => waitingOutsideBots(ids, stateOf, isBot, underBots), [ids, stateOf, isBot, underBots])
    const togglePin = useCallback((id: string) => {
        const owner = entries.find(entry => entry.session.id === id)
        if (owner && !owner.session.bot && !isBot(id)) void onPin(owner.workspace.id, id)
    }, [entries, isBot, onPin])
    const pinnedIds = [...pinned].filter(passes).sort(nameFirst)
    const ordinary = (id: string): boolean => !pinned.has(id) && passes(id)
    const context = useMemo(() => ({ display, highlights, live: active, peekId, onShow: show, onOpen: openTree, onPin: canPin ? togglePin : undefined, pinned }), [display, active, peekId, show, openTree, canPin, togglePin, pinned, highlights])
    const openable = useMemo(() => [...bots.map(bot => bot.sessionId), ...leads.map(lead => lead.id)].flatMap(id => {
        const card = id && (view === 'teams' ? teamNodes.has(id) : teamNodes.get(id)?.children.length) ? cards.get(id) : undefined
        return card ? [card] : []
    }), [bots, leads, teamNodes, cards, view])

    const onContextMenu = (event: React.MouseEvent): void => {
        const target = (event.target as Element).closest<HTMLElement>(SESSION_TARGET)
        const id = target?.dataset.boardCard ?? target?.dataset.workQuestion ?? target?.dataset.workTurn
        if (!id || (event.target as Element).closest('input, textarea')) return
        event.preventDefault()
        requestPageSessionMenu({ x: event.clientX, y: event.clientY, sessionId: id })
    }

    const looseTitle = bots.length + leads.length > 0 ? 'Other sessions' : 'Sessions'
    const byStatus = scope === 'all' ? group === 'status' : filtered && !searching
    const botSection = (list: typeof bots) => <BotSection bots={list} cards={cards} nodes={nodes} stateOf={stateOf} onOpen={openTree} onWake={wake} waking={waking} problem={problem} />
    const pinSection = <PinnedSection ids={pinnedIds} cards={cards} />
    const narrowed = searching || filtered
    const shownQuestions = !narrowed ? questions : questions.filter(q => q.kind === 'screen'
        ? passes(q.card.id)
        : !filtered && matchesWorkName(words, q.face.name, q.face.displayName))
    const list = view !== 'list' ? (
        <>
            {pinSection}
            <Questions questions={shownQuestions} compact={scope === 'all'} now={now} />
            <WorkViews view={view} forest={narrowed ? filterBranches(branches, passes, bot => asleep.includes(bot)) : branches}
                loose={scope === 'all' ? loose.filter(ordinary) : []} cards={cards} questions={shownQuestions} now={now} linkSchemes={linkSchemes}
                turns={narrowed ? turns.filter(turn => passes(turn.id)) : turns} filtered={narrowed} matches={narrowed ? passes : undefined}
                hasPins={!!pinnedIds.length} wake={wake} waking={waking} problem={problem} />
        </>
    ) : searching || filtered || byStatus ? (
        <>
            {pinSection}
            {searching && !byStatus && !filtered && (
                <>
                    <Questions questions={shownQuestions} compact={scope === 'all'} now={now} />
                    <YourTurn searching matches={passes} turns={turns.filter(turn => passes(turn.id)).sort((a, b) => nameFirst(a.id, b.id))} cards={turnCards} now={now} linkSchemes={linkSchemes} />
                </>
            )}
            {((!asleep.length && !pinnedIds.length) || scoped.some(ordinary)) && (byStatus
                ? <StatusSections ids={scoped.filter(ordinary).sort(nameFirst)} cards={cards} stateOf={stateOf} filtered={filtered || searching} />
                : <FilteredByLead trees={listedTrees} loose={scope === 'bots' ? [] : loose} looseTitle={looseTitle} cards={cards} stateOf={stateOf} isBot={isBot} isLead={isLead} passes={ordinary} rank={id => matches.get(id) ?? 2} />)}
            {botSection(asleep)}
        </>
    ) : (
        <div data-board-group-body="lead">
            {pinSection}
            <Questions questions={questions} compact={scope === 'all'} now={now} />
            <YourTurn turns={turns} cards={turnCards} now={now} linkSchemes={linkSchemes} />
            {botSection(bots)}
            {scope === 'all' && <LeadSection leads={leads.filter(lead => !pinned.has(lead.id))} cards={cards} stateOf={stateOf} onOpen={openTree} />}
            {scope === 'all' && <LooseSection ids={loose.filter(id => !pinned.has(id))} cards={cards} title={looseTitle} />}
            {ids.length === 0 && bots.length === 0 && <p className="py-6 text-ds-control text-gray-500" data-board-empty>No sessions yet.</p>}
        </div>
    )
    const peekSession = peekId ? sessionById.get(peekId) : undefined

    return (
        <div
            ref={root}
            tabIndex={-1}
            data-board-page
            data-board-group={group}
            data-work-shown={opened ? 'tree' : scope}
            data-board-peek={peekId ?? undefined}
            onContextMenu={onContextMenu}
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden bg-ds-page text-ds-control outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            {opened && openedCard
                ? <WorkTreeBar card={openedCard} openable={openable} onOpen={id => openTree(id, false)} onBack={() => setOpenedId(null)} onOpenMap={onOpenMap} />
                : <BoardToolbar view={view} onView={onView} find={find} query={query} onQuery={setQuery} scope={scope} onScope={setScope} bots={bots.length} total={ids.length} outside={outside} counts={counts} filter={filter} onFilter={setFilter} group={group} onGroup={setGroup}
                    display={display} onToggleDisplay={key => saveDisplay({ ...display, [key]: !display[key] })} onResetDisplay={() => saveDisplay({ ...DEFAULT_BOARD_DISPLAY })} agentCounts={agentCounts} />}
            <div className="flex-1 min-h-0 session-peek-row">
                <div className="flex-1 min-w-0 min-h-0 flex flex-col">
                    {!running ? (
                        // main starts its status reader when the tab opens; until its first answer every row would read idle
                        <div className="flex-1 min-h-0 px-4 py-8 text-center text-gray-500" data-board-loading>Loading…</div>
                    ) : (
                        <WorkContext.Provider value={context}>
                            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-5 py-5" ref={scroll} onKeyDown={view === 'list' || opened ? undefined : moveWorkFocus} data-board-scroll>
                                <div className="mx-auto max-w-[1080px]">
                                    {opened ? <WorkTree key={opened.id} root={opened} cards={cards} questions={questions} stateOf={stateOf} isLead={isLead} now={now} /> : <WorkEditors key={narrowed ? 'filtered' : 'all'}>{list}</WorkEditors>}
                                </div>
                            </div>
                        </WorkContext.Provider>
                    )}
                </div>
                {peekSession && active && (
                    <SessionPeekPanel
                        session={peekSession}
                        state={stateOf(peekSession.id)}
                        exited={peeks.get(peekSession.id)?.state === 'exited'}
                        lastOutputAt={peeks.get(peekSession.id)?.lastOutputAt}
                        fontSize={fontSize}
                        preferences={chatPreferences}
                        onClose={close}
                        onGoToSession={goTo}
                        onRename={onRenameSession}
                        onSessionLink={onSessionLink}
                    />
                )}
            </div>
        </div>
    )
}
