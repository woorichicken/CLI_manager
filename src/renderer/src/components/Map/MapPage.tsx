import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SessionScreenState, TerminalTemplate, Workspace, WorkspaceFolder } from '../../../../shared/types'
import { chatAgentOf } from '../../../../shared/conversation'
import { agentOfCommand } from '../../../../shared/gettingStarted'
import { useSessionRelations } from '../../hooks/useSessionRelations'
import { useAllSessionScreenStatuses } from '../../hooks/useSessionScreenStatus'
import { AGO_REFRESH_MS, useBoardPeeks } from '../../hooks/useBoardPeeks'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { sessionTreeFor, unlistedSessionIds, withoutThreadSessions, type RelatedOrder } from '../../utils/relatedSessions'
import { orderForAllSessions, sessionsInSidebarOrder } from '../../utils/sessionNavigation'
import { formatAgo } from '../../utils/board'
import { mergedForest, withoutRowsUnder, type OtherMacSession } from '../../utils/otherMacs'
import { useHostCatalogHosts } from '../../hooks/useHostCatalog'
import { catalogRowState } from '../../../../shared/hostCatalog'
import { OtherMacCard } from './OtherMacCard'
import { aroundMapLayout, AROUND_NODE_HEIGHT, FOREST_NODE_HEIGHT, forestMapLayout, withoutParentsOf } from '../../utils/sessionMap'
import { remoteBotOfSession, useRemoteBots, useRemoteBotSessionIds } from '../../hooks/useRemoteBots'
import { storeRelationFilter, storedRelationFilter, storedRelatedOrder, storeRelatedOrder, type RelationFilterKey } from '../RelatedSessions/RelationFilter'
import { RelatedList } from '../RelatedSessions/RelatedList'
import { MapCanvas } from './MapCanvas'
import { MapNodeCard, type MapNodeCardModel } from './MapNodeCard'
import { MapToolbar, type MapView } from './MapToolbar'
import { MapZoomControls } from './MapZoomControls'
import { MapFind } from './MapFind'
import { useMapDrag } from './useMapDrag'
import { mapFindMatches, scrollToMapNode, stepMapFind } from './mapFindMatch'
import { useMapHistory } from './useMapHistory'
import { MapFocusMenu } from './MapFocusMenu'
import { bridgedRelations, countHidden, hiddenSessionIds, withoutHiddenSessions } from './mapHidden'
import { useMapHidden } from './mapHiddenStore'
import { nextMapZoom, rememberedMapZoom, rememberMapZoom, scrollKeepingPoint, setMapZoomTarget, wheelMapZoom } from '../../utils/mapZoom'
import { requestPageSessionMenu } from '../PageSessionMenu'
import { SessionPeekPanel } from '../SessionPeekPanel'
import { useBotFaces, type BotFaceInfo } from '../../hooks/useBotFaces'
import { otherLayerOpen } from '../../utils/pageEscapeLayers'
import { hasPrimaryModifier } from '../../utils/platform'
import type { ChatPreferences } from '../../../../shared/conversation'

/**
 * How long a pointer rests on a pill before its card reads the session's last line. Without it, sweeping across the
 * map asked main for a peek at every pill passed (④); the card shows at once, its line follows.
 */
const HOVER_PEEK_DELAY_MS = 150

/** What the Map tab shows: every session, or one session in the middle as a list or a map. Kept by the App. */
export interface MapScope {
    /** null = All sessions */
    around: string | null
    view: MapView
}

interface MapPageProps {
    /** in front of the sessions; behind, it stays mounted but reads nothing */
    active: boolean
    scope: MapScope
    onScope: (scope: MapScope) => void
    workspaces: Workspace[]
    folders: WorkspaceFolder[]
    showWorktrees: boolean
    showPlayground: boolean
    /** The session on screen under the tab — where «Around» starts from All sessions. */
    viewedSessionId: string | null
    templates: TerminalTemplate[]
    onCreateSession: (workspaceId: string, template: TerminalTemplate, name: string) => Promise<string | undefined>
    /** Shows sessions (one, or side by side) and sends the tab to the back. */
    onShowSessions: (ids: string[]) => void
    /** ⌥ Click: next to the session on screen. */
    onShowBeside: (id: string) => void
    /** Esc: back to the session tab (the Map stays in the row). */
    onBack: () => void
    /** the session panel's chat (fb-1203 b943c54c): the terminals' font size and the Chat settings */
    fontSize?: number
    chatPreferences?: ChatPreferences
    onRenameSession?: (id: string, name: string) => Promise<boolean>
    onSessionLink?: (uri: string) => void
    /** The session the panel beside the map shows, or null — ⌘W ends that session while the panel is open (fb-1204b 63e93f3f). */
    onPeekChange?: (sessionId: string | null) => void
}

/**
 * The Map tab (agent visualisation ④, mocks B · B', decision 0017): who opened whom. «All sessions» draws the sidebar's
 * session forest left to right; «Around <session>» puts one in the middle — List is what the Related sessions dialog
 * was, Map draws one level each way. A page tab like the Board: it covers the session area, the terminals stay
 * underneath at their size, and main's status poller runs while it is open (the pills' colours).
 *
 * Peeks (a session's last line) are read only for what is read: the hovered pill's card and the List's rows, while the
 * page is in front — never every session every few seconds (③ measured one read of 41 sessions at 73 ms).
 */
export function MapPage(props: MapPageProps): React.ReactElement {
    const { active, scope, onScope, workspaces, folders, showWorktrees, showPlayground, viewedSessionId } = props
    const relations = useSessionRelations()
    // behind the sessions it draws nothing: a status change there must not re-render the map (④)
    const { statuses } = useAllSessionScreenStatuses(active)
    const [filter, setFilterState] = useState<RelationFilterKey>(storedRelationFilter)
    const [order, setOrderState] = useState<RelatedOrder>(storedRelatedOrder)
    const [recentIds, setRecentIds] = useState<string[]>([])
    const [hoverId, setHoverId] = useState<string | null>(null)
    const escapeRef = useRef<(() => boolean) | null>(null)
    /** Closes the session panel when one is open — Esc's second step, after the list's layers. */
    const closePeekRef = useRef<(() => boolean) | null>(null)
    const root = useRef<HTMLDivElement>(null)
    usePageTabFocus(root, active)

    // The sidebar's sessions, in its order (pinned first, as its Tree), threads and background sessions left out — the
    // Board's three lines (lead's call, 12-02: copied rather than a shared module).
    const listedEntries = useMemo(() => {
        const unlisted = unlistedSessionIds(relations, workspaces)
        const listed = withoutThreadSessions(workspaces, unlisted)
        return orderForAllSessions(sessionsInSidebarOrder(listed, folders, showWorktrees, showPlayground), [])
    }, [relations, workspaces, folders, showWorktrees, showPlayground])
    useRemoteBots(active)
    const remoteBotMarks = useRemoteBotSessionIds()
    const botIds = useMemo(() => {
        const bots: Array<{ id: string; name: string }> = []
        for (const { session } of listedEntries) {
            const name = session.bot ?? remoteBotOfSession(remoteBotMarks, session)?.name
            if (name) bots.push({ id: session.id, name })
        }
        return bots.sort((a, b) => a.name.localeCompare(b.name)).map(bot => bot.id)
    }, [listedEntries, remoteBotMarks])
    const forestRelations = useMemo(() => withoutParentsOf(relations, new Set(botIds)), [relations, botIds])
    const { hide } = useMapHidden()
    // The tree on screen says what a branch is: All draws the bots apart, Around draws them under who opened them.
    const aroundId = scope.around
    const drawnRelations = aroundId ? relations : forestRelations
    const hidden = useMemo(() => hiddenSessionIds(hide, workspaces, listedEntries, drawnRelations), [hide, workspaces, listedEntries, drawnRelations])
    const entries = useMemo(
        () => (hidden.size === 0 ? listedEntries : listedEntries.filter(entry => !hidden.has(entry.session.id))),
        [listedEntries, hidden]
    )

    const index = useMemo(() => {
        const map = new Map<string, { session: Workspace['sessions'][number]; workspace: Workspace }>()
        for (const workspace of workspaces) for (const session of workspace.sessions ?? []) map.set(session.id, { session, workspace })
        return map
    }, [workspaces])
    const botFaces = useBotFaces()
    // Another Mac's sessions this Mac cannot open hang in the whole map where the sidebar's Tree puts them (decision 0030);
    // Around is one session of this Mac and its own relations.
    const otherHosts = useHostCatalogHosts()
    const merged = useMemo(() => {
        if (aroundId) return null
        const relationsHere = hidden.size === 0 ? forestRelations : bridgedRelations(forestRelations, hidden, new Set(index.keys()))
        return mergedForest(relationsHere, entries, withoutRowsUnder(otherHosts, hidden))
    }, [aroundId, hidden, forestRelations, index, entries, otherHosts])
    const others = useMemo(() => {
        const map = new Map<string, OtherMacSession>()
        for (const row of merged ? [...merged.rows, ...merged.macs.flatMap(group => group.rows)] : []) if (row.other) map.set(row.id, row.other)
        return map
    }, [merged])
    const otherMacNames = useMemo(() => new Map([...others].map(([id, { host }]) => [id, host.name])), [others])
    const names = useMemo(
        () => new Map([...[...index].map(([id, { session }]) => [id, botFaces.titleOf(session)] as const), ...[...others].map(([id, { row }]) => [id, row.name] as const)]),
        [index, others, botFaces]
    )
    const botFacesById = useMemo(() => {
        const map = new Map<string, BotFaceInfo>()
        for (const [id, { session }] of index) {
            const face = botFaces.faceOf(session)
            if (face?.picture) map.set(id, face)
        }
        return map
    }, [index, botFaces])
    // remote sessions' host marks on the pills (fb-1205 2081d033)
    const remotes = useMemo(() => {
        const map = new Map<string, { host: string; cwd?: string }>()
        for (const [id, { session }] of index) if (session.remote) map.set(id, { host: session.remote.host, cwd: session.remote.cwd })
        return map
    }, [index])
    const stateOf = useCallback((id: string): SessionScreenState => {
        const other = others.get(id)
        if (!other) return statuses.get(id)?.state ?? 'idle'
        const { state } = catalogRowState(other.row)
        return state === 'waiting' || state === 'working' ? state : 'idle'
    }, [statuses, others])

    // The session in the middle closed: back to every session rather than an empty page.
    const around = scope.around && index.has(scope.around) ? scope.around : null
    useEffect(() => {
        if (scope.around && !index.has(scope.around)) onScope({ ...scope, around: null })
    }, [scope, index, onScope])
    // Back to the centre before (report 71fef679): ‹ in the toolbar and ⌫ on the map
    const history = useMapHistory(scope, onScope, id => index.has(id))
    const backLabel = !history.back ? null : history.back.around === null ? 'All sessions' : names.get(history.back.around) ?? 'the session before'
    const goBackRef = useRef(history.goBack)
    goBackRef.current = history.goBack

    useEffect(() => {
        if (order !== 'viewed' || !around) return
        let cancelled = false
        window.api.getRecentSessions().then(ids => { if (!cancelled) setRecentIds(ids) }).catch(() => {})
        return () => { cancelled = true }
    }, [order, around])

    const hiddenCount = countHidden(hidden, hide, listedEntries, around)
    const shownWorkspaces = useMemo(() => withoutHiddenSessions(workspaces, hidden, around), [workspaces, hidden, around])
    const mapRelations = useMemo(() => {
        const base = around ? relations : forestRelations
        if (hidden.size === 0) return base
        const present = new Set<string>()
        for (const workspace of workspaces) for (const session of workspace.sessions ?? []) present.add(session.id)
        const bridged = new Set(hidden)
        if (around) bridged.delete(around)
        return bridgedRelations(base, bridged, present)
    }, [relations, forestRelations, workspaces, hidden, around])
    const tree = useMemo(
        () => (around ? sessionTreeFor(mapRelations, around, shownWorkspaces, order, recentIds) : null),
        [mapRelations, around, shownWorkspaces, order, recentIds]
    )
    const counts = useMemo(() => ({
        all: tree ? tree.ancestors.length + tree.siblings.length + tree.descendants.length + tree.other.length : 0,
        above: tree?.ancestors.length ?? 0,
        beside: tree?.siblings.length ?? 0,
        below: tree?.descendants.length ?? 0,
        also: tree?.other.length ?? 0
    }), [tree])

    const forest = useMemo(() => {
        if (around || !merged) return null
        const macRows = merged.macs.flatMap(group => group.rows)
        const alone = (at: number): boolean => macRows[at].depth === 0 && (macRows[at + 1]?.depth ?? 0) === 0
        return forestMapLayout(
            [...merged.rows, ...macRows.filter((_, at) => !alone(at))],
            [...merged.unlinked, ...macRows.filter((_, at) => alone(at))].map(row => row.id),
            mapRelations,
            botIds
        )
    }, [around, merged, mapRelations, botIds])

    // Around › Map fits the page's width: measured, not guessed
    const bodyRef = useRef<HTMLDivElement>(null)
    const [bodyWidth, setBodyWidth] = useState(1000)
    useLayoutEffect(() => {
        const body = bodyRef.current
        if (!body) return
        const measure = (): void => setBodyWidth(Math.max(320, body.clientWidth))
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(body)
        return () => observer.disconnect()
    }, [around, scope.view])
    // Zoom (fb-1203 942dddd9): drawn larger or smaller, laid out the same — the layout above never sees it
    const [zoom, setZoomState] = useState(rememberedMapZoom)
    /**
     * The zoom on screen (the DOM's scroll offsets are in its layout) and the zoom asked for. They differ while wheel
     * or pinch events arrive faster than a render: each step builds on the one asked for, and the scroll is corrected
     * once, from the zoom on screen, when the render lands (review of #261: a pinch drifted sideways).
     */
    const shownZoom = useRef(zoom)
    const askedZoom = useRef(zoom)
    /** The point to hold still while the zoom lands: the first pending request's place in the scroll box. */
    const anchor = useRef<{ x: number; y: number } | null>(null)
    const setZoom = useCallback((next: number, at?: { x: number; y: number }) => {
        if (next === askedZoom.current) return
        const body = bodyRef.current
        // the buttons and keys hold the middle of what is on screen
        if (!anchor.current) anchor.current = at ?? { x: (body?.clientWidth ?? 0) / 2, y: (body?.clientHeight ?? 0) / 2 }
        askedZoom.current = next
        rememberMapZoom(next)
        // back to the zoom on screen before a render: nothing will land, so nothing to hold
        if (next === shownZoom.current) anchor.current = null
        setZoomState(next)
    }, [])
    useLayoutEffect(() => {
        const body = bodyRef.current
        const held = anchor.current
        const from = shownZoom.current
        anchor.current = null
        shownZoom.current = zoom
        askedZoom.current = zoom
        if (!body || !held || from === zoom) return
        body.scrollLeft = scrollKeepingPoint(body.scrollLeft, held.x, from, zoom)
        body.scrollTop = scrollKeepingPoint(body.scrollTop, held.y, from, zoom)
    }, [zoom])
    const showsCanvas = !(around && tree && scope.view === 'list')
    // ⌘+ / ⌘- / ⌘0 reach the Map only while the focus is in it and the map is drawn (not the List)
    useEffect(() => {
        const page = root.current
        if (!active || !showsCanvas || !page) return
        setMapZoomTarget({ root: page, zoom: (key) => {
            const next = nextMapZoom(askedZoom.current, key)
            if (next !== null) setZoom(next)
        } })
        return () => setMapZoomTarget(null)
    }, [active, showsCanvas, setZoom])
    // ⌘ wheel or a pinch (ctrlKey): native and not passive, or the page could not stop the scroll
    useEffect(() => {
        const body = bodyRef.current
        if (!active || !showsCanvas || !body) return
        const onWheel = (event: WheelEvent): void => {
            if (!event.metaKey && !event.ctrlKey) return
            event.preventDefault()
            const box = body.getBoundingClientRect()
            setZoom(wheelMapZoom(askedZoom.current, event.deltaY), { x: event.clientX - box.left, y: event.clientY - box.top })
        }
        body.addEventListener('wheel', onWheel, { passive: false })
        return () => body.removeEventListener('wheel', onWheel)
    }, [active, showsCanvas, setZoom, around, scope.view])

    const dropHover = useCallback(() => setHoverId(null), [])
    useMapDrag(bodyRef, active && showsCanvas, dropHover, `${around ?? ''}:${scope.view}`)

    const aroundLayout = useMemo(
        () => (around && tree && scope.view === 'map' ? aroundMapLayout(tree, around, filter, bodyWidth) : null),
        [around, tree, scope.view, filter, bodyWidth]
    )

    // Find in the Map (report cc5b1e47): over the pills drawn now, so a centre or filter change re-reads the matches
    const findRef = useRef<HTMLInputElement>(null)
    const [findQuery, setFindQuery] = useState('')
    const [findIndex, setFindIndex] = useState(0)
    const drawnLayout = aroundLayout ?? (forest && forest.nodes.length > 0 ? forest : null)
    const findMatches = useMemo(
        () => (showsCanvas && drawnLayout ? mapFindMatches(drawnLayout.nodes, names, findQuery) : []),
        [showsCanvas, drawnLayout, names, findQuery]
    )
    const found = useMemo(() => (findQuery.trim() ? new Set(findMatches) : undefined), [findQuery, findMatches])
    const currentFound = findMatches.length ? findMatches[Math.min(findIndex, findMatches.length - 1)] : null
    /** Puts a match in the middle of the scroll box, at the zoom on screen. The focus stays in the find box. */
    const revealFound = useCallback((id: string | null) => {
        const node = id ? drawnLayout?.nodes.find(entry => entry.id === id) : undefined
        const body = bodyRef.current
        if (!node || !body) return
        const to = scrollToMapNode(node, shownZoom.current, body)
        body.scrollTo({ left: to.left, top: to.top })
    }, [drawnLayout])
    const setFind = (query: string): void => {
        setFindQuery(query)
        setFindIndex(0)
    }
    // a new query shows its first match, as a browser's find does
    useEffect(() => {
        if (findQuery.trim()) revealFound(findMatches[0] ?? null)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [findQuery])
    const stepFind = (direction: 1 | -1): void => {
        if (!findMatches.length) return
        const next = stepMapFind(findMatches.length, Math.min(findIndex, findMatches.length - 1), direction)
        setFindIndex(next)
        revealFound(findMatches[next])
    }

    const listIds = useMemo(
        () => (tree && scope.view === 'list' ? [...tree.descendants, ...tree.ancestors, ...tree.siblings, ...tree.other].map(entry => entry.session.id) : []),
        [tree, scope.view]
    )
    const listPeeks = useBoardPeeks(listIds, active && listIds.length > 0)
    const [peekId, setPeekId] = useState<string | null>(null)
    useEffect(() => {
        if (!hoverId) {
            setPeekId(null)
            return
        }
        const timer = window.setTimeout(() => setPeekId(hoverId), HOVER_PEEK_DELAY_MS)
        return () => window.clearTimeout(timer)
    }, [hoverId])
    const hoverIds = useMemo(() => (peekId && !others.has(peekId) ? [peekId] : []), [peekId, others])
    const hoverPeeks = useBoardPeeks(hoverIds, active && peekId !== null)
    // A peek that brings nothing new does not render, so the card's 「now」 needs its own clock — only while a card is
    // up, so a map nobody hovers renders nothing for it (#249 review).
    const [agoClock, setAgoClock] = useState(0)
    useEffect(() => {
        if (!active || peekId === null) return
        const timer = window.setInterval(() => setAgoClock(tick => tick + 1), AGO_REFRESH_MS)
        return () => window.clearInterval(timer)
    }, [active, peekId])

    const setFilter = (next: RelationFilterKey): void => {
        setFilterState(next)
        storeRelationFilter(next)
    }
    const setOrder = (next: RelatedOrder): void => {
        setOrderState(next)
        storeRelatedOrder(next)
    }
    const center = useCallback((id: string) => {
        setHoverId(null)
        onScope({ around: id, view: 'map' })
    }, [onScope])

    const card = useMemo((): MapNodeCardModel | null => {
        const found = hoverId ? index.get(hoverId) : undefined
        if (!hoverId || !found) return null
        const status = statuses.get(hoverId)
        const state = status?.state ?? 'idle'
        const peek = hoverPeeks.get(hoverId)
        const line = state === 'waiting' && status?.question ? { line: status.question, lineKind: 'question' as const }
            : state === 'error' && status?.error ? { line: status.error, lineKind: 'error' as const }
            : state === 'working' && status?.retry ? { line: status.retry, lineKind: 'error' as const }
            : { line: peek?.lastLine ?? '', lineKind: 'line' as const }
        const up = sessionTreeFor(mapRelations, hoverId, shownWorkspaces, 'oldest').ancestors
        return {
            id: hoverId,
            name: found.session.name,
            remote: found.session.remote ? { host: found.session.remote.host, cwd: found.session.remote.cwd } : undefined,
            state,
            ...line,
            // ancestors come farthest first; the card reads nearest first
            path: [...up].reverse().map(entry => entry.session.name),
            ago: formatAgo(peek?.lastOutputAt, Date.now()),
            agent: chatAgentOf(found.session.cliToolName) ?? found.session.remote?.conversation?.agent ?? agentOfCommand(found.session.cliCommand ?? found.session.initialCommand ?? found.session.remote?.command),
            templateId: found.session.templateId
        }
        // agoClock: not read, but its tick is what reads Date.now() again for a quiet session
    }, [hoverId, index, statuses, hoverPeeks, mapRelations, shownWorkspaces, agoClock])

    // Esc while the tab is in front: the list's layers first (New session box, help, name filter), then back to the
    // session tab. On the window, not the page: a closed box or a removed row leaves the focus on the body. Only while
    // in front — a tab behind must leave Esc to the terminal (an agent's Stop).
    const onBackRef = useRef(props.onBack)
    onBackRef.current = props.onBack
    useEffect(() => {
        if (!active) return
        let layerOpenAtKeyDown = false
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.defaultPrevented) return
            if (event.key === 'Backspace' || (hasPrimaryModifier(event) && !event.shiftKey && !event.altKey && event.code === 'KeyF')) {
                mapKey(event)
                return
            }
            if (event.key !== 'Escape' || event.isComposing) return
            const target = event.target as Node | null
            const page = root.current
            if (!page || (target && target !== document.body && !page.contains(target))) return
            // Focus on the body with a popover open elsewhere (the inbox listens on the document): that Esc is the
            // popover's. Read before any handler ran — the popover this same Esc closes is gone by the time it gets here.
            if ((!target || target === document.body) && layerOpenAtKeyDown) return
            event.preventDefault()
            event.stopPropagation()
            if (escapeRef.current?.()) return
            // a session's panel beside the map closes first; the next Esc goes back
            if (closePeekRef.current?.()) return
            onBackRef.current()
        }
        // ⌫ (report 71fef679) and ⌘F (cc5b1e47): the Map's own keys, from the page or the body — never from a text box
        // (the find box, Around ▾, the List's name filter, a session panel's chat), where ⌫ deletes a character.
        const mapKey = (event: KeyboardEvent): void => {
            const target = event.target as HTMLElement | null
            const page = root.current
            if (!page || (target && target !== document.body && !page.contains(target))) return
            // a menu, dialog or popover over the Map (the pill's session menu, Settings, the inbox) has the keyboard:
            // ⌫ must not move the map behind it, ⌘F must not pull the focus out of it (#278 review 1)
            if (otherLayerOpen(page)) return
            if (target?.closest?.('[data-map-focus]')) return
            if (event.key === 'Backspace') {
                // a held ⌫ is one press, not one centre back per repeat (#278 review 2)
                if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
                if (target && (target.isContentEditable || target.closest('input, textarea, select, [contenteditable="true"]'))) return
                if (goBackRef.current()) event.preventDefault()
                return
            }
            if (target?.closest?.('[data-session-peek]')) return
            const input = findRef.current
            if (!input) return
            event.preventDefault()
            event.stopPropagation()
            input.focus()
            input.select()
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
    }, [active])

    const pickerSessions = useMemo(
        () => entries.map(entry => ({ id: entry.session.id, name: entry.session.name, workspaceName: entry.workspace.name })),
        [entries]
    )
    const onShowSessionsRef = useRef(props.onShowSessions)
    onShowSessionsRef.current = props.onShowSessions
    const go = useCallback((id: string) => {
        setPanelId(null)
        onShowSessionsRef.current([id])
    }, [])
    // A click opens the session in a panel beside the map (fb-1203 b943c54c); Enter and «Go to session» still go there.
    const [panelId, setPanelId] = useState<string | null>(null)
    const panelSession = panelId ? index.get(panelId)?.session ?? null : null
    // the panel's last activity (#295 review 2): read for that one session while it is open; until the first answer,
    // the hover card's peek of the same pill (a click comes after a hover) fills it
    const panelIds = useMemo(() => (panelId ? [panelId] : []), [panelId])
    const panelPeeks = useBoardPeeks(panelIds, active && panelId !== null)
    const panelLastOutputAt = panelId ? panelPeeks.get(panelId)?.lastOutputAt ?? hoverPeeks.get(panelId)?.lastOutputAt : undefined
    const panelExited = panelId ? (panelPeeks.get(panelId) ?? hoverPeeks.get(panelId))?.state === 'exited' : false
    // a reply thread (an `opened` pair with a reply anchor — threadSessionIds) opens at its fork, as in Chat
    const panelForkedAt = panelId
        ? relations.find(relation => !relation.dismissed && relation.kind === 'opened' && relation.anchor && relation.to === panelId)?.at
        : undefined
    // the session ended or left the map: its panel goes with it
    useEffect(() => {
        if (panelId && (!panelSession || (hidden.has(panelId) && panelId !== around))) setPanelId(null)
    }, [panelId, panelSession, hidden, around])
    // Around › List draws no panel: leaving the map for the list closes it; so does the Map going behind (#262 review 5)
    const listShown = Boolean(around && tree && scope.view === 'list')
    useEffect(() => {
        if (listShown || !active) setPanelId(null)
    }, [listShown, active])
    /** Closes the panel and gives the focus back to the pill it came from (#262 review 6). */
    const closePanel = (): void => {
        if (!panelId) return
        const id = CSS.escape(panelId)
        setPanelId(null)
        window.requestAnimationFrame(() => {
            root.current?.querySelector<HTMLElement>(`[data-map-node="${id}"]`)?.focus()
        })
    }
    closePeekRef.current = panelId ? () => { closePanel(); return true } : null
    // The App's ⌘W reads the panel drawn now (in front, the map shown, the session still there — fb-1204b 63e93f3f).
    const onPeekChangeRef = useRef(props.onPeekChange)
    onPeekChangeRef.current = props.onPeekChange
    const shownPanelId = active && !listShown && panelSession ? panelSession.id : null
    useEffect(() => {
        onPeekChangeRef.current?.(shownPanelId)
    }, [shownPanelId])
    useEffect(() => () => onPeekChangeRef.current?.(null), [])

    const canvasHandlers = {
        active,
        names,
        remotes,
        others: otherMacNames,
        bots: botFacesById,
        stateOf,
        hoverId,
        onHover: setHoverId,
        onGo: go,
        onPeek: setPanelId,
        onBeside: props.onShowBeside,
        onCenter: center,
        card: card ? <MapNodeCard model={card} /> : hoverId && others.has(hoverId) ? <OtherMacCard session={others.get(hoverId)!} /> : undefined,
        zoom,
        found,
        currentFound
    }

    // Right-click on a pill: the sidebar row's session menu (fb-1203 6d9a9b3b), drawn by the App. The pill's hover
    // card closes first — it would sit under the menu.
    const onContextMenu = (event: React.MouseEvent): void => {
        const id = (event.target as Element).closest<HTMLElement>('[data-map-node]')?.dataset.mapNode
        if (!id) return
        event.preventDefault()
        // its menu is its own Mac's
        if (others.has(id)) return
        setHoverId(null)
        const below = hiddenSessionIds({ projects: [], branches: [id], sessions: [] }, workspaces, listedEntries, drawnRelations).size - 1
        requestPageSessionMenu({ x: event.clientX, y: event.clientY, sessionId: id, inMap: id !== around, mapBranchBelow: Math.max(0, below) })
    }

    return (
        <div
            ref={root}
            tabIndex={-1}
            data-map-page
            data-map-around={around ?? undefined}
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            <MapToolbar
                aroundId={around}
                aroundName={around ? names.get(around) ?? '' : ''}
                total={entries.length + others.size}
                view={scope.view}
                onView={view => onScope({ ...scope, view })}
                filter={filter}
                counts={counts}
                onFilter={setFilter}
                onAll={() => onScope({ ...scope, around: null })}
                onAround={id => onScope({ ...scope, around: id })}
                fallbackAroundId={viewedSessionId}
                sessions={pickerSessions}
                backLabel={backLabel}
                onBack={() => { history.goBack() }}
                focus={<MapFocusMenu hiddenCount={hiddenCount} />}
                find={showsCanvas ? (
                    <MapFind ref={findRef} query={findQuery} onQuery={setFind} count={findMatches.length} index={Math.min(findIndex, Math.max(0, findMatches.length - 1))} onStep={stepFind} />
                ) : undefined}
            />
            {around && tree && scope.view === 'list' && !active ? (
                // Behind the sessions the list is not kept: its name filter, ticks and New session box start afresh
                // when the tab comes back, as the dialog's did when it opened again (④).
                <div className="flex-1 min-h-0" data-map-list-parked />
            ) : around && tree && scope.view === 'list' ? (
                <RelatedList
                    sessionId={around}
                    ownerName={names.get(around) ?? ''}
                    workspaces={workspaces}
                    tree={tree}
                    filter={filter}
                    order={order}
                    onOrder={setOrder}
                    peeks={listPeeks}
                    onShowSessions={props.onShowSessions}
                    templates={props.templates}
                    onCreateSession={props.onCreateSession}
                    escapeRef={escapeRef}
                />
            ) : (
                <div className="flex-1 min-h-0 session-peek-row">
                    <div ref={bodyRef} className="flex-1 min-w-0 min-h-0 overflow-auto select-none" data-map-scroll onContextMenu={onContextMenu}>
                        {aroundLayout ? (
                            <MapCanvas
                                layout={aroundLayout}
                                nodeHeight={AROUND_NODE_HEIGHT}
                                centerId={around ?? undefined}
                                notes={{ below: aroundLayout.belowNotes, above: aroundLayout.aboveNote }}
                                {...canvasHandlers}
                            />
                        ) : forest && forest.nodes.length > 0 ? (
                            <MapCanvas layout={forest} nodeHeight={FOREST_NODE_HEIGHT} notes={{ looseTop: forest.looseTop, botsTop: forest.botsTop, botGrounds: forest.botGrounds }} {...canvasHandlers} />
                        ) : (
                            <div className="px-4 py-8 text-center text-xs text-gray-500" data-map-empty>No sessions yet.</div>
                        )}
                    </div>
                    {/* in front only — a Map behind draws nothing; its panel is cleared when it goes behind */}
                    {panelSession && active && (
                        <SessionPeekPanel
                            session={panelSession}
                            state={stateOf(panelSession.id)}
                            exited={panelExited}
                            forkedAt={panelForkedAt}
                            lastOutputAt={panelLastOutputAt}
                            fontSize={props.fontSize}
                            preferences={props.chatPreferences}
                            onClose={closePanel}
                            onGoToSession={id => { setPanelId(null); props.onShowSessions([id]) }}
                            onRename={props.onRenameSession}
                            onSessionLink={props.onSessionLink}
                        />
                    )}
                </div>
            )}
            <div className="shrink-0 pl-4 pr-2 py-1 border-t border-white/10 text-[11px] text-gray-500 flex items-center gap-3" data-map-status>
                <span className="truncate min-w-0 flex-1">
                    {around && tree && scope.view === 'list'
                        ? 'Click a session to go there · Esc goes back to the session tab'
                        : 'Click a session to open it beside the map · Drag an empty spot to move the map · ⌘ Click or Enter to go to session · ⌥ Click to open it side by side · Double-click to center the map on it · Right-click for its menu · Esc goes back to the session tab'}
                </span>
                {/* the zoom lives in this row, not over the map: there it covered pills and the scroll bar (#261 review) */}
                {showsCanvas && (
                    <MapZoomControls zoom={zoom} onZoom={(key) => {
                        const next = nextMapZoom(askedZoom.current, key)
                        if (next !== null) setZoom(next)
                    }} />
                )}
            </div>
        </div>
    )
}
