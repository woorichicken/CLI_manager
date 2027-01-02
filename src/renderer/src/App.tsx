import React, { useLayoutEffect, useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { flushSync } from 'react-dom'
import { endPickingOutside } from './utils/starred'
import { SendCodeError } from './components/NewSessionDialog'
import type { NewRemoteSessionRequest } from '../../shared/remoteSession'
import { nameRemoteHosts } from '../../shared/remoteHosts'
import { withoutWorkspace } from '../../shared/worktreeRows'
import { SessionLabelsHost } from './components/Sidebar/SessionLabelsDialog'
import { StarWindow } from './components/StarWindow'
import { SendToAgentHost } from './components/SendToAgentDialog'
import type { SessionWorkRole } from '../../shared/sessionLabels'
import { Sidebar, type SidebarRenameRequest } from './components/Sidebar/index'
import { PhoneBadge } from './components/PhoneBadge'
import { TerminalView, requestOpenTerminalPath, requestTerminalPage } from './components/TerminalView'
import { SessionMemo, SessionMemoHandle } from './components/SessionMemo'
import { focusedThreadMemoSessionId } from './components/memoHosts'
import { StatusBar } from './components/StatusBar'
import { Settings } from './components/Settings'
import { GitPanel } from './components/GitPanel'
import { DiffModal } from './components/DiffModal'
import { FileSearch } from './components/FileSearch'
import { ConfirmationModal } from './components/Sidebar/Modals'
import { aiControlTitle, visibleAiControl, DEFAULT_CONTROL_API, DEFAULT_MEMO_PAPER, DEFAULT_PHONE, Workspace, WorkspaceFolder, TerminalSession, UserSettings, IPCResult, EditorType, TerminalTemplate, PortActionLog, SessionStatus, SplitTerminalLayout, AgentStatusSource, headerButtonShown, pluginHeaderButtonShown, type HeaderButtonId, type TabShortcutAction, APP_PAGE_TABS_WITH_STATUS, withChangedSettings, LIVE_SETTINGS, homeWorkspaceShown, playgroundShown, asleepBotsShown, botsShown, hiddenBotNames } from '../../shared/types'
import { getErrorMessage } from './utils/errorMessages'
import { requestSidebarSearch } from './utils/sidebarSearchRequest'
import { SidebarRail } from './components/Sidebar/SidebarRail'
import { useMediaQuery } from './hooks/useMediaQuery'
import { requestSidebarView, viewShortcutTarget, SIDEBAR_VIEW_REQUEST_EVENT } from './utils/sidebarViewRequest'
import { useKnownBots } from './hooks/useBots'
import { useBotFaces } from './hooks/useBotFaces'
import { noteScreenChoice, screenChoiceCount } from './utils/screenChoice'
import { botHomePaths, botHomePlaces, botPlaceOf, botRowOfSession, comparablePath, hideBotProblem, sidebarBots, withBotHomesAsRows, withHiddenBot } from './utils/bots'
import { PanelLeft, Search, LayoutGrid, MessageSquare, Megaphone, Monitor, Repeat, GitCompare, Bot, Globe } from 'lucide-react'
import { SplitTerminalHeader } from './components/SplitTerminalHeader'
import { SessionBreadcrumb } from './components/SessionBreadcrumb'
import { SessionViewToggle } from './components/SessionViewToggle'
import { SessionChatSlot } from './components/SessionChatSlot'
import { RemoteConnectionBar } from './components/RemoteConnectionBar'
import { ChatFilePreview } from './components/ChatFilePreview'
import { isAgentSession, setAgentPending, useAgentPendingVersion } from './utils/agentSession'
import { startRemoteSessionStates, withHostAway } from './hooks/useRemoteSessionStates'
import { startHostCatalog } from './hooks/useHostCatalog'
import { applyOpenInChat, applyRemoteChatDefaults, syncVisibleRemoteViews, watchOpenInChatStart, getSessionViewMode, setSessionViewMode } from './hooks/useSessionViewMode'
import { focusTerminalInput, showSessionTerminal, TERMINAL_FOCUS_TRIES } from './utils/showSessionTerminal'
import { sendChatCommand } from './components/ChatView/chatContext'
import { Bands } from './components/Bands'
import { HandoffNoticeToast } from './components/ChatView/HandoffNoticeToast'
import { showHandoffNotice } from './components/ChatView/draftHandoff'
import { switchSessionView } from './utils/sessionViewSwitch'
import { buildSessionBreadcrumb } from './utils/sessionBreadcrumb'
import { RelatedSessionsButton } from './components/RelatedSessions/RelatedSessionsButton'
import { HeaderChecklists } from './components/Checklists/HeaderChecklists'
import { ParentSessionButton, SessionHistoryButtons } from './components/SessionNavButtons'
import { useSessionHistory } from './hooks/useSessionHistory'
import { inputOf, focusSessionInput, noteApiShownSession, returnFocusToSession, setActiveSplitSession, trackSessionInputFocus } from './utils/sessionInputFocus'
import { MapPage, type MapScope } from './components/Map/MapPage'
import { FullscreenTerminalView } from './components/FullscreenTerminalView'
import { SystemMonitorPage } from './components/SystemMonitorPage'
import { NoticesPage } from './components/Notices/NoticesPage'
import { BotsPage } from './components/Bots/BotsPage'
import { PluginsPage } from './components/Plugins/PluginsPage'
import { LoopPage } from './components/LoopDashboard/LoopPage'
import { FirstRun, type WizardResult } from './components/Onboarding'
import type { SessionHideItem } from './components/Sidebar/ContextMenus'
import { WhatsNewLayer } from './components/WhatsNew/WhatsNewLayer'
import { setMainAgent } from './hooks/useMainAgent'
import type { OnboardingState } from '../../shared/onboarding'
import { UpdateNotification, UpdateStatus } from './components/UpdateNotification'
import { BusyOverlay } from './components/BusyOverlay'
import { FeedbackGate } from './components/Feedback/FeedbackGate'
import { resumeCommandFor } from './utils/resumeCommand'
import { isMac, TRAFFIC_LIGHTS_CLEAR_X } from './utils/platform'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import { mostRecentOtherSession, neighborSession, orderForAllSessions, sessionsInSidebarOrder, sidebarWorkspaceOrder, type SessionLanding } from './utils/sessionNavigation'
import { describeSessionLinkProblems, followSessionLink, MAX_LINKED_SESSIONS, parseSessionLink, resolveSessionLink } from './utils/sessionLink'
import { useTemplates } from './hooks/useTemplates'
import { useSessionRelations } from './hooks/useSessionRelations'
import { useSessionFolders } from './hooks/useSessionFolders'
import { InboxPage, useInboxOpening } from './components/Inbox/InboxPage'
import { InboxButton } from './components/Inbox/InboxButton'
import { parentSessionsOf, sessionsBelow, threadOriginsOf, threadSessionIds, unlistedSessionIds, withoutThreadSessions } from './utils/relatedSessions'
import { countHiddenBelow, endChoice, endSessionPrompt, withClosedHereHint } from './utils/endSessionPrompt'
import { setSessionCatalog } from './utils/sessionMentions'
import { setScreenStatusOptions } from './hooks/useSessionScreenStatus'
import { setActiveShortcuts, useShortcutHint, useShortcutKeys } from './utils/shortcutHints'
import { useSessionTabs } from './hooks/useSessionTabs'
import { SessionTabBar, type SessionTabBarHandle, type SessionTabEntry } from './components/SessionTabs/SessionTabBar'
import type { SessionTabMenuActions } from './components/SessionTabs/SessionTabMenu'
import { closeSessionTab, stepTabRow, tabRow, tabsToClose } from '../../shared/sessionTabs'
import { splitAfterDrop, splitBlockedReason, splitCells, SPLIT_DIVIDER_PX, splitHeadersWide, PANE_HEADER_WIDE_PX, PANE_HEADER_COMPACT_PX } from './utils/splitLayout'
import { SplitDividers } from './components/SplitDividers'
import { SplitDropZone } from './components/SplitDropZone'
import { DocSplitPane } from './components/HtmlDoc/DocSplitPane'
import { PluginSplitPane } from './components/Plugins/PluginSplitPane'
import { PluginsHeaderButton } from './components/Plugins/PluginsHeaderButton'
import { PluginTabPage } from './components/Plugins/PluginTabPage'
import { PluginHeaderButtons } from './components/Plugins/PluginHeaderButtons'
import { PluginInstallRequests } from './components/Plugins/PluginInstallRequests'
import { PageTabCovered } from './hooks/usePageTabFocus'
import { usePluginTabs, isAppPageTab, requestAppPageTab, BOARD_TAB_ID, MAP_TAB_ID, MONITOR_TAB_ID, PLUGINS_TAB_ID, LOOP_TAB_ID, NOTICES_TAB_ID, BOTS_TAB_ID, MEMOS_TAB_ID, CHECKLISTS_TAB_ID, INBOX_TAB_ID, browserTabOfPage, STATUS_TAB_NAMES, onAppPageTabRequest } from './hooks/usePluginTabs'
import { BrowserPage, useBrowserState, type BrowserSessionChoice } from './components/Browser/BrowserPage'
import { chatPreferencesOf } from '../../shared/conversation'
import { chatInUse } from '../../shared/quickReplySource'
import { useQuickReplySource } from './hooks/useQuickReplySource'
import { openInBrowserTab } from './utils/openInBrowserTab'
import { addToDraft } from './components/ChatView/draftStore'
import { chatAgentOf } from '../../shared/conversation'
import { placeInList, type PlaceInList } from '../../shared/endedSessions'
import { BoardPage } from './components/Board/BoardPage'
import { ChecklistsPage } from './components/Checklists/ChecklistsPage'
import { MemosPage } from './components/Memos/MemosPage'
import { PageSessionMenuHost } from './components/PageSessionMenu'
import { requestGoToFolder } from './utils/goToFolderRequest'
import { usePlugins } from './hooks/usePlugins'
import { zoomFocusedDocument } from './components/HtmlDoc/HtmlDocView'
import { zoomFocusedMap } from './utils/mapZoom'
import { zoomFocusedChat } from './components/ChatView/chatZoom'
import { zoomFocusedBrowser } from './components/Browser/browserZoom'
import { useDocPanes } from './hooks/useDocPanes'
import { useSplitPanePress } from './hooks/useSplitPanePress'
import { useSplitDrop, type SessionDrag } from './hooks/useSplitDrop'
import { isDocPaneId, pluginPanesToClose, sessionPaneIds, splitAfterRemoveAll, splitAfterSwap, splitPanesGone } from './utils/docPanes'
import { GettingStartedCard } from './components/GettingStarted/GettingStartedCard'
import { builtinTemplateOf } from '../../shared/gettingStarted'
import { pluginsKeptAfterFailedRestart, pluginsWithPanel } from '../../shared/plugins'
import { useGettingStarted } from './hooks/useGettingStarted'
import { OPEN_SETTINGS_EVENT, readSettingsRequest, type RequestableSettingsTab } from './utils/openSettings'

/** Let the window settle before spending anything on a network check. */
const UPDATE_CHECK_STARTUP_DELAY_MS = 2000

/**
 * Re-check while the app stays open. Six hours is frequent enough that a
 * release reaches a long-running install the same day, and rare enough that it
 * is invisible in request volume.
 */
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

/** Minimum gap between focus-triggered checks, so alt-tabbing costs nothing. */
const UPDATE_CHECK_FOCUS_THROTTLE_MS = 30 * 60 * 1000

/** How long a session link problem (closed or ambiguous session) stays on screen. */
const SESSION_NOTICE_MS = 4000
const LOOKING_FOR_SESSION = 'Looking for this session…'
const VIEW_PAGES = {
    board: { id: BOARD_TAB_ID, title: 'Work' },
    map: { id: MAP_TAB_ID, title: 'Map' },
    memos: { id: MEMOS_TAB_ID, title: 'Memos' }
} as const

/** The tab row with session tabs off: only page tabs. One array, so the row's memo sees no change. */
const NO_SESSION_TABS: SessionTabEntry[] = []
/** Main header, sidebar closed: the panel starts at x 0, the row has px-4 and gap-2 before the next item. */
const MAIN_HEADER_LIGHTS_SPACER = Math.max(0, TRAFFIC_LIGHTS_CLEAR_X - 16 - 8)
/** The left group's floor with the sidebar closed in a narrow window: the lights' spot plus the Open Sidebar button (390 wide). */
const CLOSED_HEADER_MIN_WIDTH = 32 + (MAIN_HEADER_LIGHTS_SPACER > 0 ? MAIN_HEADER_LIGHTS_SPACER + 8 : 0)

/** Where an ended session was in this window, for Undo to put it back. */
interface EndedPlace {
    tab: (PlaceInList & { preview: boolean }) | null
    split: { layout: SplitTerminalLayout; activeIndex: number } | null
    onScreen: boolean
}

function App() {
    const [rows, setWorkspaces] = useState<Workspace[]>([])
    const [confirmedHome, setConfirmedHome] = useState<{ requested: string; path: string } | null>(null)
    const mountedHomeSessions = useRef(new Set<string>())
    // Keep the same row, sessions and tab order. Only their launch directory was unknown.
    const workspaces = useMemo(() => {
        if (!confirmedHome) return rows
        return rows.map(row => row.pendingHomePath === confirmedHome.requested
            ? { ...row, pendingHomePath: undefined, path: confirmedHome.path,
                sessions: row.sessions.map(session => ({ ...session, cwd: confirmedHome.path })) }
            : row)
    }, [rows, confirmedHome])
    // A setting change can leave a new path pending. Existing terminals keep running
    // while a session that has never mounted still needs a confirmed directory.
    useEffect(() => {
        const home = workspaces.find(w => w.isHome)
        if (!home?.pendingHomePath) mountedHomeSessions.current = new Set(home?.sessions.map(s => s.id))
    }, [workspaces])
    const [folders, setFolders] = useState<WorkspaceFolder[]>([])
    // Folders of the sidebar's All sessions view; a session's membership is on the session itself
    const { sessionFolders, actions: sessionFolderActions } = useSessionFolders(setWorkspaces)
    // Workspace display order (only affects Sidebar, not terminal rendering)
    const [workspaceOrder, setWorkspaceOrder] = useState<string[]>([])
    // Session display order per workspace (only affects Sidebar, not terminal rendering)
    const [sessionOrders, setSessionOrders] = useState<Map<string, string[]>>(new Map())
    const [activeWorkspace, setActiveWorkspace] = useState<Workspace | null>(null)
    const [activeSession, setActiveSession] = useState<TerminalSession | null>(null)
    // The session on screen right now, for handlers that await (a confirmation dialog) and must
    // not judge by the session that was active when they started.
    const activeSessionIdRef = useRef<string | null>(null)
    useEffect(() => {
        activeSessionIdRef.current = activeSession?.id ?? null
    }, [activeSession])
    // what a host is called, for every place that shows where a session runs
    const [, setHostNamesRead] = useState(0)
    useEffect(() => {
        const read = (hosts: Parameters<typeof nameRemoteHosts>[0]): void => {
            nameRemoteHosts(hosts)
            setHostNamesRead((times) => times + 1)
        }
        void window.api.listRemoteHosts().then(read).catch(() => undefined)
        return window.api.onRemoteHostsChanged(read)
    }, [])
    const [settingsOpen, setSettingsOpen] = useState(false)
    const settingsStaysOpen = useRef(false)
    useEffect(() => {
        if (settingsOpen) noteScreenChoice()
    }, [settingsOpen])
    const [gitPanelOpen, setGitPanelOpen] = useState(false)
    const [diffModalOpen, setDiffModalOpen] = useState(false)
    const [fileSearchOpen, setFileSearchOpen] = useState(false)
    const [fileSearchMode, setFileSearchMode] = useState<'files' | 'content'>('files')

    // Session memo refs (keyed by session ID)
    const memoRefsMap = useRef<Map<string, SessionMemoHandle>>(new Map())

    // Split terminal view state
    const [splitLayout, setSplitLayout] = useState<SplitTerminalLayout | null>(null)
    const [activeSplitIndex, setActiveSplitIndex] = useState<number>(0) // Which pane is active in split view
    // Split view's headers are shorter (h-6): main re-centres the macOS traffic lights in them (91fce7bf r2).
    // main ignores it from any window but the main one (the grid window renders App too).
    const headerCompact = Boolean(splitLayout)
    useEffect(() => {
        if (isMac) window.api.setHeaderCompact(headerCompact)
    }, [headerCompact])

    // What went wrong with the last session link clicked (closed or ambiguous session)
    const [sessionNotice, setSessionNotice] = useState<string | null>(null)

    // The Map tab's scope (agent visualisation ④): every session, or one in the middle as a list or a map. ⌘⇧L opens it
    // around the session on screen, as does the main header's Related button (decision 0017 — the Related dialog moved in there).
    const [mapScope, setMapScope] = useState<MapScope>({ around: null, view: 'list' })
    const sessionRelations = useSessionRelations()
    // the Chat composer's `@` menu names sessions: it reads this list from a module store, not through props
    useEffect(() => setSessionCatalog({ workspaces, relations: sessionRelations }), [workspaces, sessionRelations])
    const isMainAppWindow = useMemo(() => new URLSearchParams(window.location.search).get('mode') !== 'fullscreen', [])
    const onScreenKey = [activeSession?.id ?? '', ...(splitLayout?.sessionIds ?? [])].join('\n')
    // a new agent session starts on Chat (once) — and goes back to its terminal if the agent never started
    useEffect(() => {
        if (workspaces.length === 0) return
        for (const id of applyOpenInChat(workspaces.flatMap(workspace => workspace.sessions ?? []))) {
            void window.api.clearOpenInChat(id)
            if (isMainAppWindow) watchOpenInChatStart(id, () => window.api.sessionShellInFront(id))
        }
    }, [workspaces, isMainAppWindow])

    // The session the user is looking at: the focused split pane, else the active tab. One place reports it
    // for the recently viewed order (sidebar All sessions, Related sort); main skips a repeat of the id already in front.
    const viewedPaneId = splitLayout ? splitLayout.sessionIds[activeSplitIndex] ?? null : activeSession?.id ?? null
    // a document pane (`doc:`) is not a session
    const viewedSessionId = viewedPaneId && !isDocPaneId(viewedPaneId) ? viewedPaneId : null
    useEffect(() => endPickingOutside(viewedSessionId), [viewedSessionId])
    const docPanes = useDocPanes({ splitLayout, setSplitLayout, activeSplitIndex, setActiveSplitIndex, activeSession, setActiveSession })
    // plugins (decision 0016): their panels open beside the session as one more pane
    const { overview: pluginsOverview } = usePlugins()
    // …or as a tab of their own, in front of the sessions (review 11-30)
    const closeBrowserPage = useCallback((pageId: string) => {
        const webTab = browserTabOfPage(pageId)
        if (webTab) void window.api.browser.close(webTab)
    }, [])
    // every web page is a tab of its own in this row, an agent's in the back (decision 0026, review 12-15)
    const browserState = useBrowserState()
    const pluginTabs = usePluginTabs(pluginsOverview, browserState, closeBrowserPage)
    const shownBrowserTab = browserTabOfPage(pluginTabs.activeId)
    const privateBrowserShown = browserState.tabs.some(tab => tab.id === shownBrowserTab && tab.isPrivate)
    useLayoutEffect(() => {
        void window.api.browser.shown(shownBrowserTab)
    }, [shownBrowserTab])
    const { open: openPage, showBrowser, backFromBrowser } = pluginTabs
    const onBrowserEscape = useCallback(() => backFromBrowser('escape'), [backFromBrowser])
    const selectPageTab = useCallback((pageId: string, title: string): void => {
        const browserId = browserTabOfPage(pageId)
        if (browserId) {
            // Main may still be processing a previous click, even if this tab looks active.
            void window.api.browser.select(browserId)
            if (pageId === pluginTabs.activeId) noteScreenChoice()
            else showBrowser()
        } else openPage(pageId, title)
    }, [openPage, showBrowser, pluginTabs.activeId])
    const openBlankBrowserTab = useCallback(async () => {
        noteScreenChoice()
        const choice = screenChoiceCount()
        const result = await window.api.browser.open('about:blank')
        if (result.ok && screenChoiceCount() === choice) showBrowser()
    }, [showBrowser])
    const toggleBrowser = (): void => {
        if (shownBrowserTab) backFromBrowser('header')
        else if (browserState.activeId) showBrowser()
        else void openBlankBrowserTab()
    }
    // Width of the terminal area, so a split pane wide enough can carry the single-view header (report 08343040).
    const [splitAreaWidth, setSplitAreaWidth] = useState(0)
    const splitAreaObserver = useRef<ResizeObserver | null>(null)
    const splitAreaRef = React.useCallback((el: HTMLDivElement | null) => {
        splitAreaObserver.current?.disconnect()
        splitAreaObserver.current = null
        if (!el) return
        setSplitAreaWidth(el.clientWidth)
        const observer = new ResizeObserver(() => setSplitAreaWidth(el.clientWidth))
        observer.observe(el)
        splitAreaObserver.current = observer
    }, [])
    useEffect(() => {
        if (viewedSessionId) void window.api.pushRecentSession(viewedSessionId)
    }, [viewedSessionId])
    // the keyboard's way back to the session (fb-1205b): the last terminal or Chat box that had it
    useEffect(() => trackSessionInputFocus(), [])
    // split view: the keyboard goes back to the active pane, not the one typed in last (review #303)
    const activeSplitSessionId = splitLayout ? viewedSessionId : null
    useEffect(() => setActiveSplitSession(activeSplitSessionId), [activeSplitSessionId])
    // A page tab (Map, Board, Loop, System Monitor, Plugins, a plugin) sent back — Esc, ⌘⇧L again, ⌘W, the header
    // button — left the keyboard on the page's body: back to the session on screen (86fd5a37). A page giving way to
    // another page keeps it; a click that sent the page back (a sidebar row) has put it somewhere already.
    const pageTabWasInFront = useRef<string | null>(null)
    /** …or the Control API did, showing the session under it: what was typed on the page is not for that session. */
    const apiSentPageBack = useRef(false)
    useEffect(() => {
        const page = pageTabWasInFront.current
        const pageStopped = page !== null && !isAppPageTab(page) && !pluginsWithPanel(pluginsOverview).has(page)
        // the input it came from only: a session that came forward meanwhile (the Control API's focus) gets no keyboard
        if (page && !pluginTabs.activeId && !apiSentPageBack.current && !pageStopped) returnFocusToSession()
        apiSentPageBack.current = false
        pageTabWasInFront.current = pluginTabs.activeId
    }, [pluginTabs.activeId])

    // Fullscreen terminal mode (for separate window)
    const [isFullscreenMode, setIsFullscreenMode] = useState(false)
    const [fullscreenSessionIds, setFullscreenSessionIds] = useState<string[]>([])

    // Grid view state (sessions currently open in grid window)
    const [gridViewSessionIds, setGridViewSessionIds] = useState<string[]>([])

    // Check URL parameters for fullscreen mode
    useEffect(() => {
        const params = new URLSearchParams(window.location.search)
        if (params.get('mode') === 'fullscreen') {
            setIsFullscreenMode(true)
            const sessions = params.get('sessions')
            if (sessions) {
                setFullscreenSessionIds(sessions.split(','))
            }
        }
    }, [])

    // Listen for grid view state changes
    useEffect(() => {
        const cleanup = window.api.onGridViewStateChanged((isOpen, sessionIds) => {
            setGridViewSessionIds(isOpen ? sessionIds : [])
        })
        return cleanup
    }, [])

    // Listen for CLI session detection (manual typing interception)
    useEffect(() => {
        const cleanup = window.api.onCliSessionDetected((data) => {
            setWorkspaces(prev => prev.map(ws => {
                if (ws.id !== data.workspaceId) return ws
                return {
                    ...ws,
                    sessions: ws.sessions.map(s => {
                        if (s.id !== data.sessionId) return s
                        return { ...s, cliSessionId: data.cliSessionId, cliToolName: data.cliToolName, cliCommand: data.cliCommand }
                    })
                }
            }))
        })
        return cleanup
    }, [])

    // A remote session's conversation, found on its host (0018 ②): its Chat reads a copy of the transcript
    const lostComposer = useRef<string | null>(null)
    useEffect(() => window.api.onRemoteConversation(updates => {
        const visible = new Set(onScreenKey.split('\n'))
        const byId = new Map(updates.map(update => [update.sessionId, update]))
        const apply = () => {
            if (isMainAppWindow) applyRemoteChatDefaults(updates, visible)
            setWorkspaces(previous => previous.map(ws => {
                if (!ws.sessions.some(session => byId.has(session.id))) return ws
                return { ...ws, sessions: ws.sessions.map(session => {
                    const update = byId.get(session.id)
                    if (!session.remote || !update) return session
                    const { conversation: _old, ...rest } = session.remote
                    const remote = update.conversation ? { ...rest, conversation: update.conversation } : rest
                    return { ...session, remote }
                }) }
            }))
        }
        const active = document.activeElement
        const sessionId = active?.closest<HTMLElement>('[data-session-id]')?.dataset.sessionId
        const previous = lostComposer.current
        const restored = previous && byId.get(previous)?.conversation ? previous : null
        if (restored) lostComposer.current = null
        if (isMainAppWindow && sessionId && byId.get(sessionId)?.conversation === null &&
            active?.matches('.chat-view textarea[data-app-shortcuts="true"]') && inputOf(sessionId) === active) {
            lostComposer.current = sessionId
        }
        const keyboard = active === document.body ? restored
            : sessionId && active?.matches('.xterm-helper-textarea') && byId.get(sessionId)?.openNow ? sessionId : null
        if (isMainAppWindow && keyboard && visible.has(keyboard)) {
            flushSync(apply)
            if (document.activeElement === active && getSessionViewMode(keyboard) === 'chat') inputOf(keyboard)?.focus()
        } else apply()
    }), [isMainAppWindow, onScreenKey])

    // A Codex waiting for its first message has a Chat too (its conversation file comes with that message)
    useAgentPendingVersion()
    // remote sessions' connection (host marks): main reads it from each terminal's output
    useEffect(() => startRemoteSessionStates(), [])
    useEffect(() => startHostCatalog(), [])
    useEffect(() => window.api.onAgentPending(({ sessionId, agent }) => setAgentPending(sessionId, agent)), [])

    useEffect(() => window.api.onSessionRestoreBlocked(({ sessionId, message }) => showHandoffNotice(sessionId, message)), [])

    // Track previous isClaudeCode state to detect exit transitions (true → false)
    const prevClaudeCodeRef = useRef<Map<string, boolean>>(new Map())

    // Session status tracking for Claude Code hooks (claude-squad style)
    // `source` records where a status came from so a heuristic guess cannot
    // overwrite an authoritative hook event between resolver round-trips.
    // `awaitingInput` marks the agent as blocked on a human, which the sidebar
    // renders differently from plain "finished".
    const [sessionStatuses, setSessionStatuses] = useState<Map<string, { status: SessionStatus, isClaudeCode: boolean, source?: AgentStatusSource, awaitingInput?: boolean }>>(new Map())
    const [settings, setSettings] = useState<UserSettings>({
        theme: 'dark',
        fontSize: 14,
        fontFamily: 'Monaco, Courier New, monospace',
        defaultShell: 'zsh',
        defaultEditor: 'vscode',
        portFilter: {
            enabled: true,
            minPort: 3000,
            maxPort: 9000
        },
        notifications: {
            enabled: false,  // 기본값을 false로 설정 (알림 끄기)
            tools: {
                cc: true,
                codex: true,
                gemini: true,
                generic: true
            }
        }
    })
    const memoPaper = settings.memoPaper ?? DEFAULT_MEMO_PAPER
    const quickReplySource = useQuickReplySource()
    const chat = useMemo(() => chatInUse(settings.chat, quickReplySource?.list), [settings.chat, quickReplySource])
    const chatPreferences = useMemo(() => chatPreferencesOf({ chat, showProgressReports: settings.showProgressReports, macMention: settings.macMention, showDocumentsInChat: settings.showDocumentsInChat }), [chat, settings.showProgressReports, settings.macMention, settings.showDocumentsInChat])
    // what a status dot shows (Settings › Sidebar, under Show Session Status): read by every row from a module store
    useEffect(() => setScreenStatusOptions({
        markUnseenDone: settings.markUnseenDone ?? true,
        statusSummary: settings.statusSummary ?? true,
        summarizeBranches: settings.summarizeCollapsedBranches ?? true
    }), [settings.markUnseenDone, settings.statusSummary, settings.summarizeCollapsedBranches])
    const [confirmationModal, setConfirmationModal] = useState<{
        isOpen: boolean
        title: string
        message: string
        onConfirm: () => void
    }>({
        isOpen: false,
        title: '',
        message: '',
        onConfirm: () => { }
    })

    // Sidebar state
    const [sidebarWidth, setSidebarWidth] = useState(256)
    const [isSidebarOpen, setIsSidebarOpen] = useState(true)
    const sessionTabBarRef = useRef<SessionTabBarHandle>(null)
    const [sidebarRenameRequest, setSidebarRenameRequest] = useState<SidebarRenameRequest | null>(null)
    const handleSidebarRenameRequest = useCallback((request: SidebarRenameRequest) => {
        setSidebarRenameRequest(current => current === request ? null : current)
    }, [])
    // closed, the sidebar leaves its rail (479b53c7); too narrow for it, two buttons in the main header
    const roomForRail = useMediaQuery('(min-width: 640px)')
    const showRail = !isSidebarOpen && roomForRail
    const closedInHeader = !isSidebarOpen && !roomForRail
    // A sidebar view asked for from outside the sidebar (What's new «Show me» on the Bots section) opens it first — the
    // sidebar is not mounted while closed and takes the request when it mounts.
    useEffect(() => {
        const open = (): void => setIsSidebarOpen(true)
        window.addEventListener(SIDEBAR_VIEW_REQUEST_EVENT, open)
        return () => window.removeEventListener(SIDEBAR_VIEW_REQUEST_EVENT, open)
    }, [])
    const hint = useShortcutHint()
    /** Settings › Sidebar › Header buttons (d5efaf86): a hidden button's shortcut still works */
    const showHeaderButton = (id: HeaderButtonId): boolean => headerButtonShown(settings, id)
    // Tooltips name the bindings set in Settings › Keyboard, not the defaults (report 386b0c76).
    useEffect(() => {
        setActiveShortcuts(settings.keyboard?.shortcuts)
    }, [settings.keyboard?.shortcuts])

    // Onboarding state
    const [showOnboarding, setShowOnboarding] = useState(false)
    const [onboarding, setOnboarding] = useState<OnboardingState>({})

    // Update notification state
    const [showUpdateNotification, setShowUpdateNotification] = useState(false)
    const [optionalUpdate, setOptionalUpdate] = useState(false)
    const [updateVersion, setUpdateVersion] = useState<string>('')
    const [updateStatus, setUpdateStatusState] = useState<UpdateStatus>('available')
    const updateStatusRef = useRef<UpdateStatus>('available')
    const setUpdateStatus = useCallback((status: UpdateStatus) => {
        updateStatusRef.current = status
        setUpdateStatusState(status)
    }, [])
    const [updatePercent, setUpdatePercent] = useState(0)
    const [updateError, setUpdateError] = useState('')
    // Installing an update closes every terminal and relaunches; that can take seconds.
    const [installingUpdate, setInstallingUpdate] = useState(false)
    // Until the stored sessions are on screen. Mounting many terminals at once
    // blocks the page for seconds (measured: 167 sessions → 5–9s) and an empty
    // window in the meantime reads as a hang.
    const [sessionsRestored, setSessionsRestored] = useState(false)

    // The tab row at the top of the main area (Settings › Sidebar 「Show Session Tabs」, default on).
    // Only the main window keeps tabs: grid/fullscreen windows render this App too.
    const sessionTabsEnabled = settings.showSessionTabs ?? true
    const previewTabsEnabled = settings.previewSessionTabs ?? true
    const sessionOwnerById = useMemo(() => {
        const owners = new Map<string, { workspace: Workspace; session: TerminalSession }>()
        for (const workspace of workspaces) for (const session of workspace.sessions) owners.set(session.id, { workspace, session })
        return owners
    }, [workspaces])
    const sessionIdsKey = useMemo(() => [...sessionOwnerById.keys()].join(','), [sessionOwnerById])
    // A session coming on screen by any path (a new session, a link, a split) sends a plugin page to the back. Session ids
    // only: moving a split pane's plugin into a tab leaves the sessions as they were, so the new tab stays in front.
    const onScreenSessionKey = (splitLayout ? sessionPaneIds(splitLayout.sessionIds) : viewedSessionId ? [viewedSessionId] : []).join(',')
    // Ending a session from a Board card's or a Map pill's menu changes what is on screen (a split pane leaves, a
    // neighbour lands); the page the person is working in stays in front for those changes (fb-1203 6d9a9b3b). Set by
    // handleRemoveSession once the end is confirmed (a cancel never sets it), and held until the session is gone from
    // the list: a split pane leaves a render before the session does (#260 review 1).
    const keepPageForEnded = useRef<string[] | null>(null)
    // The session the panel beside a page (Board, Map) shows, by page id — set by the page while the panel is drawn.
    // A ref, read by ⌘W only: a panel opening must not render the App again.
    const pagePeeks = useRef(new Map<string, string>())
    const setPagePeek = useCallback((pageId: string, sessionId: string | null): void => {
        if (sessionId) pagePeeks.current.set(pageId, sessionId)
        else pagePeeks.current.delete(pageId)
    }, [])
    /** Sessions whose end is being asked about or carried out (handleRemoveSession) — a second press waits it out. */
    const endingSessions = useRef(new Set<string>())
    const endedPlaces = useRef(new Map<string, EndedPlace>())
    const [restoredSessionId, setRestoredSessionId] = useState<string | null>(null)
    // A plugin's split panes closing because the plugin went off (report 6e3257ff) change what is on screen too, but the
    // person is at the switch — in the Plugins tab or Settings — and that page stays in front. Set by the effect that
    // closes them, read by the next render's screen-key effect, and cleared after every render (declared after it).
    const keepPageForPluginPanes = useRef(false)
    useEffect(() => {
        if (keepPageForEnded.current || keepPageForPluginPanes.current) return
        pluginTabs.sendBack()
    }, [onScreenSessionKey, pluginTabs.sendBack])
    useEffect(() => {
        keepPageForPluginPanes.current = false
    })
    // After the screen-key effect, so a removal that changes both in one render is still held there.
    useEffect(() => {
        const ended = keepPageForEnded.current
        if (ended && !ended.some(id => sessionOwnerById.has(id))) keepPageForEnded.current = null
    }, [sessionOwnerById])
    // What the person can see, for the sidebar's "Finished — not viewed yet" dot: nothing while a plugin's tab covers
    // the sessions. Sent only when it changes; main listens to the main window alone.
    const seenSessionKey = pluginTabs.activeId ? '' : onScreenSessionKey
    useEffect(() => {
        if (!isMainAppWindow) return
        window.api.setOnScreenSessions(seenSessionKey ? seenSessionKey.split(',') : [])
    }, [seenSessionKey, isMainAppWindow])
    // The Board and the Map need the status poller whatever the sidebar's setting: main runs it while one of them is
    // open (sent on mount too, so a reload — which drops the unsaved tabs — turns those reasons off).
    const statusTabsKey = APP_PAGE_TABS_WITH_STATUS.filter((name) => pluginTabs.tabs.some((tab) => STATUS_TAB_NAMES[tab.pluginId] === name)).join(',')
    useEffect(() => {
        if (!isMainAppWindow) return
        const open = statusTabsKey.split(',')
        for (const name of APP_PAGE_TABS_WITH_STATUS) window.api.setAppPageTabOpen(name, open.includes(name))
    }, [statusTabsKey, isMainAppWindow])
    // The Loop tab (fb-1204 6a5d4ff2 — it was the Loop window). Main asks for it on an attach run's «Open session»,
    // naming the loop terminal to show.
    const [loopReveal, setLoopReveal] = useState<{ terminalId: string; seq: number } | null>(null)
    const openLoopTab = pluginTabs.open
    useEffect(() => {
        if (!isMainAppWindow) return
        const off = window.api.onLoopShowPage((terminalId) => {
            openLoopTab(LOOP_TAB_ID, 'Loop')
            setLoopReveal((prev) => ({ terminalId, seq: (prev?.seq ?? 0) + 1 }))
        })
        // no Loop tab is in front after a load (a reload drops the tab, and main may still think it is)
        window.api.setLoopPageActive(false)
        return off
    }, [isMainAppWindow, openLoopTab])
    // ⌘W inside a plugin's frame reaches main only (another process); main's Window › Close sends it here instead of
    // closing the window: the plugin's tab in front closes, else the focused split pane if it is a plugin's (set below)
    const pluginFrameCloseRef = useRef<() => void>(() => {})
    useEffect(() => window.api.onPluginFrameCloseKey(() => {
        console.log('[plugin-frame-close] received')
        pluginFrameCloseRef.current()
    }), [])
    const sessionTabs = useSessionTabs({
        active: isMainAppWindow,
        enabled: sessionTabsEnabled,
        preview: previewTabsEnabled,
        ready: sessionsRestored,
        viewedSessionId,
        onScreenIds: splitLayout ? sessionPaneIds(splitLayout.sessionIds) : viewedSessionId ? [viewedSessionId] : [],
        sessionExists: (id) => sessionOwnerById.has(id),
        sessionsKey: sessionIdsKey,
    })

    // 터미널 폰트 크기 (settings.fontSize와 별도 관리 - Cmd+/-로만 조절)
    const [terminalFontSize, setTerminalFontSize] = useState(14)
    const skipSessionRestore = import.meta.env.VITE_NO_SESSION_RESTORE === 'true'

    // Custom templates for keyboard shortcuts (Cmd+T → number)
    const customTemplates = useTemplates(settingsOpen)

    // First-run checklist (fb-1120b) — the main window only; `workspaces` changing asks main again at once
    const gettingStarted = useGettingStarted(isMainAppWindow && sessionsRestored, workspaces)
    const gettingStartedState = showOnboarding ? null : gettingStarted.state
    const shortcutKeys = useShortcutKeys()

    useEffect(() => {
        if (!isMainAppWindow) return
        let alive = true
        window.api.onboardingGet().then((state) => {
            if (!alive) return
            setOnboarding(state)
            setMainAgent(state.mainAgent)
        }).catch(() => {})
        return () => { alive = false }
    }, [isMainAppWindow])


    // Authoritative status from official CLI hooks. Arrives independently of
    // the screen heuristic and always wins, including for the session that is
    // currently on screen — which the heuristic deliberately never reports on.
    useEffect(() => {
        let cancelled = false

        void window.api.getAgentStatusSnapshot().then((snapshot) => {
            if (cancelled || snapshot.length === 0) return
            setSessionStatuses(prev => {
                const next = new Map(prev)
                for (const update of snapshot) {
                    const current = next.get(update.terminalId)
                    next.set(update.terminalId, {
                        status: update.status,
                        isClaudeCode: current?.isClaudeCode ?? true,
                        source: update.source,
                        awaitingInput: update.awaitingInput
                    })
                }
                return next
            })
        })

        const unsubscribe = window.api.onAgentStatusUpdate((update) => {
            setSessionStatuses(prev => {
                const next = new Map(prev)
                const current = next.get(update.terminalId)
                next.set(update.terminalId, {
                    status: update.status,
                    isClaudeCode: current?.isClaudeCode ?? true,
                    source: update.source,
                    awaitingInput: update.awaitingInput
                })
                return next
            })
        })

        return () => {
            cancelled = true
            unsubscribe()
        }
    }, [])

    // AI Control API: sessions an AI opened, closed or handed back. Store is
    // already updated by the main process; this mirrors it into React state.
    // Sidebar ordering appends ids it has not seen, so orders need no update.
    const [pendingFocus, setPendingFocus] = useState<{ sessionId: string; byPerson: boolean } | null>(null)
    /**
     * The session the AI put on screen, while it stays there and until the person picks it. Its terminal and its Chat
     * do not take the keyboard: the user may be typing elsewhere, and the next keys would go to the agent.
     */
    const apiShowing = useRef<string | null>(null)
    useEffect(() => {
        if (apiShowing.current && !onScreenSessionKey.split(',').includes(apiShowing.current)) apiShowing.current = null
    }, [onScreenSessionKey])

    useEffect(() => {
        // Grid/fullscreen windows render the same App; only the main window follows focus requests.
        const isMainWindow = new URLSearchParams(window.location.search).get('mode') !== 'fullscreen'

        return window.api.onControlApiSession((event) => {
            switch (event.type) {
                case 'opened': {
                    const session = event.session
                    if (!session) return
                    const folder = event.folder
                    if (folder) setFolders(prev => prev.some(f => f.id === folder.id) ? prev : [...prev, folder])
                    setWorkspaces(prev => {
                        if (!prev.some(w => w.id === event.workspaceId)) {
                            return event.workspace ? [...prev, event.workspace] : prev
                        }
                        return prev.map(w => w.id === event.workspaceId && !w.sessions.some(s => s.id === session.id)
                            ? { ...w, sessions: [...w.sessions, session] }
                            : w)
                    })
                    if (event.focus && isMainWindow) {
                        if (!event.byPerson) noteApiShownSession(session.id)
                        setPendingFocus({ sessionId: session.id, byPerson: event.byPerson === true })
                    }
                    return
                }
                case 'updated': {
                    const session = event.session
                    if (!session) return
                    // Replace, not merge: a released session arrives without aiControl.
                    setWorkspaces(prev => prev.map(w => w.id === event.workspaceId
                        ? { ...w, sessions: w.sessions.map(s => s.id === session.id ? session : s) }
                        : w))
                    return
                }
                case 'closed':
                    setWorkspaces(prev => prev.map(w => w.id === event.workspaceId
                        ? { ...w, sessions: w.sessions.filter(s => s.id !== event.sessionId) }
                        : w))
                    setActiveSession(prev => (prev?.id === event.sessionId ? null : prev))
                    return
                case 'focus':
                    if (isMainWindow) {
                        // the Loop tab's Autocron Chat sent a command only the terminal shows: show it there,
                        // with «Back to Chat» — what the main window's own Chat does (SessionChatSlot)
                        if (event.terminal) {
                            showSessionTerminal(event.sessionId, event.terminal.command, TERMINAL_FOCUS_TRIES)
                        }
                        if (!event.byPerson) noteApiShownSession(event.sessionId)
                        setPendingFocus({ sessionId: event.sessionId, byPerson: event.byPerson === true })
                    }
                    return
                case 'workspaceRemoved': {
                    // Same cleanup as deleting a workspace from the sidebar, minus the store write.
                    const removedId = event.workspaceId
                    setWorkspaces(prev => prev.filter(w => w.id !== removedId))
                    setWorkspaceOrder(prev => prev.filter(wid => wid !== removedId))
                    setSessionOrders(prev => {
                        if (!prev.has(removedId)) return prev
                        const next = new Map(prev)
                        next.delete(removedId)
                        return next
                    })
                    setActiveWorkspace(prev => (prev?.id === removedId ? null : prev))
                    return
                }
            }
        })
    }, [])

    useEffect(() => window.api.onSessionRestored(({ workspaceId, session, order, later }) => {
        const ended = endedPlaces.current.get(session.id)
        if (later && ended) endedPlaces.current.set(session.id, { ...ended, split: null, onScreen: false })
        setWorkspaces(prev => prev.map(w => {
            if (w.id !== workspaceId || w.sessions.some(s => s.id === session.id)) return w
            const place = new Map(order.map((id, i) => [id, i]))
            return { ...w, sessions: [...w.sessions, session].sort((a, b) => (place.get(a.id) ?? order.length) - (place.get(b.id) ?? order.length)) }
        }))
        setSessionOrders(prev => new Map(prev).set(workspaceId, order))
        setRestoredSessionId(session.id)
    }), [])

    // 터미널 폰트 크기 조정 상수
    const MIN_FONT_SIZE = 8
    const MAX_FONT_SIZE = 32
    const FONT_SIZE_STEP = 1

    // Load workspaces, settings, and license info on mount
    useEffect(() => {
        let cancelled = false
        const settingsPromise = window.api.getSettings()
        const loadInitialData = async () => {
            const loadedWorkspaces = await window.api.getWorkspaces(true)
            const loadedFolders = await window.api.getFolders()
            if (cancelled) return
            setFolders(loadedFolders)
            if (skipSessionRestore) {
                // Clear all sessions but keep workspaces
                const workspacesWithoutSessions = loadedWorkspaces.map(w => ({
                    ...w,
                    sessions: []
                }))
                setWorkspaces(workspacesWithoutSessions)
            } else {
                if (isMainAppWindow) {
                    const defaults = loadedWorkspaces.flatMap(w => w.sessions ?? []).flatMap(session =>
                        session.remoteChatDefault ? [{ sessionId: session.id, defaultView: session.remoteChatDefault }] : [])
                    applyRemoteChatDefaults(defaults, new Set())
                }
                setWorkspaces(loadedWorkspaces)
            }
            // Initialize workspace order from loaded workspaces (regular workspaces only)
            const regularIds = loadedWorkspaces
                .filter(w => !w.isPlayground && !w.parentWorkspaceId && !w.isHome)
                .map(w => w.id)
            setWorkspaceOrder(regularIds)
            // Initialize session orders from loaded workspaces (skip if no restore)
            const initialSessionOrders = new Map<string, string[]>()
            if (!skipSessionRestore) {
                loadedWorkspaces.forEach(w => {
                    if (w.sessions && w.sessions.length > 0) {
                        initialSessionOrders.set(w.id, w.sessions.map(s => s.id))
                    }
                })
            }
            setSessionOrders(initialSessionOrders)
            setSessionsRestored(true)
        }

        const syncTrees = async (folder?: string) => {
            const settings = folder ? settingsRef.current : await settingsPromise.catch(() => null)
            if (cancelled || !isMainAppWindow || settings?.showWorktrees === false) return
            await window.api.syncWorktreeWorkspaces(folder, 'saved')
        }
        const unsubscribeTrees = window.api.onWorktreesChanged?.(({ added, removed, updated }) => {
            setWorkspaces(previous => {
                const next = previous.flatMap(workspace => {
                    if (removed.includes(workspace.id) && !workspace.sessions?.length) return []
                    const update = updated.find(row => row.id === workspace.id)
                    return [update ? { ...workspace, branchName: update.branchName } : workspace]
                })
                for (const tree of added) {
                    if (next.some(w => w.id === tree.parentWorkspaceId) && !next.some(w => w.id === tree.id || w.path === tree.path)) next.push(tree)
                }
                return next
            })
        })
        const checkHome = async (folder?: string) => {
            const settings = folder ? settingsRef.current : await settingsPromise.catch(() => null)
            if (cancelled || !isMainAppWindow || !settings?.homeWorkspacePath?.trim()) return
            if (folder && folder !== settings.homeWorkspacePath) return
            const home = (await window.api.getWorkspaces()).find(w => w.isHome)
            if (cancelled || !home || !homeWorkspaceShown(settings, home) || home.pendingHomePath) return
            if (settings.homeWorkspacePath !== settingsRef.current.homeWorkspacePath) return
            setConfirmedHome({ requested: settings.homeWorkspacePath, path: home.path })
        }
        const scan = (folder?: string, treesDone = false) => {
            void checkHome(folder).catch(err => console.error('Failed to check the home folder:', err))
            if (!treesDone) void syncTrees(folder).catch(err => console.error('[startup-sync] Failed to sync worktrees:', err))
        }
        const unsubscribe = window.api.onWorkspaceReadDelay?.(({ folder, retry, treesDone }) => {
            if (!retry) {
                const name = folder.split('/').pop() || folder
                showHandoffNotice('', folder === settingsRef.current.homeWorkspacePath
                    ? `Home sessions are waiting for “${name}”. Retrying automatically.`
                    : `Waiting for “${name}” to respond. Retrying automatically.`)
                return
            }
            scan(folder, treesDone)
        })

        loadInitialData().then(() => scan()).catch(err => {
            if (cancelled) return
            console.error('Failed to load workspaces:', err)
            // Never leave the loading screen up over a failure.
            setSessionsRestored(true)
        })

        settingsPromise.then(loadedSettings => {
            if (!cancelled && loadedSettings) {
                setSettings(loadedSettings)
                if (!loadedSettings.hasCompletedOnboarding) {
                    setShowOnboarding(true)
                }
            }
        }).catch(err => {
            console.error('Failed to load settings:', err)
        })
        return () => {
            cancelled = true
            unsubscribe?.()
            unsubscribeTrees?.()
        }
    }, [])

    const readyUpdate = useRef<{ version: string; optional: boolean } | undefined>(undefined)
    // found while another one was downloading: Try Again takes this one
    const nextUpdate = useRef<{ version: string; optional: boolean } | undefined>(undefined)
    const offerUpdate = useCallback((version: string, optional?: boolean, announce?: boolean) => {
        if (updateStatusRef.current === 'downloading') {
            nextUpdate.current = { version, optional: !!optional }
            return
        }
        if (updateStatusRef.current === 'ready' && version !== readyUpdate.current?.version) setUpdateStatus('available')
        setOptionalUpdate(!!optional)
        setUpdateVersion(version)
        if (announce) setShowUpdateNotification(true)
    }, [setUpdateStatus])

    // Check for updates on start, then keep checking.
    //
    // A startup-only check effectively means "never" for this app: it exists to
    // keep terminal sessions alive, so it is normally left running for weeks.
    // v1.6.0 shipped and the maintainer's own install sat on 1.5.1 for two
    // months because the app was never restarted.
    useEffect(() => {
        let cancelled = false

        const checkUpdate = async () => {
            try {
                const result = await window.api.checkForUpdate()
                if (cancelled) return
                if (result.success && result.hasUpdate && result.version) {
                    offerUpdate(result.version, result.optional, true)
                }
            } catch (error) {
                console.log('Update check failed:', error)
            }
        }

        // Check after a short delay to let the app initialize
        const startupTimer = setTimeout(checkUpdate, UPDATE_CHECK_STARTUP_DELAY_MS)
        const periodicTimer = setInterval(checkUpdate, UPDATE_CHECK_INTERVAL_MS)

        // Returning to the app is the moment a user is most receptive to an
        // update prompt, and it costs one request. Throttled so alt-tabbing
        // does not turn into a request per focus.
        let lastFocusCheck = 0
        const onFocus = () => {
            const now = Date.now()
            if (now - lastFocusCheck < UPDATE_CHECK_FOCUS_THROTTLE_MS) return
            lastFocusCheck = now
            void checkUpdate()
        }
        window.addEventListener('focus', onFocus)

        return () => {
            cancelled = true
            clearTimeout(startupTimer)
            clearInterval(periodicTimer)
            window.removeEventListener('focus', onFocus)
        }
    }, [offerUpdate])

    // Listen for update status changes (downloading, ready, etc.)
    useEffect(() => {
        const cleanup = window.api.onUpdateStatus((data) => {
            if (data.status === 'idle') {
                if (updateStatusRef.current !== 'available') return
                if (readyUpdate.current) {
                    setUpdateVersion(readyUpdate.current.version)
                    setOptionalUpdate(readyUpdate.current.optional)
                    setUpdateStatus('ready')
                    return
                }
                setShowUpdateNotification(false)
                setOptionalUpdate(false)
                setUpdateVersion('')
            } else if (data.status === 'available' && data.version) {
                if (data.optional !== undefined || updateStatusRef.current === 'ready') {
                    offerUpdate(data.version, data.optional, data.announce)
                }
            } else if (data.status === 'downloading') {
                setUpdateStatus('downloading')
                setUpdatePercent(data.percent || 0)
            } else if (data.status === 'ready' && data.version) {
                readyUpdate.current = { version: data.version, optional: !!data.optional }
                nextUpdate.current = undefined
                setUpdateVersion(data.version)
                setOptionalUpdate(!!data.optional)
                setUpdateStatus('ready')
                setShowUpdateNotification(true)
            } else if (data.downloadFailed && updateStatusRef.current !== 'ready') {
                setUpdateError(data.message || '')
                if (nextUpdate.current) {
                    setUpdateVersion(nextUpdate.current.version)
                    setOptionalUpdate(nextUpdate.current.optional)
                    nextUpdate.current = undefined
                }
                setUpdateStatus('failed')
                setShowUpdateNotification(true)
            } else if (data.status === 'installing') {
                setInstallingUpdate(true)
            }
        })
        return cleanup
    }, [offerUpdate, setUpdateStatus])

    // Cmd+/- 터미널 폰트 크기 조정 (Main process에서 IPC로 전달받음)
    // settings.fontSize는 UI용이므로 별도의 terminalFontSize 상태를 조절
    useEffect(() => {
        const cleanup = window.api.onTerminalZoom((key: string) => {
            // the chat comes before the Map: the Map's side panel holds one
            if (zoomFocusedDocument(key) || zoomFocusedChat(key) || zoomFocusedMap(key) || zoomFocusedBrowser(key)) return
            // Cmd/Ctrl + = 또는 + (확대)
            if (key === '=' || key === '+') {
                setTerminalFontSize(prev => Math.min(prev + FONT_SIZE_STEP, MAX_FONT_SIZE))
            }
            // Cmd/Ctrl + - (축소)
            else if (key === '-') {
                setTerminalFontSize(prev => Math.max(prev - FONT_SIZE_STEP, MIN_FONT_SIZE))
            }
            // Cmd/Ctrl + 0 (기본 크기로 리셋)
            else if (key === '0') {
                setTerminalFontSize(14)  // 기본 폰트 크기
            }
        })

        return cleanup
    }, [])

    const handleFirstRunDone = async (result: WizardResult): Promise<void> => {
        const { onboarding: next } = await window.api.onboardingFinish({ mainAgent: result.chosen || !result.skipped ? result.mainAgent : undefined, skipped: result.skipped })
        setOnboarding(next)
        setMainAgent(next.mainAgent)
        setShowOnboarding(false)
        setSettings(prev => ({ ...prev, hasCompletedOnboarding: true }))
        void gettingStarted.refresh()
        if (result.skipped || !result.workspace) return
        if (result.agentFound) {
            const template = builtinTemplateOf(result.mainAgent)
            await handleAddSession(result.workspace.id, 'regular', undefined, template.command, template.name, template.id)
        } else {
            await handleAddSession(result.workspace.id, 'regular', undefined, '', 'Terminal')
        }
    }

    const handleFirstRunFolder = (workspace: Workspace, added: boolean): void => {
        if (!added) return
        setWorkspaces(prev => prev.some(w => w.id === workspace.id) ? prev : [...prev, workspace])
        setWorkspaceOrder(prev => prev.includes(workspace.id) ? prev : [...prev, workspace.id])
    }

    const chooseSplitPane = useCallback((index: number): void => {
        noteScreenChoice()
        setActiveSplitIndex(index)
    }, [])
    useSplitPanePress(splitLayout?.sessionIds, activeSplitIndex, chooseSplitPane)

    /** The person's pick: the keyboard goes along, also to a session that is on screen already. */
    const handleSelect = (workspace: Workspace, session: TerminalSession) => {
        returnFocusToSession(session.id)
        apiShowing.current = null
        showSession(workspace, session)
    }

    const showSession = (workspace: Workspace, session: TerminalSession) => {
        noteScreenChoice()
        // a session shown (sidebar, tab, link, ⌘[ ]) comes in front of a plugin page
        pluginTabs.hide()
        // If in split view, replace the active pane's session
        if (splitLayout && splitLayout.sessionIds.length > 0) {
            const sessionIds = [...splitLayout.sessionIds]

            // If the session is already in split view, just set it as active
            const existingIndex = sessionIds.indexOf(session.id)
            if (existingIndex >= 0) {
                setActiveSplitIndex(existingIndex)
            } else {
                // Replace the active pane's session — a document pane there goes, so a page with uncopied words asks first (ec4c1682)
                const replaced = sessionIds[activeSplitIndex]
                const replaceActivePane = (): void => {
                    sessionIds[activeSplitIndex] = session.id
                    setSplitLayout({ ...splitLayout, sessionIds })
                }
                if (replaced && isDocPaneId(replaced)) docPanes.guardLeave([replaced], replaceActivePane)
                else replaceActivePane()
            }

            // Reset status for this session
            setSessionStatuses(prev => {
                const next = new Map(prev)
                const current = next.get(session.id)
                if (current) {
                    next.set(session.id, { ...current, status: 'idle' })
                }
                return next
            })
            return
        }

        // Single view mode
        setActiveWorkspace(workspace)
        setActiveSession(session)
        // 세션 선택 시 상태 초기화 (사용자가 확인했으므로 idle로 리셋)
        setSessionStatuses(prev => {
            const next = new Map(prev)
            const current = next.get(session.id)
            if (current) {
                next.set(session.id, { ...current, status: 'idle' })
            }
            return next
        })
    }

    // Sessions picked by id — from a session link or the Related list (Map tab).
    // One is shown the way a sidebar click shows it; several open side by side in split view.
    const showSessions = (refs: string[], notice?: string | null) => {
        const resolution = resolveSessionLink(refs.map(ref => ref.toLowerCase()), workspaces)
        setSessionNotice([notice, describeSessionLinkProblems(resolution)].filter(Boolean).join(' · ') || null)

        const linked = resolution.sessions
        if (linked.length === 1) {
            handleSelect(linked[0].workspace, linked[0].session)
        } else if (linked.length > 1) {
            // a new split replaces the one on screen, document panes with it (ec4c1682)
            const openSplit = (): void => {
                pluginTabs.hide()
                setSplitLayout({ sessionIds: linked.map(entry => entry.session.id) })
                setActiveSplitIndex(0)
                setActiveSession(null)
            }
            docPanes.guardLeave((splitLayout?.sessionIds ?? []).filter(isDocPaneId), openSplit)
        }
    }

    // Tab row: a tab is shown the way a sidebar click shows its session (in split view it takes the focused pane).
    const handleSelectTab = (sessionId: string): void => {
        const owner = sessionOwnerById.get(sessionId)
        if (owner) handleSelect(owner.workspace, owner.session)
    }

    // Closing a tab keeps the session (running, in the sidebar). The one on screen gives way to the tab beside it.
    const handleCloseTab = (sessionId: string): void => {
        const neighbor = sessionTabs.closeTab(sessionId)
        if (splitLayout?.sessionIds.includes(sessionId)) {
            handleRemoveFromSplit(sessionId)
            return
        }
        if (activeSession?.id !== sessionId) return
        const next = neighbor ? sessionOwnerById.get(neighbor) : undefined
        if (next) handleSelect(next.workspace, next.session)
        else setActiveSession(null)
    }

    // The tab menu's Close Others / to the Right / All: the same as × on each, at once. Panes of closed tabs leave
    // split view; when the session on screen goes, `focusId` (the right-clicked tab) takes its place.
    const handleCloseTabs = (closing: string[], focusId: string | null): void => {
        if (closing.length === 0) return
        const gone = new Set(closing)
        const showOnly = (id: string | null): void => {
            const owner = id ? sessionOwnerById.get(id) : undefined
            if (owner) {
                setActiveWorkspace(owner.workspace)
                setActiveSession(owner.session)
            } else {
                setActiveSession(null)
            }
        }
        // The tabs leave the row only when the action runs: a document pane's «Keep open» (ec4c1682) must leave them as they were.
        if (splitLayout) {
            if (!splitLayout.sessionIds.some(id => gone.has(id))) {
                sessionTabs.closeTabs(closing)
                return
            }
            const kept = splitLayout.sessionIds.filter(id => !gone.has(id))
            if (kept.length >= 2) {
                sessionTabs.closeTabs(closing)
                setSplitLayout({ ...splitLayout, sessionIds: kept, sizes: undefined })
                setActiveSplitIndex(Math.max(0, focusId ? kept.indexOf(focusId) : 0))
                return
            }
            // fewer than two panes left: the split ends, and a document pane left in `kept` goes with it (ec4c1682)
            docPanes.guardLeave(kept.filter(isDocPaneId), () => {
                sessionTabs.closeTabs(closing)
                setSplitLayout(null)
                setActiveSplitIndex(0)
                showOnly(sessionPaneIds(kept)[0] ?? focusId)
            })
            return
        }
        sessionTabs.closeTabs(closing)
        if (activeSession && gone.has(activeSession.id)) showOnly(focusId)
    }

    const splitWith = (sessionId: string, at?: number) =>
        splitAfterDrop(splitLayout?.sessionIds ?? null, activeSession?.id ?? null, sessionId, at)

    /** Beside what is on screen, at a place among the panes or last. */
    const openBeside = (sessionId: string, at?: number): void => {
        const result = splitWith(sessionId, at)
        if (result.kind !== 'layout') return
        // sizes reset: the panes are laid out again for the new count
        setSplitLayout({ ...(splitLayout ?? {}), sessionIds: result.sessionIds, sizes: undefined })
        if (!splitLayout) setActiveSession(null)
    }

    const tabMenu: SessionTabMenuActions = {
        onCloseMany: handleCloseTabs,
        sideBySideBlocked: (id) => splitBlockedReason(splitWith(id), splitLayout !== null),
        onOpenSideBySide: (id) => openBeside(id),
        onEndSession: (id) => {
            const owner = sessionOwnerById.get(id)
            if (owner) void handleRemoveSession(owner.workspace.id, id, false, 'tab')
        },
        hideItem: (id) => {
            const owner = sessionOwnerById.get(id)
            return owner && sessionHideItem(owner.session)
        },
        isPreview: (id) => sessionTabs.previewIds.includes(id),
        onKeepOpen: sessionTabs.keepTab,
        canMakePreview: (id) => previewTabsEnabled && sessionTabs.ids.includes(id) && !sessionTabs.previewIds.includes(id) && (splitLayout ? sessionPaneIds(splitLayout.sessionIds) : viewedSessionId ? [viewedSessionId] : []).includes(id),
        onMakePreview: sessionTabs.makePreview,
    }

    // ⌘⇧. / ⌘⇧, step over the row as drawn (report e4f2392b): session tabs and page tabs (Board, Map, a plugin's)
    // together, from the page in front or else the session on screen. With session tabs off the row is its pages.
    const handleStepTab = (direction: 1 | -1): void => {
        const row = tabRow(
            sessionTabsEnabled ? sessionTabEntries.map((tab) => tab.id) : [],
            pluginTabs.tabs.map((tab) => ({ id: tab.pluginId, slot: tab.slot }))
        )
        const target = stepTabRow(row, pluginTabs.activeId ?? viewedSessionId, direction)
        if (!target) return
        if (target.kind === 'page') {
            const tab = pluginTabs.tabs.find((entry) => entry.pluginId === target.id)
            if (tab) selectPageTab(tab.pluginId, tab.title)
            return
        }
        if (target.id !== viewedSessionId) {
            handleSelectTab(target.id)
            return
        }
        // the session already under the page: only the page goes behind — and the keyboard, which the page held, goes
        // back to what is on screen (the Chat's box or the terminal), as a click on its tab would give it
        pluginTabs.hide()
        const sessionId = target.id
        window.setTimeout(() => {
            if (getSessionViewMode(sessionId) === 'chat' && sendChatCommand(sessionId, 'focus')) return
            focusTerminalInput(sessionId)
        }, 60)
    }

    // The tab menu by keyboard (fb-1201 r2), on the tab on screen — the focused pane in split view, as ⌘⇧. steps from —
    // with the menu's own rules: Keep Open on a preview, Unpin on a kept tab that can be one again, else nothing.
    const handleTabShortcut = (action: TabShortcutAction): void => {
        // a plugin page in front: Close Tab closes it, as ⌘W does there; the rest would act on the session hidden under it
        if (pluginTabs.activeId) {
            if (action === 'closeTab') pluginTabs.close(pluginTabs.activeId)
            return
        }
        if (!sessionTabsEnabled) return
        const id = viewedSessionId
        // no tab on screen (a document pane, nothing shown): nothing — «others» would close every tab
        if (!id || !sessionTabs.ids.includes(id)) return
        if (action === 'toggleTabPin') {
            if (tabMenu.isPreview?.(id)) tabMenu.onKeepOpen?.(id)
            else if (tabMenu.canMakePreview?.(id)) tabMenu.onMakePreview?.(id)
            return
        }
        if (action === 'closeTab') {
            handleCloseTab(id)
            return
        }
        const scope = action === 'closeOtherTabs' ? 'others' : action === 'closeTabsToRight' ? 'right' : 'all'
        handleCloseTabs(tabsToClose(sessionTabs.ids, id, scope), scope === 'all' ? null : id)
    }

    // After a restart: the tab that was on screen comes back, once, unless something else is already shown.
    useEffect(() => {
        if (!sessionsRestored || !sessionTabs.loaded || !sessionTabsEnabled || !isMainAppWindow) return
        const restoreId = sessionTabs.takeRestoreId()
        if (!restoreId || activeSession || splitLayout) return
        const owner = sessionOwnerById.get(restoreId)
        if (owner) handleSelect(owner.workspace, owner.session)
    }, [sessionsRestored, sessionTabs.loaded, sessionTabsEnabled])

    const botFaces = useBotFaces()
    const sessionTabEntries: SessionTabEntry[] = useMemo(() => sessionTabs.ids.flatMap((id) => {
        const owner = sessionOwnerById.get(id)
        return owner ? [{ id, name: owner.session.name, title: botFaces.titleOf(owner.session), bot: botFaces.faceOf(owner.session), workspaceName: owner.workspace.name, preview: sessionTabs.previewIds.includes(id), ...(owner.session.remote ? { remoteHost: owner.session.remote.host } : {}) }] : []
    }), [sessionTabs.ids, sessionTabs.previewIds, sessionOwnerById, botFaces])

    const handleResumePrepared = (sessionId: string): void => {
        showSessions([sessionId])
        // This switch must not carry a Chat draft into the prepared shell command.
        setSessionViewMode(sessionId, 'terminal')
        showHandoffNotice(sessionId, 'Press Enter in the terminal to resume.')
        requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(`[data-session-id="${CSS.escape(sessionId)}"] .xterm-helper-textarea`)?.focus())
    }

    const linkActivity = useRef(0)
    useLayoutEffect(() => {
        linkActivity.current++
    }, [onScreenKey, activeSplitIndex, pluginTabs.activeId, sessionTabs.ids.join(','), mapScope])
    useEffect(() => {
        const movedOn = () => { linkActivity.current++ }
        const events = ['pointerdown', 'keydown', 'beforeinput', 'compositionstart', 'blur']
        for (const event of events) window.addEventListener(event, movedOn, event !== 'blur')
        return () => {
            for (const event of events) window.removeEventListener(event, movedOn, event !== 'blur')
        }
    }, [])

    const latestLink = useRef(0)
    const [pendingLink, setPendingLink] = useState<{
        ids: string[]; notice: string | null; choice: number | null; activity: number; request: number
    } | null>(null)
    useEffect(() => {
        if (!pendingLink) return
        setPendingLink(null)
        const { ids, notice, choice, activity, request } = pendingLink
        if (request !== latestLink.current) return
        if (choice === screenChoiceCount() && activity === linkActivity.current) return showSessions(ids, notice)
        const name = ids.length === 1 && sessionOwnerById.get(ids[0])?.session.name
        const back = name ? `${name} is back in the sidebar.` : ids.length ? `${ids.length} sessions are back in the sidebar.` : null
        setSessionNotice([back, notice].filter(Boolean).join(' · ') || null)
    }, [pendingLink])

    const openLinkedSessions = async (refs: string[], fromSidebar = false): Promise<void> => {
        const request = ++latestLink.current
        noteScreenChoice()
        const local = fromSidebar ? null : resolveSessionLink(refs, workspaces)
        if (local && !local.missing.length) return showSessions(refs)
        if (local?.sessions.length) showSessions(local.sessions.map(({ session }) => session.id))
        const choice = local?.sessions.length ? null : screenChoiceCount()
        const activity = linkActivity.current
        setSessionNotice(LOOKING_FOR_SESSION)
        try {
            const targets = fromSidebar ? { ids: refs, waiting: [] } : await window.api.getSessionLinkTargets()
            const result = await followSessionLink(local?.missing ?? refs, targets, window.api.restoreClosedHere)
            const unclear = local && describeSessionLinkProblems({ ...local, missing: [] })
            const notice = [unclear, result.notice].filter(Boolean).join(' · ') || null
            if (request === latestLink.current) setPendingLink({ ids: result.ids, notice, choice, activity, request })
        } catch {
            if (request === latestLink.current) setSessionNotice('Could not check the session list. Try again.')
        }
    }

    const handleSessionLink = (uri: string) => {
        const refs = parseSessionLink(uri)
        if (refs) void openLinkedSessions(refs)
    }

    // Map › Around <session> › List: where the Related dialog was. Brings the tab to the front, or opens it.
    const openMapAround = (sessionId: string): void => {
        setMapScope({ around: sessionId, view: 'list' })
        pluginTabs.open(MAP_TAB_ID, 'Map')
    }
    // ⌘⇧L and the header's Related button: Map › Around the session on screen (the focused split pane, else the
    // active tab); pressed again while that is in front, back to the session tab — where closing the Related dialog
    // used to leave you.
    const mapAroundInFront = (sessionId: string | null): boolean =>
        Boolean(sessionId) && pluginTabs.activeId === MAP_TAB_ID && mapScope.around === sessionId
    const inboxOpening = useInboxOpening(workspaces)
    const inboxInFront = pluginTabs.activeId === INBOX_TAB_ID
    const toggleInbox = (): void => inboxInFront ? pluginTabs.hide() : pluginTabs.open(INBOX_TAB_ID, 'Inbox')
    const toggleChecklists = (): void => (pluginTabs.activeId === CHECKLISTS_TAB_ID ? pluginTabs.hide() : pluginTabs.open(CHECKLISTS_TAB_ID, 'Checklists'))
    const toggleMapAround = (): void => {
        const targetId = viewedSessionId
        if (mapAroundInFront(targetId)) pluginTabs.hide()
        else if (targetId) openMapAround(targetId)
    }
    // View ▾ › Map → starts on every session
    useEffect(() => onAppPageTabRequest((id) => {
        if (id === MAP_TAB_ID) setMapScope((scope) => ({ ...scope, around: null }))
    }), [])
    // ⌥ Click on the Map: beside what is on screen, as many as split view holds
    const showBeside = (sessionId: string): void => {
        const onScreen = splitLayout ? sessionPaneIds(splitLayout.sessionIds) : viewedSessionId ? [viewedSessionId] : []
        showSessions([...onScreen.filter((id) => id !== sessionId), sessionId].slice(-MAX_LINKED_SESSIONS))
        pluginTabs.hide()
    }

    useEffect(() => {
        if (!sessionNotice || sessionNotice === LOOKING_FOR_SESSION) return
        const timer = setTimeout(() => setSessionNotice(null), SESSION_NOTICE_MS)
        return () => clearTimeout(timer)
    }, [sessionNotice])

    const activeLiveSession = activeSession
        ? workspaces.find(w => w.id === activeWorkspace?.id)?.sessions.find(s => s.id === activeSession.id)
        : undefined
    const activeAiTitle = activeLiveSession && aiControlTitle(activeLiveSession)

    // One history for the window: in split view it follows the active pane, whose header shows ‹ › when wide.
    const sessionHistory = useSessionHistory(
        pluginTabs.activeId ? undefined : viewedSessionId ?? undefined,
        id => workspaces.some(w => w.sessions?.some(s => s.id === id))
    )
    const activeParents = useMemo(
        () => (activeSession ? parentSessionsOf(sessionRelations, activeSession.id, workspaces) : []),
        [sessionRelations, activeSession, workspaces]
    )

    // Select a session main asked to show (for an AI, or for the person), once it exists in state. Deferred
    // through state because the 'opened' event and the select must not race.
    useEffect(() => {
        if (!pendingFocus) return
        for (const workspace of workspaces) {
            const session = workspace.sessions.find(s => s.id === pendingFocus.sessionId)
            if (session) {
                setPendingFocus(null)
                if (pendingFocus.byPerson) {
                    handleSelect(workspace, session)
                    focusSessionInput(session.id)
                    return
                }
                if (!onScreenSessionKey.split(',').includes(session.id)) apiShowing.current = session.id
                apiSentPageBack.current = Boolean(pluginTabs.activeId)
                showSession(workspace, session)
                return
            }
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pendingFocus, workspaces])

    // Handle session status change from Claude Code hooks
    const handleSessionStatusChange = (sessionId: string, status: SessionStatus, isClaudeCode: boolean) => {
        // Detect Claude Code exit: isClaudeCode was true, now false → clear CLI session info
        const wasClaudeCode = prevClaudeCodeRef.current.get(sessionId) ?? false
        if (wasClaudeCode && !isClaudeCode) {
            // Find workspace for this session and clear CLI info
            for (const ws of workspaces) {
                const session = ws.sessions.find(s => s.id === sessionId)
                if (session?.cliSessionId) {
                    window.api.clearSessionCliInfo(ws.id, sessionId)
                    setWorkspaces(prev => prev.map(w => {
                        if (w.id !== ws.id) return w
                        return {
                            ...w,
                            sessions: w.sessions.map(s => {
                                if (s.id !== sessionId) return s
                                const { cliSessionId: _, cliToolName: __, ...rest } = s
                                return rest as typeof s
                            })
                        }
                    }))
                    break
                }
            }
        }
        prevClaudeCodeRef.current.set(sessionId, isClaudeCode)

        // Route the screen heuristic through the main process rather than
        // applying it directly. AgentStatusResolver decides whether it wins: if
        // an official hook has reported on this terminal recently the guess is
        // discarded, and the authoritative value arrives on 'agent-status-update'
        // instead. Sessions without hooks are unaffected and still land here.
        window.api.reportObservedStatus(sessionId, status, 'heuristic')

        setSessionStatuses(prev => {
            const next = new Map(prev)
            const current = next.get(sessionId)
            // A hook-sourced status already on screen must not be clobbered by
            // the heuristic before the resolver's verdict comes back.
            if (current?.source === 'hook') {
                next.set(sessionId, { ...current, isClaudeCode })
                return next
            }
            next.set(sessionId, { status, isClaudeCode, source: 'heuristic' })
            return next
        })
    }

    // ============================================
    // Split Terminal View Handlers
    // ============================================

    const dropBeside = (dropped: SessionDrag, at?: number): void => {
        if (!sessionOwnerById.has(dropped.id)) return
        const result = splitWith(dropped.id, at)
        if (result.kind === 'ignore' || (result.kind === 'focus' && dropped.kind === 'tab')) return
        // a preview tab leaves the row when its session leaves the screen: dropped, it is back as one kept
        if (dropped.kind === 'tab') sessionTabs.restoreTab(dropped.id, viewedPaneId ? [viewedPaneId] : [], false)
        openBeside(dropped.id, at)
        // a tab's pane is the active one from the drop on, so that ⌘W is not for another one; a row leaves that to the pane in use until the new one takes the keyboard
        const activeId = dropped.kind === 'row' && viewedPaneId ? viewedPaneId : dropped.id
        setActiveSplitIndex(result.kind === 'focus' ? result.index : result.sessionIds.indexOf(activeId))
        if (result.kind === 'layout') pluginTabs.hide()
    }
    const splitDrop = useSplitDrop({
        paneCount: (splitLayout ? splitLayout.sessionIds.length : activeSession ? 1 : 0) + 1,
        onDrop: dropBeside
    })
    const splitDropMark = (drag: SessionDrag, at: number) => {
        const result = splitWith(drag.id, at)
        const label = splitBlockedReason(result, splitLayout !== null)
            ?? (splitLayout ? `Add to split view (${splitLayout.sessionIds.length}/${MAX_LINKED_SESSIONS})` : 'Create split view')
        // a row dropped here brings its pane forward; a tab is clicked for that
        if (result.kind === 'focus') return { cell: drag.kind === 'row' ? splitCells(splitLayout?.sessionIds.length ?? 1)[result.index] : null, label }
        return { cell: result.kind === 'layout' ? splitCells(result.sessionIds.length)[at] : null, label }
    }

    // Handle removing a session (or a document pane) from split view
    pluginFrameCloseRef.current = (): void => {
        if (pluginTabs.activeId) {
            pluginTabs.close(pluginTabs.activeId)
            return
        }
        const paneId = splitLayout?.sessionIds[activeSplitIndex]
        if (paneId && isDocPaneId(paneId) && docPanes.panes.get(paneId)?.plugin) handleRemoveFromSplit(paneId)
    }

    // A session in a split pane closed elsewhere — the Control API's close (a lead or a phone ending it): its pane goes
    // as the sidebar's Delete takes it out, and the last one leaves split view (58428d34 · found-defects 10-03). One
    // pass over what is gone, after the list changed: two closes in one tick are not judged from a stale layout.
    const liveSessionIds = useMemo(() => new Set(workspaces.flatMap(w => (w.sessions ?? []).map(s => s.id))), [workspaces])
    const liveSessionIdsBefore = useRef<ReadonlySet<string>>(liveSessionIds)
    useEffect(() => {
        const before = liveSessionIdsBefore.current
        liveSessionIdsBefore.current = liveSessionIds
        if (!splitLayout) return
        const gone = splitPanesGone(splitLayout.sessionIds, before, liveSessionIds)
        if (gone.length === 0) return
        // the person is on a page (Board, Map, Loop, Plugins) and did not close it: the page stays in front, the
        // keyboard where it is (review #303 — as the plugin panes closing below)
        if (pluginTabs.activeId) keepPageForPluginPanes.current = true
        removeFromSplit(gone)
    }, [liveSessionIds])

    const handleRemoveFromSplit = (sessionId: string) => removeFromSplit([sessionId])
    const removeFromSplit = (ids: readonly string[]): void => {
        if (!splitLayout) return
        const result = splitAfterRemoveAll(splitLayout.sessionIds, activeSplitIndex, ids, docPanes.returnTo())
        if (result.kind === 'layout') {
            setSplitLayout({ ...splitLayout, sessionIds: result.sessionIds, sizes: undefined })
            setActiveSplitIndex(result.activeIndex)
            return
        }
        // Return to single view mode, on the one session left (or the one a document was put beside)
        if (result.kind === 'single') {
            for (const workspace of workspaces) {
                const session = workspace.sessions?.find(s => s.id === result.sessionId)
                if (session) {
                    setActiveWorkspace(workspace)
                    setActiveSession(session)
                    break
                }
            }
        }
        setSplitLayout(null)
        setActiveSplitIndex(0)
    }

    // A plugin turned off, removed, crashed or the global switch off: its split panes close, as its tab does
    // (usePluginTabs). Left open, the pane kept a page that could no longer load and opening it again made a second.
    // A pane whose own Restart failed (the plugin now broken or incompatible) stays, to show «Restart failed: …».
    const [restartHeldPlugins, setRestartHeldPlugins] = useState<ReadonlySet<string>>(new Set())
    const holdForRestart = useCallback((pluginId: string, phase: 'start' | 'ok' | 'failed' | 'closed') => {
        setRestartHeldPlugins((current) => {
            const hold = phase === 'start' || phase === 'failed'
            if (current.has(pluginId) === hold) return current
            const next = new Set(current)
            if (hold) next.add(pluginId)
            else next.delete(pluginId)
            return next
        })
    }, [])
    const panesCanShow = new Set([...pluginsWithPanel(pluginsOverview), ...pluginsKeptAfterFailedRestart(pluginsOverview, restartHeldPlugins)])
    const pluginPanesGone = splitLayout ? pluginPanesToClose(splitLayout.sessionIds, docPanes.panes, panesCanShow).join(',') : ''
    useEffect(() => {
        if (!pluginPanesGone) return
        keepPageForPluginPanes.current = true
        const ids = pluginPanesGone.split(',')
        for (const id of ids) {
            const pluginId = docPanes.panes.get(id)?.plugin?.id
            if (pluginId) holdForRestart(pluginId, 'closed')
        }
        removeFromSplit(ids)
        // removeFromSplit reads this render's split; the key alone says when there is something to close
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pluginPanesGone])

    // Handle layout change (resize)
    const handleSplitLayoutChange = (layout: SplitTerminalLayout) => {
        setSplitLayout(layout)
    }

    // Handle reorder within split view
    const handleSplitReorder = (fromSessionId: string, toSessionId: string) => {
        if (!splitLayout) return

        const swapped = splitAfterSwap(splitLayout.sessionIds, activeSplitIndex, fromSessionId, toSessionId)
        if (!swapped) return

        setSplitLayout({ ...splitLayout, sessionIds: swapped.sessionIds })
        setActiveSplitIndex(swapped.activeIndex)
    }

    // Sync split layout to Grid Window (one-way: main → grid)
    useEffect(() => {
        const sessionIds = sessionPaneIds(splitLayout?.sessionIds ?? [])
        if (sessionIds.length > 0) {
            window.api.syncGridSessions(sessionIds)
        }
    }, [splitLayout?.sessionIds.join(',')])

    // Handle opening search for a specific workspace (from split pane)
    const handleOpenSearchForWorkspace = (workspacePath: string) => {
        // Find workspace by path
        const workspace = workspaces.find(w => w.path === workspacePath)
        if (workspace) {
            setActiveWorkspace(workspace)
            setFileSearchOpen(true)
        }
    }

    // Handle opening git panel for a specific workspace (from split pane)
    const handleOpenGitForWorkspace = (workspacePath: string) => {
        // Find workspace by path and set as active
        const workspace = workspaces.find(w => w.path === workspacePath)
        if (workspace) {
            setActiveWorkspace(workspace)
            setGitPanelOpen(true)
        }
    }

    const refreshWorkspacesFromStore = async () => {
        const updatedWorkspaces = await window.api.getWorkspaces()
        const loadedFolders = await window.api.getFolders()
        setFolders(loadedFolders)
        const existingWorkspaceIds = new Set(updatedWorkspaces.map(w => w.id))

        // Never clear sessions on manual/interactive reload paths.
        setWorkspaces(updatedWorkspaces)

        setWorkspaceOrder(prev => prev.filter(id => existingWorkspaceIds.has(id)))
        setSessionOrders(prev => {
            const next = new Map<string, string[]>()
            for (const [workspaceId, sessionOrder] of prev.entries()) {
                const workspace = updatedWorkspaces.find(w => w.id === workspaceId)
                if (!workspace) continue

                const existingSessionIds = new Set(workspace.sessions.map(s => s.id))
                next.set(workspaceId, sessionOrder.filter(id => existingSessionIds.has(id)))
            }
            return next
        })

        setActiveWorkspace(prev => {
            if (!prev) return null
            return updatedWorkspaces.find(w => w.id === prev.id) || null
        })
        setActiveSession(prev => {
            if (!prev) return null
            for (const workspace of updatedWorkspaces) {
                const matched = workspace.sessions.find(s => s.id === prev.id)
                if (matched) return matched
            }
            return null
        })
    }

    const handleReloadWorktrees = async (folder: string) => {
        const syncResult = await window.api.syncWorktreeWorkspaces(folder, 'reload')
        if (!syncResult.success) {
            throw new Error(syncResult.error || 'Failed to sync worktrees')
        }
        await refreshWorkspacesFromStore()
    }

    // The setup wizard's AI step. Turning the API on goes through the same IPC and the same
    // saved key as Settings › Agents; the App's own copy of the settings is updated too, because
    // this window saves it back whole and would otherwise switch the API off again on its next save.
    const [controlApiError, setControlApiError] = useState<string | null>(null)
    const clearControlApiError = useCallback(() => setControlApiError(null), [])
    useEffect(() => {
        if (gettingStarted.state?.ai?.apiOn) setControlApiError(null)
    }, [gettingStarted.state?.ai?.apiOn])
    const controlApiStarting = useRef(false) // a ref: two clicks in one frame both see the same state value
    const handleTurnOnControlApi = async () => {
        // one start at a time: a second click while the first is binding the port would hit EADDRINUSE and stop the server the first one started
        if (controlApiStarting.current) return
        controlApiStarting.current = true
        try {
            // Settings › Agents applies a change to main at once but this window's copy only changes on Save,
            // so build the value from what is saved — a port or folder name set there must survive this click
            const saved = (await window.api.getSettings()) as UserSettings | undefined
            const next = { ...DEFAULT_CONTROL_API, ...(saved?.controlApi ?? settings.controlApi ?? {}), enabled: true }
            const state = await window.api.setControlApi(next)
            setControlApiError(state.running ? null : state.error ?? 'The API did not start.')
            // main saved the switch even when the server could not start (same as Settings), so the copy follows
            setSettings(prev => ({ ...prev, controlApi: next }))
        } catch (error) {
            setControlApiError(error instanceof Error ? error.message : 'The API did not start.')
        } finally {
            controlApiStarting.current = false
        }
        void gettingStarted.refresh()
    }
    // Settings › Agents and › Phone apply their switches at once, also when the dialog is then cancelled;
    // this window saves its settings back whole, so its copy follows main's or a later save switches them off
    const syncLiveSettingsFromMain = async () => {
        const [saved, apiState] = await Promise.all([
            window.api.getSettings().catch(() => undefined) as Promise<UserSettings | undefined>,
            window.api.getControlApiState().catch(() => undefined)
        ])
        if (apiState?.running) setControlApiError(null)
        if (!saved) return
        setSettings(prev => withChangedSettings(prev, saved, LIVE_SETTINGS))
    }

    const handleAddWorkspace = async () => {
        const result = await window.api.addWorkspace()
        if (!result) return // User cancelled dialog

        if (result.success && result.data) {
            setWorkspaces(prev => [...prev, result.data!])
            // Add to workspace order if it's a regular workspace
            const newWorkspace = result.data
            if (!newWorkspace.isPlayground && !newWorkspace.parentWorkspaceId && !newWorkspace.isHome) {
                setWorkspaceOrder(prev => [...prev, newWorkspace.id])
            }
        }
    }

    const handleRemoveWorkspace = async (id: string) => {
        setConfirmationModal({
            isOpen: true,
            title: 'Delete Workspace',
            message: 'Are you sure you want to delete this workspace? This action cannot be undone.',
            onConfirm: async () => {
                const removed = await window.api.removeWorkspace(id)
                if (!removed) return
                if (typeof removed === 'object') {
                    if ('error' in removed) {
                        setSessionNotice(removed.error)
                        return
                    }
                    setSessionNotice(removed.notice)
                }
                setWorkspaces(prev => withoutWorkspace(prev, id))
                // Remove from workspace order as well
                setWorkspaceOrder(prev => prev.filter(wid => wid !== id))
                // Remove from session orders as well
                setSessionOrders(prev => {
                    const next = new Map(prev)
                    next.delete(id)
                    return next
                })
                if (activeWorkspace?.id === id) {
                    setActiveWorkspace(null)
                    setActiveSession(null)
                }
            }
        })
    }

    const handleRenameSession = useCallback(async (workspaceId: string, sessionId: string, newName: string): Promise<boolean> => {
        const result = await window.api.renameSession(workspaceId, sessionId, newName)
        if (result === true) return true
        setSessionNotice(result.error)
        return false
    }, [])

    // A session renamed from outside the sidebar (the thread panel's name, b808043e): found by id.
    const workspacesForRename = useRef(workspaces)
    workspacesForRename.current = workspaces
    const renameSessionById = useCallback(async (sessionId: string, newName: string): Promise<boolean> => {
        const owner = workspacesForRename.current.find(w => w.sessions.some(s => s.id === sessionId))
        if (!owner) return false
        return handleRenameSession(owner.id, sessionId, newName)
    }, [handleRenameSession])

    // Debounce timers for reorder IPC saves
    // Prevents rapid electron-store writes during drag (onReorder fires every pointer move)
    const sessionReorderTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const workspaceReorderTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const folderReorderTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    // 세션 순서 변경 핸들러
    // Note: workspaces 상태를 변경하지 않고 sessionOrders만 변경하여 터미널 재렌더링 방지
    const handleReorderSessions = (workspaceId: string, sessions: TerminalSession[]) => {
        const sessionIds = sessions.map(s => s.id)

        // 1. sessionOrders만 업데이트 (workspaces는 건드리지 않음 → 터미널 영향 없음)
        setSessionOrders(prev => {
            const next = new Map(prev)
            next.set(workspaceId, sessionIds)
            return next
        })

        // 2. Debounced save - only persist after drag settles (300ms after last reorder event)
        if (sessionReorderTimerRef.current) clearTimeout(sessionReorderTimerRef.current)
        sessionReorderTimerRef.current = setTimeout(() => {
            window.api.reorderSessions(workspaceId, sessionIds)
        }, 300)
    }

    // Sorted workspaces for Sidebar display (does NOT affect terminal rendering)
    // This keeps workspace array stable while only changing display order
    // Also sorts sessions within each workspace according to sessionOrders
    const sortedWorkspaces = useMemo(() => {
        // Helper function to sort sessions within a workspace
        const sortSessions = (workspace: Workspace): Workspace => {
            const order = sessionOrders.get(workspace.id)
            if (!order || !workspace.sessions) return workspace

            const sortedSessions = order
                .map(id => workspace.sessions.find(s => s.id === id))
                .filter((s): s is TerminalSession => s !== undefined)

            // Add any new sessions not in order yet
            const newSessions = workspace.sessions.filter(s => !order.includes(s.id))

            return { ...workspace, sessions: [...sortedSessions, ...newSessions] }
        }

        const homeWorkspace = workspaces.find(w => w.isHome && homeWorkspaceShown(settings, w))
        const playgroundWorkspaces = workspaces.filter(w => w.isPlayground)
        const worktreeWorkspaces = workspaces.filter(w => w.parentWorkspaceId)

        // Sort regular workspaces by workspaceOrder
        const regularWorkspaces = workspaceOrder
            .map(id => workspaces.find(w => w.id === id))
            .filter((w): w is Workspace => w !== undefined)

        // Add any new regular workspaces not in order yet
        const regularInWorkspaces = workspaces.filter(w => !w.isPlayground && !w.parentWorkspaceId && !w.isHome)
        const newRegular = regularInWorkspaces.filter(w => !workspaceOrder.includes(w.id))

        // Apply session sorting to all workspaces
        return [
            ...(homeWorkspace ? [sortSessions(homeWorkspace)] : []),
            ...regularWorkspaces.map(sortSessions),
            ...newRegular.map(sortSessions),
            ...worktreeWorkspaces.map(sortSessions),
            ...playgroundWorkspaces.map(sortSessions)
        ]
    }, [workspaces, workspaceOrder, sessionOrders, settings.showHomeWorkspace])

    // a pick from the Browser goes to an agent session's Chat input box (decision 0026)
    const browserSessions = useMemo<BrowserSessionChoice[]>(
        () => sortedWorkspaces.flatMap((workspace) => (workspace.sessions ?? [])
            .filter((session) => !session.hidden && !session.hostHidden)
            .map((session) => ({ id: session.id, name: session.name, chat: chatAgentOf(session.cliToolName) !== null }))),
        [sortedWorkspaces]
    )
    const insertBrowserPick = (sessionId: string, text: string): void => {
        addToDraft(sessionId, text)
        switchSessionView(sessionId, 'chat')
        showSessions([sessionId])
        pluginTabs.hide()
    }

    // Toggle pin state for a workspace
    const handleTogglePin = async (workspaceId: string) => {
        const newPinned = await window.api.togglePinWorkspace(workspaceId)
        setWorkspaces(prev => prev.map(w =>
            w.id === workspaceId ? { ...w, isPinned: newPinned } : w
        ))
    }

    const handleToggleSessionPin = async (workspaceId: string, sessionId: string) => {
        const pinned = await window.api.togglePinSession(workspaceId, sessionId)
        setWorkspaces(prev => prev.map(w => w.id !== workspaceId ? w : {
            ...w,
            sessions: w.sessions.map(s => s.id === sessionId ? { ...s, isPinned: pinned || undefined } : s)
        }))
    }

    const setSessionsPutAway = async (sessionIds: string[], group: string | null): Promise<void> => {
        const changed = new Set(await window.api.setSessionsPutAway(sessionIds, group))
        if (changed.size === 0) return
        setWorkspaces(prev => prev.map(w => (w.sessions.some(s => changed.has(s.id))
            ? { ...w, sessions: w.sessions.map(s => (changed.has(s.id) ? { ...s, putAway: group ?? undefined } : s)) }
            : w)))
    }

    const labelSessions = useMemo(() => workspaces.flatMap(w => w.sessions), [workspaces])
    // Role and tags beside the name (decision 0015). The store answers with what it kept (normalized).
    const saveSessionLabels = async (sessionId: string, change: { role?: SessionWorkRole | null; tags?: string[] }): Promise<string | null> => {
        const result = await window.api.setSessionLabels(sessionId, change)
        return 'error' in result ? result.error : null
    }
    const handleSetSessionLabels = async (...args: Parameters<typeof saveSessionLabels>): Promise<boolean> => {
        const error = await saveSessionLabels(...args)
        if (error) setSessionNotice(error)
        return !error
    }

    // Folder handlers
    const handleCreateFolder = async (name: string) => {
        const newFolder = await window.api.createFolder(name)
        setFolders(prev => [...prev, newFolder])
    }

    const handleRenameFolder = async (folderId: string, newName: string) => {
        await window.api.renameFolder(folderId, newName)
        setFolders(prev => prev.map(f =>
            f.id === folderId ? { ...f, name: newName } : f
        ))
    }

    const handleRemoveFolder = async (folderId: string) => {
        await window.api.removeFolder(folderId)
        setFolders(prev => prev.filter(f => f.id !== folderId))
        // Workspaces in this folder become unfoldered
        setWorkspaces(prev => prev.map(w =>
            w.folderId === folderId ? { ...w, folderId: undefined } : w
        ))
    }

    const handleToggleFolderExpanded = async (folderId: string) => {
        const newExpanded = await window.api.toggleFolderExpanded(folderId)
        setFolders(prev => prev.map(f =>
            f.id === folderId ? { ...f, isExpanded: newExpanded } : f
        ))
    }

    const handleSetFoldersExpanded = async (folderIds: string[], expanded: boolean) => {
        if (folderIds.length === 0) return
        const targets = new Set(folderIds)
        // Optimistic: the sidebar flips at once instead of waiting for the store write
        setFolders(prev => prev.map(f => targets.has(f.id) ? { ...f, isExpanded: expanded } : f))
        await window.api.setFoldersExpanded(folderIds, expanded)
    }

    const handleMoveWorkspaceToFolder = async (workspaceId: string, folderId: string | null) => {
        await window.api.moveWorkspaceToFolder(workspaceId, folderId)
        setWorkspaces(prev => prev.map(w =>
            w.id === workspaceId ? { ...w, folderId: folderId || undefined } : w
        ))
    }

    // Workspace order change handler - only changes display order, NOT workspaces array
    const handleReorderWorkspaces = (newWorkspaces: Workspace[]) => {
        const newOrder = newWorkspaces.map(w => w.id)

        // Only update display order, workspaces array stays unchanged
        setWorkspaceOrder(newOrder)

        // Debounced save - only persist after drag settles
        if (workspaceReorderTimerRef.current) clearTimeout(workspaceReorderTimerRef.current)
        workspaceReorderTimerRef.current = setTimeout(() => {
            window.api.reorderWorkspaces(newOrder)
        }, 300)
    }

    // Folder order change handler - folders hold no terminals, so the array itself can be reordered
    const handleReorderFolders = (newFolders: WorkspaceFolder[]) => {
        setFolders(newFolders)

        // Debounced save - onReorder fires on every pointer move during a drag
        if (folderReorderTimerRef.current) clearTimeout(folderReorderTimerRef.current)
        folderReorderTimerRef.current = setTimeout(() => {
            window.api.reorderFolders(newFolders.map(f => f.id))
        }, 300)
    }

    const handleAddSession = async (workspaceId: string, type: 'regular' | 'worktree' = 'regular', branchName?: string, initialCommand?: string, sessionName?: string, templateId?: string, remote?: NewRemoteSessionRequest): Promise<TerminalSession | undefined> => {
        noteScreenChoice()
        const result = await window.api.addSession(workspaceId, type, branchName, initialCommand, sessionName, templateId, remote)
        if (!result) return undefined
        if (remote?.sendCode && !result.success && result.error) throw new SendCodeError(result.error)

        if (result.success && result.data) {
            const newSession = result.data
            setWorkspaces(prev => {
                const updated = prev.map(w => {
                    if (w.id === workspaceId) {
                        return { ...w, sessions: [...w.sessions, newSession] }
                    }
                    return w
                })
                // Auto-select the new session
                const workspace = updated.find(w => w.id === workspaceId)
                if (workspace) {
                    setActiveWorkspace(workspace)
                    setActiveSession(newSession)
                }
                return updated
            })
            // Update sessionOrders to include new session
            setSessionOrders(prev => {
                const next = new Map(prev)
                const currentOrder = next.get(workspaceId) || []
                next.set(workspaceId, [...currentOrder, newSession.id])
                return next
            })
            return newSession
        }
        return undefined
    }

    // Handle clearing terminal buffer (Cmd+K)
    const handleClearSession = (sessionId: string) => {
        window.api.clearTerminal(sessionId)
    }

    // Handle closing session and navigating to previous (Cmd+W).
    // Same path as the sidebar's delete minus the confirmation, so both land on the same tab.
    const handleCloseSession = async (workspaceId: string, sessionId: string) => {
        await handleRemoveSession(workspaceId, sessionId, true, sessionTabsEnabled ? 'tab' : 'neighbor')
    }

    // The active workspace as it is now, with sessions in sidebar order. The
    // `activeWorkspace` state is a snapshot from the last selection: it misses
    // sessions added or deleted since, and keeps creation order after a drag.
    const currentActiveWorkspace = useMemo(
        () => (activeWorkspace ? sortedWorkspaces.find(w => w.id === activeWorkspace.id) ?? null : null),
        [activeWorkspace, sortedWorkspaces]
    )
    // Read the live workspace and session: `activeSession` is a selection-time
    // snapshot and keeps the old name after a rename.
    const activeBreadcrumb = useMemo(
        () => buildSessionBreadcrumb(
            currentActiveWorkspace?.sessions.find(s => s.id === activeSession?.id) ?? null,
            currentActiveWorkspace,
            sortedWorkspaces,
            folders,
            sessionFolders,
            botFaces.titleOf
        ),
        [currentActiveWorkspace, activeSession?.id, sortedWorkspaces, folders, sessionFolders, botFaces]
    )
    // ⌘[ ] walks the Folders view as drawn: the bot homes its Bots section draws come after the list (decision 0027)
    const knownBots = useKnownBots()
    const hiddenBotsKey = hiddenBotNames(settings).join('\n')
    const hiddenBots = useMemo(() => (hiddenBotsKey ? hiddenBotsKey.split('\n') : []), [hiddenBotsKey])
    const showBots = botsShown(settings)
    // A bot's home leaves the folders whether the section is on or not (like the Playground's); the Home workspace stays Home
    const shownBots = useMemo(() => (knownBots && showBots ? sidebarBots(knownBots, hiddenBots) : []), [knownBots, showBots, hiddenBots])
    const sidebarBotHomes = useMemo(
        () => knownBots
            ? { all: botHomePaths(knownBots, sortedWorkspaces), shown: shownBots.flatMap(botHomePlaces) }
            : undefined,
        [knownBots, sortedWorkspaces, shownBots]
    )
    const workspacesInSidebarOrder = useMemo(
        () => sidebarWorkspaceOrder(sortedWorkspaces, folders, settings.showWorktrees ?? true, playgroundShown(settings), sidebarBotHomes),
        [sortedWorkspaces, folders, settings.showWorktrees, settings.showPlayground, sidebarBotHomes]
    )
    // The phone's session list is the sidebar's All sessions: main takes the order the sidebar draws
    // sessions in from here (a workspace drag lives only in this renderer) and applies the same
    // All sessions steps to it. Sent only when the order itself changes.
    const sidebarSessionIdsKey = useMemo(
        () => sessionsInSidebarOrder(sortedWorkspaces, folders, settings.showWorktrees ?? true, playgroundShown(settings))
            .map(entry => entry.session.id).join('\n'),
        [sortedWorkspaces, folders, settings.showWorktrees, settings.showPlayground]
    )
    useEffect(() => {
        // grid/fullscreen windows render this App too, but only the main window has the sidebar
        if (!sessionsRestored || new URLSearchParams(window.location.search).get('mode') === 'fullscreen') return
        window.api.reportSidebarSessionOrder(sidebarSessionIdsKey ? sidebarSessionIdsKey.split('\n') : [])
    }, [sidebarSessionIdsKey, sessionsRestored])

    // ⌘[ ] and ⌘⇧[ ] walk the sessions the sidebar lists: reply threads (1b965ad1) and Autocron's background
    // sessions are not among them, except one on screen (the active session or a split pane), which keeps its place.
    const sidebarThreadIds = useMemo(() => unlistedSessionIds(sessionRelations, workspaces), [sessionRelations, workspaces])
    // reply threads only (not Autocron's hidden sessions): their chat starts no threads of its own (12bf830d)
    const replyThreadIds = useMemo(() => threadSessionIds(sessionRelations), [sessionRelations])
    /** For the closed sidebar's rail count: the sessions the sidebar would list, and those it leaves out only because a person hid them. */
    const railSessionIds = useMemo(
        () => showRail
            ? [
                ...sessionsInSidebarOrder(withoutThreadSessions(sortedWorkspaces, sidebarThreadIds), folders, settings.showWorktrees ?? true, playgroundShown(settings)),
                ...sessionsInSidebarOrder(sortedWorkspaces, folders, true, true)
                    .filter(({ session }) => session.putAway && !session.hidden && !session.hostHidden && !replyThreadIds.has(session.id))
            ].map(({ session }) => session.id)
            : [],
        [showRail, sortedWorkspaces, sidebarThreadIds, replyThreadIds, folders, settings.showWorktrees, settings.showPlayground]
    )
    const threadOrigins = useMemo(() => threadOriginsOf(sessionRelations, workspaces), [sessionRelations, workspaces])
    useEffect(() => {
        if (!isMainAppWindow) return
        const visible = new Set(onScreenKey.split('\n'))
        if (lostComposer.current && !visible.has(lostComposer.current)) lostComposer.current = null
        syncVisibleRemoteViews(visible)
    }, [isMainAppWindow, onScreenKey])
    const navigationWorkspaces = useMemo(
        () => withBotHomesAsRows(withoutThreadSessions(workspacesInSidebarOrder, sidebarThreadIds, onScreenKey.split('\n')), shownBots, sortedWorkspaces),
        [workspacesInSidebarOrder, sidebarThreadIds, onScreenKey, shownBots, sortedWorkspaces]
    )
    // ⌘[ ] from a bot's session walks the Bots section as drawn: a row a step, asleep bots skipped (utils/bots botRowOfSession)
    const sessionRowOf = useCallback(
        (sessionId: string) => (shownBots.length > 0 ? botRowOfSession(sessionId, shownBots, sortedWorkspaces) : null),
        [shownBots, sortedWorkspaces]
    )
    const ownerOfSession = useCallback((sessionId: string) => sessionOwnerById.get(sessionId)?.workspace, [sessionOwnerById])
    const navigationActiveWorkspace = useMemo(
        () => (currentActiveWorkspace ? navigationWorkspaces.find(w => w.id === currentActiveWorkspace.id) ?? currentActiveWorkspace : null),
        [currentActiveWorkspace, navigationWorkspaces]
    )

    const memoForShortcut = (peekId?: string): SessionMemoHandle | undefined => {
        const focused = focusedThreadMemoSessionId()
        if (pluginTabs.activeId && (!peekId || focused !== peekId)) return
        const target = focused ?? activeSession?.id
        return target ? memoRefsMap.current.get(target) : undefined
    }

    // Centralized keyboard shortcuts (session/workspace navigation, search, sidebar, settings, etc.)
    useKeyboardShortcuts({
        settings,
        activeWorkspace: navigationActiveWorkspace,
        activeSession,
        workspacesInSidebarOrder: navigationWorkspaces,
        ownerOf: ownerOfSession,
        sessionRowOf,
        splitLayout,
        activeSplitIndex,
        settingsOpen,
        fileSearchOpen,
        pageTabInFront: Boolean(pluginTabs.activeId),
        onHidePageTab: pluginTabs.hide,
        templates: customTemplates,
        onSelectSession: handleSelect,
        onStepTab: handleStepTab,
        onTabAction: handleTabShortcut,
        onSetActiveSplitIndex: chooseSplitPane,
        onSetFileSearchOpen: setFileSearchOpen,
        onSetFileSearchMode: setFileSearchMode,
        onToggleSidebar: () => setIsSidebarOpen(prev => !prev),
        // the request waits for the sidebar to mount when it was closed (utils/sidebarSearchRequest)
        onSearchSessions: () => {
            setIsSidebarOpen(true)
            requestSidebarSearch()
        },
        onToggleSettings: () => setSettingsOpen(prev => !prev || settingsStaysOpen.current),
        onToggleRelated: toggleMapAround,
        onToggleChecklists: toggleChecklists,
        onAddSession: (workspaceId, template) => {
            handleAddSession(workspaceId, 'regular', undefined, template?.command, template?.name, template?.id)
        },
        // ⌘W on a plugin page closes its tab — never the session hidden underneath. With a session panel open beside
        // the Board or the Map, ⌘W ends that session instead (fb-1204b 63e93f3f): the panel closes with it and the page
        // stays in front. Wherever the focus is on the page — the map, the panel. It asks as the sidebar's Delete does
        // when something is running (lead's call): on a page, ⌘W used to only close the tab, so a working agent would
        // be ended by a key the person thinks harmless.
        onCloseSession: (workspaceId, sessionId) => {
            if (pluginTabs.activeId) {
                const peekId = inboxInFront
                    ? document.activeElement?.closest<HTMLElement>('[data-inbox-page] [data-session-peek]')?.dataset.sessionPeek
                    : pagePeeks.current.get(pluginTabs.activeId)
                const peekOwner = peekId ? sessionOwnerById.get(peekId) : undefined
                if (peekId && peekOwner) void handleRemoveSession(peekOwner.workspace.id, peekId, false, sessionTabsEnabled ? 'tab' : 'recent', true)
                else pluginTabs.close(pluginTabs.activeId)
            } else void handleCloseSession(workspaceId, sessionId)
        },
        // ⌘K on a plugin page would clear the hidden session's scrollback — it does nothing there
        onClearSession: (sessionId: string) => {
            if (!pluginTabs.activeId) handleClearSession(sessionId)
        },
        onRenameSession: (sessionId, fromSidebarRow) => {
            if (!sessionOwnerById.has(sessionId)) return
            if (!fromSidebarRow && sessionTabBarRef.current?.startRename(sessionId)) return
            setIsSidebarOpen(true)
            setSidebarRenameRequest({ sessionId, reveal: !fromSidebarRow })
        },
        onToggleMemo: (peekId) => memoForShortcut(peekId)?.toggle(),
        onMemoAction: (action, peekId) => memoForShortcut(peekId)?.run(action),
        onOpenSessionPath: requestOpenTerminalPath,
        // Chat view (Settings › Keyboard › Chat View). The session in view; only agent sessions have a chat.
        onToggleChatView: (sessionId) => {
            const session = workspaces.flatMap(w => w.sessions ?? []).find(s => s.id === sessionId)
            if (!isAgentSession(session)) return
            const next = getSessionViewMode(sessionId) === 'chat' ? 'terminal' : 'chat'
            switchSessionView(sessionId, next)
            // the keys follow the eyes: the chat's box, or the terminal
            window.setTimeout(() => {
                if (next === 'chat') sendChatCommand(sessionId, 'focus')
                else document.querySelector<HTMLTextAreaElement>(`[data-session-id="${CSS.escape(sessionId)}"] .xterm-helper-textarea`)?.focus()
            }, 60)
        },
        onFocusChatInput: (sessionId) => {
            if (getSessionViewMode(sessionId) === 'chat' && sendChatCommand(sessionId, 'focus')) return
            document.querySelector<HTMLTextAreaElement>(`[data-session-id="${CSS.escape(sessionId)}"] .xterm-helper-textarea`)?.focus()
        },
        onScrollPane: (sessionId, direction) => {
            if (getSessionViewMode(sessionId) === 'chat' && sendChatCommand(sessionId, direction < 0 ? 'pageUp' : 'pageDown')) return
            requestTerminalPage(sessionId, direction)
        },
        // the mic lives in the Chat view's box: in Terminal view the key does nothing
        onToggleDictation: (sessionId) => {
            if (getSessionViewMode(sessionId) === 'chat') sendChatCommand(sessionId, 'dictation')
        },
        // the find bar lives over the Chat view: in Terminal view the key does nothing
        onFindInChat: (sessionId) => {
            // a plugin page in front covers the Chat: the key is not for the session hidden under it (fb-1201 r3)
            if (pluginTabs.activeId) return
            if (getSessionViewMode(sessionId) === 'chat') sendChatCommand(sessionId, 'find')
        },
        // Mine · Agents (653d44b2): the chip on the Chat on screen, as a click — nothing in Terminal view, where no chip is
        onChatChip: (sessionId, chip) => {
            if (pluginTabs.activeId) return
            if (getSessionViewMode(sessionId) === 'chat') sendChatCommand(sessionId, chip)
        },
        // the header's ‹ › (d91de9f3): the same steps, from wherever the keyboard is
        onSessionHistory: (direction) => {
            const target = direction < 0 ? sessionHistory.goBack() : sessionHistory.goForward()
            if (target) showSessions([target])
        },
        // ⌘1–⌘6 (fb-1205 f23569f9): what View ▾'s rows do. A sidebar view opens a closed sidebar (the request waits for
        // it to mount); Tree with Show Session Tree off is nothing at all. Board and Map open or come to the front, as
        // View ▾ › Board → / Map → (the Map on all sessions) — the same path, never a toggle.
        onViewShortcut: (action) => {
            const target = viewShortcutTarget(action, settings.showSessionTree ?? true)
            if (!target) return
            if (target.kind === 'page') {
                const { id, title } = VIEW_PAGES[target.page]
                requestAppPageTab(id, title)
                return
            }
            setIsSidebarOpen(true)
            requestSidebarView(target.view)
        },
    })

    const handleAddWorktreeWorkspace = async (parentWorkspaceId: string, branchName: string) => {
        const result: IPCResult<Workspace> = await window.api.addWorktreeWorkspace(parentWorkspaceId, branchName)

        if (result.success && result.data) {
            setWorkspaces(prev => prev.some(w => w.id === result.data!.id) ? prev : [...prev, result.data!])
        } else {
            await window.api.showMessageBox({
                type: 'error',
                title: 'Worktree Creation Failed',
                message: getErrorMessage(result.errorType, result.error),
                buttons: ['OK']
            })
        }
    }

    /**
     * `landing` says where the user goes when the closed session was on screen:
     * the tab above it in its workspace (sidebar tree, Cmd+W), or the session
     * looked at most recently before it (the sidebar's "All sessions" list,
     * which is ordered that way).
     */
    /** `keepPage`: ended from a page tab's menu (Board · Map) — that page stays in front while the screen changes under it. */
    const handleRemoveSession = async (workspaceId: string, sessionId: string, skipConfirm?: boolean, landing: SessionLanding = 'neighbor', keepPage = false) => {
        // The dialog awaits: a second ⌘W or Delete on the same session meanwhile would ask again and end it twice.
        if (endingSessions.current.has(sessionId)) return
        endingSessions.current.add(sessionId)
        try {
            await endSessions(workspaceId, sessionId, skipConfirm, landing, keepPage)
        } finally {
            endingSessions.current.delete(sessionId)
        }
    }

    /** The sessions under it in the Tree as the sidebar lists them now — its folders, hidden worktrees and Playground, threads and hidden sessions out. */
    const listedBelow = (sessionId: string) => sessionsBelow(sessionRelations, sessionId, orderForAllSessions(
        sessionsInSidebarOrder(withoutThreadSessions(sortedWorkspaces, sidebarThreadIds), folders, settings.showWorktrees ?? true, playgroundShown(settings)),
        []
    ))
    const sessionHideItem = (session: TerminalSession): SessionHideItem => {
        if (session.putAway) {
            const group = session.putAway
            const ids = workspaces.flatMap(w => w.sessions).filter(s => s.putAway === group).map(s => s.id)
            return { hidden: true, others: ids.length - 1, run: () => { void setSessionsPutAway(ids, null) } }
        }
        const below = listedBelow(session.id).map(entry => entry.session.id)
        return { hidden: false, others: below.length, run: () => { void setSessionsPutAway([session.id, ...below], session.id) } }
    }

    const endSessions = async (workspaceId: string, sessionId: string, skipConfirm: boolean | undefined, landing: SessionLanding, keepPage: boolean) => {
        // The sessions under it in the Tree, read before any dialog: ending a session drops its relations (fb-1204b e2cc5193).
        // The sidebar's own list and order (its folders, hidden worktrees and Playground, threads out): the dialog
        // counts what the Tree shows under it (PR #291 review 1).
        const below = listedBelow(sessionId)
        const hiddenBelow = countHiddenBelow(sessionRelations, sessionId, sortedWorkspaces, folders)
        // The running-process question is skipped when already confirmed (⌘W); the one about the sessions under it is not.
        const running = skipConfirm ? false : await window.api.hasRunningProcess(sessionId)
        const current = sessionOwnerById.get(sessionId)?.session
        const sessions = below.map(entry => entry.session)
        const prompt = endSessionPrompt(current?.name ?? 'this session', sessions.map(session => session.name), running, hiddenBelow, (current ? [current, ...sessions] : sessions).map(withHostAway))
        let ids = [sessionId]
        if (prompt) {
            const { response } = await window.api.showMessageBox(withClosedHereHint(prompt, current ? [current, ...sessions] : sessions))
            const choice = endChoice(prompt, response)
            if (choice === 'cancel') return
            if (choice === 'all') ids = [sessionId, ...below.map(entry => entry.session.id)]
        }
        const ending = new Set(ids)

        // Pick the landing tab before the session leaves the list. Sidebar order,
        // because that is where the user looks for "the one above".
        // Reply threads the sidebar hides are not "the one above" either (1b965ad1): landing on one
        // would pop a hidden row back into the list. The closing session itself stays so its place is known —
        // the others ending with it do not: landing on one would show a session that is about to go.
        const owner = withoutThreadSessions(sortedWorkspaces, sidebarThreadIds, [sessionId]).find(w => w.id === workspaceId)
        const ownerSessions = owner ? owner.sessions.filter(s => s.id === sessionId || !ending.has(s.id)) : []
        // ⌘W with the tab row on: the tab beside it (right, else left), as a browser does.
        const tabNeighborId = landing === 'tab' ? closeSessionTab(sessionTabs.ids.filter(id => id === sessionId || !ending.has(id)), sessionId).neighbor : null
        const tabTarget = tabNeighborId ? sessionOwnerById.get(tabNeighborId) ?? null : null
        const neighborInWorkspace = owner ? neighborSession(ownerSessions, sessionId) : null
        const recentTarget = landing === 'recent'
            ? mostRecentOtherSession(
                sortedWorkspaces.flatMap(workspace => workspace.sessions.filter(session => !ending.has(session.id) && !session.putAway).map(session => ({ workspace, session }))),
                await window.api.getRecentSessions().catch(() => [] as string[]),
                sessionId
            )
            : null
        // Nothing else was looked at yet: the tab above is still better than an empty screen.
        const neighbor = tabTarget?.session ?? recentTarget?.session ?? neighborInWorkspace
        const neighborWorkspace = tabTarget?.workspace ?? recentTarget?.workspace ?? owner

        // held until every session ending here is gone from the list, not just the first (fb-1204b)
        if (keepPage && pluginTabs.activeId) keepPageForEnded.current = ids

        // A split pane showing one of them would otherwise stay as an empty slot.
        if (splitLayout?.sessionIds.some(id => ending.has(id))) {
            removeFromSplit(ids)
        }

        const goneTabs = [...endedPlaces.current].flatMap(([id, ended]): Array<[string, PlaceInList]> => ended.tab ? [[id, ended.tab]] : [])
        const place: EndedPlace = {
            tab: sessionTabs.ids.includes(sessionId) ? { ...placeInList(sessionTabs.ids, sessionId, goneTabs), preview: sessionTabs.previewIds.includes(sessionId) } : null,
            split: splitLayout?.sessionIds.includes(sessionId) ? { layout: splitLayout, activeIndex: activeSplitIndex } : null,
            onScreen: activeSession?.id === sessionId
        }

        try {
            // several at once (End All) end now: only a single ending waits for Undo (decision 0036)
            const waits = ids.length === 1 && await window.api.endSessionWithUndo(workspaceId, sessionId)
            if (waits) {
                endedPlaces.current.set(sessionId, place)
            } else {
                // Kill the terminal process
                await window.api.killTerminal(sessionId)

                // Remove from store
                await window.api.removeSession(workspaceId, sessionId)
            }
        } catch (error) {
            // the session stays in the list, so nothing would ever let the page go back again (#260 review 2, N1)
            keepPageForEnded.current = null
            throw error
        }
        // The sessions under it, each from its own workspace (a child can live in another project). One that fails
        // stays listed; the others still end.
        const ended = [sessionId]
        for (const id of ids.slice(1)) {
            const childOwner = sessionOwnerById.get(id)
            if (!childOwner) continue
            try {
                await window.api.killTerminal(id)
                await window.api.removeSession(childOwner.workspace.id, id)
                ended.push(id)
            } catch (error) {
                console.error('[endSessions] could not end a session under it:', id, error)
            }
        }
        // a child that would not end stays in the list — say so rather than leave the count wrong in silence (review 4)
        const failed = ids.length - ended.length
        if (failed > 0) {
            void window.api.showMessageBox({
                type: 'warning',
                title: 'End Session',
                message: `Could not end ${failed === 1 ? '1 session' : `${failed} sessions`} under it.`,
                detail: 'They are still in the sidebar. Try ending them one at a time.',
                buttons: ['OK']
            })
        }
        const gone = new Set(ended)
        if (keepPageForEnded.current) keepPageForEnded.current = keepPageForEnded.current.filter(id => gone.has(id))

        // Update UI
        setWorkspaces(prev => prev.map(w => (
            w.sessions.some(s => gone.has(s.id)) ? { ...w, sessions: w.sessions.filter(s => !gone.has(s.id)) } : w
        )))

        // Update sessionOrders to remove deleted sessions
        setSessionOrders(prev => {
            const next = new Map(prev)
            for (const [orderWorkspaceId, order] of prev) {
                if (order.some(id => gone.has(id))) next.set(orderWorkspaceId, order.filter(id => !gone.has(id)))
            }
            return next
        })

        // Removing the visible tab shows its neighbour instead of an empty screen.
        // Functional update: the confirmation dialog awaits, and the user may have
        // switched tabs meanwhile — then the current selection stays.
        // Read after the awaits above: the user may have switched tabs while the dialog was up.
        const wasOnScreen = activeSessionIdRef.current !== null && gone.has(activeSessionIdRef.current)
        setActiveSession(prev => (prev && gone.has(prev.id) ? neighbor : prev))
        if (neighbor && wasOnScreen) {
            // The recent session can live in another workspace; the header and file search follow it.
            if (neighborWorkspace && neighborWorkspace.id !== workspaceId) setActiveWorkspace(neighborWorkspace)
            // Landing on a tab counts as seeing it, as selecting it does in handleSelect.
            setSessionStatuses(prev => {
                const current = prev.get(neighbor.id)
                if (!current) return prev
                const next = new Map(prev)
                next.set(neighbor.id, { ...current, status: 'idle' })
                return next
            })
        }
    }

    // Undo put a session back (decision 0036): its row is in the list by now; its tab, and the screen it was on, are this window's.
    useEffect(() => {
        if (!restoredSessionId) return
        const owner = sessionOwnerById.get(restoredSessionId)
        if (!owner) return
        setRestoredSessionId(null)
        const place = endedPlaces.current.get(restoredSessionId)
        endedPlaces.current.delete(restoredSessionId)
        if (!place) return
        // a page (Board, Map) in front stays in front
        const shows = !pluginTabs.activeId && (place.split !== null || place.onScreen)
        // a preview tab lives only while its session is on screen
        if (place.tab && (shows || !place.tab.preview)) sessionTabs.restoreTab(restoredSessionId, place.tab.before, place.tab.preview)
        if (!shows) return
        const panesNow = splitLayout ? splitLayout.sessionIds : activeSession ? [activeSession.id] : []
        const panesLeft = place.split?.layout.sessionIds.filter(id => id !== restoredSessionId)
        if (place.split && panesLeft?.join() === panesNow.join()) {
            noteScreenChoice()
            setSplitLayout(place.split.layout)
            setActiveSplitIndex(place.split.activeIndex)
            setActiveSession(null)
            return
        }
        handleSelect(owner.workspace, owner.session)
    }, [restoredSessionId, sessionOwnerById])

    const handleCreatePlayground = async () => {
        const newWorkspace = await window.api.createPlayground()
        if (newWorkspace) {
            setWorkspaces(prev => [...prev, newWorkspace])
        }
    }

    const handleOpenInEditor = async (workspacePath: string) => {
        const result = await window.api.openInEditor(workspacePath).catch(() => null)
        if (!result?.success) showHandoffNotice('', 'Could not open the workspace. Check the editor in Settings.')
    }

    const handleFileSelect = async (filePath: string, line?: number) => {
        if (!activeWorkspace) return

        const result = await window.api.openFileInEditor(filePath, activeWorkspace.path, line).catch(() => null)
        if (!result?.success) showHandoffNotice('', result?.error?.startsWith('File not found')
            ? 'File not found. It may have been moved or deleted.'
            : result?.error?.startsWith('The file ') ? result.error
            : 'Could not open the file. Check the editor in Settings.')
    }

    const [settingsCategory, setSettingsCategory] = useState<any>('general')
    const [settingsReveal, setSettingsReveal] = useState<string | null>(null)
    useEffect(() => { if (!settingsOpen) setSettingsReveal(null) }, [settingsOpen])

    const logPortAction = async (action: 'kill' | 'ignore-port' | 'ignore-process', target: string, port?: number, details?: string) => {
        const newLog: PortActionLog = {
            timestamp: Date.now(),
            action,
            target,
            port,
            details
        }
        
        // main's copy, not this window's: the whole of it is saved back
        const saved = (await window.api.getSettings()) as UserSettings
        const newSettings = {
            ...saved,
            portActionLogs: [...(saved.portActionLogs || []), newLog]
        }
        
        // We need to update settings state immediately to reflect changes in UI if needed,
        // but for logs we might want to be careful about state updates if they happen frequently.
        // However, these actions are user-triggered and infrequent enough.
        setSettings(newSettings)
        await window.api.saveSettings(newSettings)
        return newSettings
    }

    const handleIgnorePort = async (port: number) => {
        const newSettings = await logPortAction('ignore-port', port.toString(), port)

        const updatedSettings = {
            ...newSettings,
            ignoredPorts: [...(newSettings.ignoredPorts || []), port]
        }
        setSettings(updatedSettings)
        await window.api.saveSettings(updatedSettings)
    }

    // A bot row's Remove from Sidebar, and Show to put it back: only `hiddenBots` changes, read from main's copy so an
    // older one here does not undo a change saved elsewhere (PATCH /v1/settings, the Settings window).
    // The Settings API's cap and no repeats hold here too: a refused one says why and saves nothing.
    const handleHideBots = async (names: string[], hide: boolean): Promise<string | null> => {
        const saved = await window.api.getSettings()
        const current = hiddenBotNames(saved)
        const problem = hide ? names.map((name) => hideBotProblem(current, name)).find(Boolean) ?? null : null
        if (problem) return problem
        const next = { ...saved, hiddenBots: names.reduce((hidden, name) => withHiddenBot(hidden, name, hide), current) }
        setSettings(prev => ({ ...prev, hiddenBots: next.hiddenBots }))
        await window.api.saveSettings(next)
        return null
    }

    const handleIgnoreProcess = async (processName: string, port: number) => {
        const newSettings = await logPortAction('ignore-process', processName, port)

        const updatedSettings = {
            ...newSettings,
            ignoredProcesses: [...(newSettings.ignoredProcesses || []), processName]
        }
        setSettings(updatedSettings)
        await window.api.saveSettings(updatedSettings)
    }

    const handleKillProcess = async (pid: number, port: number) => {
        const ended = await window.api.killProcess(pid).catch(() => false)
        if (ended) await logPortAction('kill', pid.toString(), port, 'Process terminated by user')
        else showHandoffNotice('', `Nothing was ended on port ${port}. Check the list and try again.`)
    }

    const handleSaveSettings = async (newSettings: UserSettings) => {
        const previous = settings
        setSettings(newSettings)
        await window.api.saveSettings(newSettings)
        await afterSettingsChanged(previous, newSettings)
    }

    /** What the window does after Settings › Save, or after the Control API changed the settings. */
    const afterSettingsChanged = async (previous: UserSettings, newSettings: UserSettings) => {
        // Compare using default values for proper comparison
        const oldShowHome = previous.showHomeWorkspace ?? true
        const newShowHome = newSettings.showHomeWorkspace ?? true
        const oldHomePath = previous.homeWorkspacePath ?? ''
        const newHomePath = newSettings.homeWorkspacePath ?? ''

        const homeSettingsChanged = oldShowHome !== newShowHome || oldHomePath !== newHomePath

        const worktreesNowHidden = (previous.showWorktrees ?? true) && !(newSettings.showWorktrees ?? true)
        const playgroundNowHidden = playgroundShown(previous) && !playgroundShown(newSettings)

        // Hiding worktrees removes their sidebar entry, so an active worktree
        // session would leave a terminal on screen with nothing selected in the
        // sidebar. Fall back to the parent workspace; sessions keep running.
        // Same for a playground session once its section is gone.
        if (playgroundNowHidden && activeWorkspace?.isPlayground) {
            setActiveWorkspace(null)
            setActiveSession(null)
        }

        // its row as it is now — or, when that is gone, as it was selected
        const shownWorkspace = currentActiveWorkspace ?? activeWorkspace
        if (worktreesNowHidden && shownWorkspace?.parentWorkspaceId) {
            const parent = workspaces.find(w => w.id === shownWorkspace.parentWorkspaceId)
            const parentSession = parent?.sessions?.[0]
            if (parent && parentSession) {
                handleSelect(parent, parentSession)
            } else {
                setActiveWorkspace(null)
                setActiveSession(null)
            }
        }

        // Reload workspaces if home workspace settings changed
        if (homeSettingsChanged) {
            console.log('[Settings] Home workspace settings changed, reloading workspaces...')
            setConfirmedHome(null)
            await refreshWorkspacesFromStore()
        }
    }

    // The Control API changed some settings (PATCH /v1/settings): this window saves its copy back whole, so the
    // changed keys are taken in — otherwise its next save would put the old values back.
    const settingsRef = useRef(settings)
    settingsRef.current = settings
    const afterSettingsChangedRef = useRef(afterSettingsChanged)
    afterSettingsChangedRef.current = afterSettingsChanged
    useEffect(() => {
        return window.api.onSettingsChanged?.(({ changed, settings: saved }) => {
            const previous = settingsRef.current
            const next = withChangedSettings(previous, saved, changed)
            settingsRef.current = next
            setSettings(next)
            void afterSettingsChangedRef.current(previous, next)
        })
    }, [])

    const handleOpenSettings = (category: 'general' | 'port-monitoring' | RequestableSettingsTab, setting: string | null = null) => {
        setSettingsCategory(category)
        setSettingsReveal(setting)
        setSettingsOpen(true)
    }

    // A part of the window far from App asks for a Settings tab (New session's «Add a remote host…», 0021; the Getting started and What's new cards)
    useEffect(() => {
        const onOpen = (event: Event): void => {
            const request = readSettingsRequest((event as CustomEvent<unknown>).detail)
            if (request) handleOpenSettings(request.category, request.setting)
        }
        window.addEventListener(OPEN_SETTINGS_EVENT, onOpen)
        return () => window.removeEventListener(OPEN_SETTINGS_EVENT, onOpen)
    }, [])

    // Fullscreen mode renders only terminals
    if (isFullscreenMode) {
        return (
            <FullscreenTerminalView
                sessionIds={fullscreenSessionIds}
                terminalFontSize={terminalFontSize}
                terminalFontFamily={settings.terminalFontFamily}
                shell={settings.defaultShell}
                keyboardSettings={settings.keyboard}
                hooksSettings={settings.hooks}
                fileLinksEnabled={settings.terminalFileLinks ?? true}
                linkSchemes={settings.terminalLinkSchemes}
            />
        )
    }

    return (
        <div className="flex h-screen w-screen bg-transparent" onFocusCapture={() => { lostComposer.current = null }}>
            {showOnboarding && (
                <FirstRun
                    workspaces={workspaces}
                    previousAgent={onboarding.mainAgent}
                    onFolderAdded={handleFirstRunFolder}
                    onTurnOnControlApi={handleTurnOnControlApi}
                    controlApiError={controlApiError}
                    onControlApiRunning={clearControlApiError}
                    onPhoneEnabled={(enabled) => setSettings(prev => ({ ...prev, phone: { ...DEFAULT_PHONE, ...(prev.phone ?? {}), enabled } }))}
                    onDone={handleFirstRunDone}
                />
            )}
            {isMainAppWindow && (
                <WhatsNewLayer
                    onboarding={onboarding}
                    onOnboarding={setOnboarding}
                    screen={{ sessionShown: !!activeSession && !pluginTabs.activeId, firstRunOpen: showOnboarding, checklistShown: !!gettingStartedState }}
                    activePageId={pluginTabs.activeId}
                    settingsOpen={settingsOpen}
                    keysFor={(item) => (item.shortcut ? shortcutKeys(item.shortcut) || null : null)}
                />
            )}

            {installingUpdate ? (
                <BusyOverlay
                    title="Installing update…"
                    detail="Closing terminals and restarting. Sessions are restored when CLI Manager reopens."
                />
            ) : !sessionsRestored && (
                <BusyOverlay title="Restoring sessions…" />
            )}

            {/* Mounted here, not in the sidebar: a tab's menu opens it while the sidebar is closed. */}
            <SessionLabelsHost sessions={labelSessions} onSave={saveSessionLabels} />
            <StarWindow />
            <SendToAgentHost workspaces={workspaces} relations={sessionRelations} chat={chat} onOpenSession={(id) => showSessions([id])} />
            {/* The sidebar row's session menu for a Board card or a Map pill (fb-1203 6d9a9b3b) — works with the sidebar closed. */}
            <PageSessionMenuHost
                workspaces={workspaces}
                relations={sessionRelations}
                folders={folders}
                showWorktrees={settings.showWorktrees ?? true}
                showPlayground={playgroundShown(settings)}
                noFolderRow={(workspace) => botPlaceOf(workspace, workspaces, knownBots ?? [], shownBots.map((bot) => bot.name)) === 'none'}
                onTogglePin={(workspaceId, sessionId) => { void handleToggleSessionPin(workspaceId, sessionId) }}
                onSetRole={(sessionId, role) => { void handleSetSessionLabels(sessionId, { role }) }}
                hideItem={sessionHideItem}
                onRename={renameSessionById}
                // where the screen lands is the tab row's rule (⌘W, a tab's End Session) — the row beside the page —
                // else All sessions' (the most recently viewed); the page itself stays in front
                onEnd={(workspaceId, sessionId) => { void handleRemoveSession(workspaceId, sessionId, false, sessionTabsEnabled ? 'tab' : 'recent', true) }}
                onGoToFolder={(workspaceId, sessionId) => {
                    setIsSidebarOpen(true)
                    requestGoToFolder({ workspaceId, sessionId })
                }}
            />
            {isSidebarOpen && (
                <Sidebar
                    onShowClosedHere={id => void openLinkedSessions([id], true)}
                    workspaces={sortedWorkspaces}
                    onSelect={handleSelect}
                    onAddWorkspace={handleAddWorkspace}
                    onRemoveWorkspace={handleRemoveWorkspace}
                    onAddSession={handleAddSession}
                    onAddWorktreeWorkspace={handleAddWorktreeWorkspace}
                    onRemoveSession={handleRemoveSession}
                    onCreatePlayground={handleCreatePlayground}
                    activeSessionId={activeSession?.id}
                    viewedSessionId={pluginTabs.activeId ? null : viewedSessionId}
                    sessionStatuses={sessionStatuses}
                    hooksSettings={settings.hooks}
                    terminalPreview={settings.terminalPreview}
                    onOpenInEditor={handleOpenInEditor}
                    onReloadWorktrees={handleReloadWorktrees}
                    onOpenSettings={() => handleOpenSettings('general')}
                    settingsOpen={settingsOpen}
                    onRenameSession={handleRenameSession}
                    renameRequest={sidebarRenameRequest}
                    onRenameRequestHandled={handleSidebarRenameRequest}
                    onReorderSessions={handleReorderSessions}
                    onReorderWorkspaces={handleReorderWorkspaces}
                    onTogglePin={handleTogglePin}
                    onToggleSessionPin={handleToggleSessionPin}
                    sessionHideItem={sessionHideItem}
                    onShowHiddenSessions={(ids) => { void setSessionsPutAway(ids, null) }}
                    onSetSessionLabels={handleSetSessionLabels}
                    folders={folders}
                    onCreateFolder={handleCreateFolder}
                    onRenameFolder={handleRenameFolder}
                    onRemoveFolder={handleRemoveFolder}
                    onToggleFolderExpanded={handleToggleFolderExpanded}
                    onSetFoldersExpanded={handleSetFoldersExpanded}
                    onMoveWorkspaceToFolder={handleMoveWorkspaceToFolder}
                    onReorderFolders={handleReorderFolders}
                    width={sidebarWidth}
                    setWidth={setSidebarWidth}
                    onClose={() => setIsSidebarOpen(false)}
                    fontSize={settings.fontSize}
                    showSessionCount={settings.showSessionCount}
                    showWorktrees={settings.showWorktrees ?? true}
                    showPlayground={playgroundShown(settings)}
                    showBots={showBots}
                    showAsleepBots={asleepBotsShown(settings)}
                    hiddenBots={hiddenBots}
                    onHideBots={handleHideBots}
                    showSessionTree={settings.showSessionTree ?? true}
                    onShowSessions={showSessions}
                    onResumeConversationPrepared={handleResumePrepared}
                    sessionRelations={sessionRelations}
                    splitLayout={splitLayout}
                    onDragStartSession={(id) => splitDrop.begin({ kind: 'row', id })}
                    onDragEndSession={splitDrop.end}
                    sessionFolders={sessionFolders}
                    sessionFolderActions={sessionFolderActions}
                    footerSlot={<>
                        {/* once a session fills the main pane, the checklist moves here, small */}
                        {gettingStartedState && (activeSession || splitLayout) && (
                            <GettingStartedCard state={gettingStartedState} variant="compact" onDismiss={() => void gettingStarted.dismiss()} />
                        )}
                        <PhoneBadge onOpenSettings={() => handleOpenSettings('phone')} />
                    </>}
                    inboxSlot={
                        <InboxButton
                            placement="sidebar" inFront={inboxInFront} onToggle={toggleInbox}
                            compact={Boolean(splitLayout)}
                        />
                    }
                />
            )}
            {showRail && (
                <SidebarRail
                    onOpen={() => setIsSidebarOpen(true)}
                    onSearch={() => {
                        setIsSidebarOpen(true)
                        requestSidebarSearch()
                    }}
                    inboxSlot={
                        <InboxButton placement="rail" inFront={inboxInFront} onToggle={toggleInbox} />
                    }
                    activePageId={pluginTabs.activeId}
                    sessionIds={railSessionIds}
                    showBots={showBots}
                    bots={shownBots}
                    hiddenBots={hiddenBots}
                    onOpenPhoneSettings={() => handleOpenSettings('phone')}
                    compact={Boolean(splitLayout)}
                />
            )}
            <div className="flex-1 glass-panel m-2 ml-0 rounded-lg overflow-hidden flex flex-col">
                {/* Header - minimized in split view */}
                <div className={`${splitLayout ? 'h-6' : 'h-10'} border-b border-white/10 flex items-center px-4 draggable justify-between relative z-10 transition-all`}>
                    {/* min-w-0 flex-1: the path may only take what the buttons on the right leave, or its fold never triggers.
                        overflow-hidden: when the right row needs the whole width (390 wide), this side is cut rather than
                        drawn under it; the sidebar button keeps its room (found-defects 「390 헤더 겹침」) */}
                    <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden" style={closedInHeader ? { minWidth: CLOSED_HEADER_MIN_WIDTH } : undefined}>
                        {/* macOS, sidebar closed in a narrow window: the traffic lights sit over this end of the header — keep their spot (91fce7bf r2) */}
                        {closedInHeader && MAIN_HEADER_LIGHTS_SPACER > 0 && (
                            <div aria-hidden data-traffic-lights-spacer className="shrink-0 self-stretch" style={{ width: MAIN_HEADER_LIGHTS_SPACER }} />
                        )}
                        {closedInHeader && (
                            <button
                                onClick={() => setIsSidebarOpen(true)}
                                className={`${splitLayout ? 'p-0.5' : 'p-1.5'} hover:bg-white/10 rounded transition-colors no-drag text-gray-400`}
                                title={hint('Open Sidebar', 'toggleSidebar')}
                            >
                                <PanelLeft size={splitLayout ? 14 : 16} />
                            </button>
                        )}
                        {/* The inbox must not vanish with the sidebar */}
                        {closedInHeader && (
                            <InboxButton
                                placement="header" inFront={inboxInFront} onToggle={toggleInbox}
                                compact={Boolean(splitLayout)}
                            />
                        )}
                        {!splitLayout && activeSession && (
                            <SessionHistoryButtons history={sessionHistory} onShow={id => showSessions([id])} />
                        )}
                        {/* Show workspace name only in single view */}
                        {!splitLayout && (activeWorkspace ? (
                            <SessionBreadcrumb segments={activeBreadcrumb} fontSize={settings.fontSize} />
                        ) : (
                            // one line, cut short: wrapped, it ran over the tab row below at 640 (team lead, fb-1205b)
                            <span
                                className="text-gray-400 truncate min-w-0"
                                style={{ fontSize: `${settings.fontSize}px` }}
                                title="Select a workspace to get started"
                                data-header-empty-hint
                            >
                                Select a workspace to get started
                            </span>
                        ))}
                        {/* Read the live session, not activeSession: that object is not refreshed when the AI flag changes */}
                        {!splitLayout && activeAiTitle && activeSession && showHeaderButton('aiBadge') && (
                            <span
                                className="flex items-center justify-center w-6 h-6 shrink-0 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300"
                                title={activeAiTitle}
                                aria-label="AI connected"
                                data-ai-badge={activeSession.id}
                            >
                                <Bot size={13} />
                            </span>
                        )}
                    </div>
                    {/* A row wider than the header scrolls sideways (no bar) instead of covering the left side */}
                    {/* Every control here is h-7 (28px), the checklist chip's height, so the row lines up (fb-1203 0027b93a);
                        the split view's low row (h-6) keeps its own small sizes */}
                    <div className="flex items-center gap-2 no-drag min-w-0 overflow-x-auto" style={{ scrollbarWidth: 'none' }}>
                        {/* Terminal | Chat — first on the right, where the button row never covers it (found-defects:
                            at 390 the row pushes into the left group). Read the live session: cliToolName arrives
                            after the CLI starts. */}
                        {!splitLayout && !pluginTabs.activeId && activeSession && isAgentSession(activeLiveSession) && showHeaderButton('viewToggle') && (
                            <SessionViewToggle sessionId={activeSession.id} />
                        )}
                        {/* Checklists belong to no session, so they stay in split view too. Hidden (d5efaf86), the
                            tab still opens with ⌘⇧J */}
                        <HeaderChecklists
                            hidden={!showHeaderButton('checklists')}
                            inFront={pluginTabs.activeId === CHECKLISTS_TAB_ID}
                            onToggle={toggleChecklists}
                            compact={Boolean(splitLayout)}
                            activeWorkspaceId={activeWorkspace?.id}
                        />
                        {/* Each plugin's own button (review 11-30): its page as a tab — kept or hidden in Settings like the rest */}
                        <PluginHeaderButtons
                            overview={pluginsOverview}
                            shown={(pluginId) => pluginHeaderButtonShown(settings, pluginId)}
                            activeId={pluginTabs.activeId}
                            onOpen={pluginTabs.open}
                            compact={Boolean(splitLayout)}
                        />
                        {/* Plugin panels (decision 0016) are not a session's either: in split view this is how another opens */}
                        {showHeaderButton('plugins') && (
                            <PluginsHeaderButton
                                overview={pluginsOverview}
                                compact={Boolean(splitLayout)}
                                blockedReason={docPanes.blockedReason}
                                onOpenTab={pluginTabs.open}
                                onManage={() => pluginTabs.open(PLUGINS_TAB_ID, 'Plugins')}
                                onOpenPanel={(pluginId, title) => docPanes.placeBeside({ path: '', plugin: { id: pluginId, title } })}
                            />
                        )}
                        {/* Related (decision 0017, back on 2026-12-04): main header only, so it stays in split view
                            and acts on the active pane — the same toggle as ⌘⇧L */}
                        {viewedSessionId && showHeaderButton('related') && (
                            <RelatedSessionsButton
                                sessionId={viewedSessionId}
                                active={mapAroundInFront(viewedSessionId)}
                                onToggle={toggleMapAround}
                                compact={Boolean(splitLayout)}
                            />
                        )}
                        {/* Single view buttons - hidden in split view (each pane has its own) */}
                        {!splitLayout && (
                            <>
                                {showHeaderButton('parentSession') && <ParentSessionButton parents={activeParents} onShow={id => showSessions([id])} />}
                                {showHeaderButton('searchFiles') && (
                                <button
                                    onClick={() => {
                                        if (activeWorkspace) {
                                            setFileSearchOpen(true)
                                        }
                                    }}
                                    className="h-7 w-7 flex items-center justify-center shrink-0 hover:bg-white/10 rounded transition-colors no-drag disabled:opacity-50 disabled:cursor-not-allowed"
                                    title={hint('Search Files', 'fileSearch')}
                                    disabled={!activeWorkspace}
                                >
                                    <Search size={16} className="text-gray-400" />
                                </button>
                                )}
                                {showHeaderButton('sourceControl') && (
                                <button
                                    onClick={() => setGitPanelOpen(true)}
                                    className="h-7 w-7 flex items-center justify-center shrink-0 hover:bg-white/10 rounded transition-colors no-drag"
                                    title="Source Control"
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-gray-400">
                                        <line x1="6" y1="3" x2="6" y2="15"></line>
                                        <circle cx="18" cy="6" r="3"></circle>
                                        <circle cx="6" cy="18" r="3"></circle>
                                        <path d="M18 9a9 9 0 0 1-9 9"></path>
                                    </svg>
                                </button>
                                )}
                                {showHeaderButton('reviewDiff') && (
                                <button
                                    onClick={() => {
                                        if (activeWorkspace) setDiffModalOpen(true)
                                    }}
                                    className="h-7 w-7 flex items-center justify-center shrink-0 hover:bg-white/10 rounded transition-colors no-drag disabled:opacity-50 disabled:cursor-not-allowed"
                                    title="Review Diff"
                                    disabled={!activeWorkspace}
                                >
                                    <GitCompare size={16} className="text-gray-400" />
                                </button>
                                )}
                                {showHeaderButton('loop') && (
                                <button
                                    // a tab now (fb-1204 6a5d4ff2 — it opened a window): opens it, or sends it back when it is in front
                                    onClick={() => pluginTabs.activeId === LOOP_TAB_ID ? pluginTabs.hide() : pluginTabs.open(LOOP_TAB_ID, 'Loop')}
                                    className={`h-7 w-7 flex items-center justify-center shrink-0 hover:bg-white/10 rounded transition-colors no-drag ${pluginTabs.activeId === LOOP_TAB_ID ? 'bg-white/10' : ''}`}
                                    title="Loop Dashboard"
                                    data-loop-button
                                >
                                    <Repeat size={16} className="text-gray-400" />
                                </button>
                                )}
                                {showHeaderButton('browser') && (
                                <button
                                    onClick={toggleBrowser}
                                    className={`h-7 w-7 hidden sm:flex items-center justify-center shrink-0 hover:bg-white/10 rounded transition-colors no-drag ${shownBrowserTab ? 'bg-white/10' : ''}`}
                                    title="Browser"
                                    data-browser-button
                                >
                                    <Globe size={16} className="text-gray-400" />
                                </button>
                                )}
                                {showHeaderButton('notices') && (
                                <button
                                    onClick={() => pluginTabs.activeId === NOTICES_TAB_ID ? pluginTabs.hide() : pluginTabs.open(NOTICES_TAB_ID, 'Notices')}
                                    className={`h-7 w-7 hidden sm:flex items-center justify-center shrink-0 hover:bg-white/10 rounded transition-colors no-drag ${pluginTabs.activeId === NOTICES_TAB_ID ? 'bg-white/10' : ''}`}
                                    title="Notices"
                                    data-notices-button
                                >
                                    <Megaphone size={16} className="text-gray-400" />
                                </button>
                                )}
                                {showHeaderButton('systemMonitor') && (
                                <button
                                    // a tab now (fb-1203 b5891d5d): opens it, or sends it back when it is in front
                                    onClick={() => pluginTabs.activeId === MONITOR_TAB_ID ? pluginTabs.hide() : pluginTabs.open(MONITOR_TAB_ID, 'System Monitor')}
                                    className={`h-7 w-7 flex items-center justify-center shrink-0 hover:bg-white/10 rounded transition-colors no-drag ${pluginTabs.activeId === MONITOR_TAB_ID ? 'bg-white/10' : ''}`}
                                    title="System Monitor"
                                >
                                    <Monitor size={16} className="text-gray-400" />
                                </button>
                                )}
                                <button
                                    onClick={() => handleOpenSettings('general')}
                                    className="h-7 w-7 flex items-center justify-center shrink-0 hover:bg-white/10 rounded transition-colors no-drag"
                                    title={hint('Settings', 'toggleSettings')}
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-gray-400">
                                        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"></path>
                                        <circle cx="12" cy="12" r="3"></circle>
                                    </svg>
                                </button>
                            </>
                        )}
                        {/* Grid button removed - each split pane has its own */}
                    </div>
                </div>
                {/* Tab row: the sessions the person opened, apart from the sidebar. Below the header (review
                    2026-11-17): the header keeps its line with the sidebar header, the tabs sit over the terminals. */}
                {/* With session tabs off a page tab (Board, Map, a plugin's) still gets the row, alone: sent behind the
                    sessions it would have no way back but View ▾ or its menu again, and no way to close (r3-pr5 ③). */}
                {(sessionTabsEnabled ? sessionTabEntries.length > 0 || pluginTabs.tabs.length > 0 : pluginTabs.tabs.length > 0) && (
                    <SessionTabBar
                        ref={sessionTabBarRef}
                        tabs={sessionTabsEnabled ? sessionTabEntries : NO_SESSION_TABS}
                        activeId={pluginTabs.activeId ? null : viewedSessionId}
                        visibleIds={splitLayout ? sessionPaneIds(splitLayout.sessionIds) : []}
                        onSelect={handleSelectTab}
                        onClose={handleCloseTab}
                        onMove={sessionTabs.moveTab}
                        menu={tabMenu}
                        compact={Boolean(splitLayout)}
                        // a renamed tab is one the person means to keep
                        onRename={(id, name) => { sessionTabs.keepTab(id); return renameSessionById(id, name) }}
                        pages={pluginTabs.tabs.map((tab) => {
                            const webTab = browserTabOfPage(tab.pluginId)
                            return { id: tab.pluginId, title: tab.title, slot: tab.slot, browser: webTab ? browserState.tabs.find((entry) => entry.id === webTab) : undefined }
                        })}
                        activePageId={pluginTabs.activeId}
                        onSelectPage={(pluginId) => {
                            const tab = pluginTabs.tabs.find((entry) => entry.pluginId === pluginId)
                            if (tab) selectPageTab(tab.pluginId, tab.title)
                        }}
                        onClosePage={pluginTabs.close}
                        onArrangePages={pluginTabs.arrange}
                        onDragTab={(id) => splitDrop.begin({ kind: 'tab', id })}
                    />
                )}
                {/* With no tab yet the row's height stays reserved. Hidden terminals take their pty size from this
                    box when they start; if the first tab then pushed the terminals down two rows, each hidden session
                    would be resized (SIGWINCH, full Claude redraw) the first time it is shown — T41. */}
                {sessionTabsEnabled && sessionTabEntries.length === 0 && pluginTabs.tabs.length === 0 && (
                    <div className={`${splitLayout ? 'h-6' : 'h-9'} shrink-0`} data-session-tab-spacer aria-hidden />
                )}
                <div className="flex-1 pt-4 px-4 pb-0 flex flex-col overflow-hidden min-h-0">
                    {/* Terminal container with relative positioning for absolute children */}
                    <div
                        ref={splitAreaRef}
                        className="flex-1 relative overflow-hidden"
                        {...splitDrop.area}
                    >
                        {/* a session that ended while dragged cannot be dropped */}
                        {splitDrop.drag && sessionOwnerById.has(splitDrop.drag.id) && (
                            <SplitDropZone over={splitDrop.cell !== null} {...splitDropMark(splitDrop.drag, splitDrop.cell ?? 0)} />
                        )}

                        {/* Plugin pages as tabs (decision 0016) — over the terminals, which keep their size underneath */}
                        {/* By id, not the tab order: a drag in the tab row (fb-1203 d9eeace2) must not move these nodes —
                            a moved iframe reloads its plugin page. They all cover the same box, so the order shows nothing. */}
                        {[...pluginTabs.tabs].sort((a, b) => (a.pluginId < b.pluginId ? -1 : a.pluginId > b.pluginId ? 1 : 0)).map((tab) => {
                            const page = tab.pluginId === BOARD_TAB_ID ? (
                                <BoardPage
                                    active={tab.pluginId === pluginTabs.activeId}
                                    workspaces={sortedWorkspaces}
                                    folders={folders}
                                    showWorktrees={settings.showWorktrees ?? true}
                                    showPlayground={playgroundShown(settings)}
                                    showBots={showBots}
                                    hiddenBots={hiddenBots}
                                    linkSchemes={settings.terminalLinkSchemes}
                                    onShowSession={(id) => showSessions([id])}
                                    onPin={handleToggleSessionPin}
                                    onOpenMap={openMapAround}
                                    fontSize={settings.fontSize}
                                    chatPreferences={chatPreferences}
                                    onRenameSession={renameSessionById}
                                    onSessionLink={handleSessionLink}
                                    onPeekChange={(id) => setPagePeek(tab.pluginId, id)}
                                />
                            ) : tab.pluginId === MAP_TAB_ID ? (
                                <MapPage
                                    active={tab.pluginId === pluginTabs.activeId}
                                    scope={mapScope}
                                    onScope={setMapScope}
                                    workspaces={sortedWorkspaces}
                                    folders={folders}
                                    showWorktrees={settings.showWorktrees ?? true}
                                    showPlayground={playgroundShown(settings)}
                                    viewedSessionId={viewedSessionId}
                                    templates={customTemplates}
                                    onCreateSession={async (workspaceId, template, name) =>
                                        (await handleAddSession(workspaceId, 'regular', undefined, template.command, name || template.name, template.id))?.id
                                    }
                                    onShowSessions={(ids) => {
                                        showSessions(ids)
                                        // a session already on screen changes nothing there: send the tab back by hand
                                        pluginTabs.hide()
                                    }}
                                    onShowBeside={showBeside}
                                    onBack={pluginTabs.hide}
                                    fontSize={settings.fontSize}
                                    chatPreferences={chatPreferences}
                                    onRenameSession={renameSessionById}
                                    onSessionLink={handleSessionLink}
                                    onPeekChange={(id) => setPagePeek(tab.pluginId, id)}
                                />
                            ) : tab.pluginId === MEMOS_TAB_ID ? (
                                <MemosPage
                                    active={tab.pluginId === pluginTabs.activeId}
                                    workspaces={sortedWorkspaces}
                                    folders={folders}
                                    paper={memoPaper}
                                    onShowSession={(id) => {
                                        showSessions([id])
                                        pluginTabs.hide()
                                    }}
                                    onBack={pluginTabs.hide}
                                />
                            ) : tab.pluginId === INBOX_TAB_ID ? (
                                <InboxPage
                                    active={inboxInFront}
                                    opening={inboxOpening}
                                    workspaces={workspaces}
                                    linkSchemes={settings.terminalLinkSchemes}
                                    fontSize={settings.fontSize}
                                    preferences={chatPreferences}
                                    onRename={renameSessionById}
                                    onSessionLink={handleSessionLink}
                                    onGoToSession={(id) => {
                                        showSessions([id])
                                        pluginTabs.hide()
                                    }}
                                    onBack={pluginTabs.hide}
                                />
                            ) : tab.pluginId === CHECKLISTS_TAB_ID ? (
                                <ChecklistsPage
                                    active={tab.pluginId === pluginTabs.activeId}
                                    workspaces={workspaces}
                                    activeWorkspaceId={activeWorkspace?.id}
                                    onShowSession={(id) => {
                                        showSessions([id])
                                        pluginTabs.hide()
                                    }}
                                    onBack={pluginTabs.hide}
                                />
                            ) : tab.pluginId === MONITOR_TAB_ID ? (
                                <SystemMonitorPage
                                    active={tab.pluginId === pluginTabs.activeId}
                                    onBack={pluginTabs.hide}
                                    openSessions={liveSessionIds}
                                    onShowSession={(id) => {
                                        showSessions([id])
                                        pluginTabs.hide()
                                    }}
                                />
                            ) : tab.pluginId === NOTICES_TAB_ID ? (
                                <NoticesPage
                                    active={tab.pluginId === pluginTabs.activeId}
                                    workspaces={sortedWorkspaces}
                                    onShowSession={(id) => {
                                        showSessions([id])
                                        pluginTabs.hide()
                                    }}
                                    onBack={pluginTabs.hide}
                                />
                            ) : tab.pluginId === BOTS_TAB_ID ? (
                                <BotsPage
                                    active={tab.pluginId === pluginTabs.activeId}
                                    workspaces={sortedWorkspaces}
                                    onShowSession={(id) => {
                                        showSessions([id])
                                        pluginTabs.hide()
                                    }}
                                    onBack={pluginTabs.hide}
                                />
                            ) : tab.pluginId === PLUGINS_TAB_ID ? (
                                <PluginsPage
                                    active={tab.pluginId === pluginTabs.activeId}
                                    onBack={pluginTabs.hide}
                                />
                            ) : tab.pluginId === LOOP_TAB_ID ? (
                                <LoopPage
                                    active={tab.pluginId === pluginTabs.activeId}
                                    terminalFontSize={terminalFontSize}
                                    onBack={pluginTabs.hide}
                                    reveal={loopReveal}
                                />
                            ) : isAppPageTab(tab.pluginId) ? null : (
                                <PluginTabPage
                                    pluginId={tab.pluginId}
                                    title={tab.title}
                                    active={tab.pluginId === pluginTabs.activeId}
                                    onOpenBeside={docPanes.blockedReason ? null : () => {
                                        if (docPanes.placeBeside({ path: '', plugin: { id: tab.pluginId, title: tab.title } })) pluginTabs.close(tab.pluginId)
                                    }}
                                    besideBlockedReason={docPanes.blockedReason}
                                    onClose={() => pluginTabs.close(tab.pluginId)}
                                />
                            )
                            return <PageTabCovered key={tab.pluginId} value={tab.pluginId === pluginTabs.coveredId}>{page}</PageTabCovered>
                        })}
                        {/* One host for every web page's tab: a webview never moves, so a page never reloads */}
                        {browserState.tabs.length > 0 && (
                            <BrowserPage
                                active={shownBrowserTab !== null}
                                shownId={shownBrowserTab}
                                state={browserState}
                                sessions={browserSessions}
                                onBack={onBrowserEscape}
                                onNewTab={() => void openBlankBrowserTab()}
                                onInsert={insertBrowserPick}
                            />
                        )}

                        {/* Split View Headers Only - z-20 to be above terminals */}
                        {splitLayout && splitLayout.sessionIds.length > 0 && (
                            <div data-split-grid className={`absolute inset-0 z-20 grid gap-px pointer-events-none ${
                                splitLayout.sessionIds.length === 2 ? 'grid-cols-2 grid-rows-1' :
                                splitLayout.sessionIds.length === 3 ? 'grid-cols-2 grid-rows-2' :
                                splitLayout.sessionIds.length === 4 ? 'grid-cols-2 grid-rows-2' :
                                'grid-cols-1 grid-rows-1'
                            }`}>
                                {splitLayout.sessionIds.map((sessionId, index) => {
                                    const docPane = isDocPaneId(sessionId) ? docPanes.panes.get(sessionId) : undefined
                                    if (docPane?.plugin) {
                                        return (
                                            <PluginSplitPane
                                                key={sessionId}
                                                paneId={sessionId}
                                                pluginId={docPane.plugin.id}
                                                title={docPane.plugin.title}
                                                isActive={index === activeSplitIndex}
                                                wide={splitHeadersWide(splitAreaWidth, splitLayout.sessionIds.length)}
                                                className={splitLayout.sessionIds.length === 3 && index === 2 ? 'col-span-2' : ''}
                                                onActivate={() => chooseSplitPane(index)}
                                                onClose={() => {
                                                    holdForRestart(docPane.plugin!.id, 'closed')
                                                    handleRemoveFromSplit(sessionId)
                                                }}
                                                onRestart={(phase) => holdForRestart(docPane.plugin!.id, phase)}
                                                onOpenAsTab={() => {
                                                    handleRemoveFromSplit(sessionId)
                                                    pluginTabs.open(docPane.plugin!.id, docPane.plugin!.title)
                                                }}
                                            />
                                        )
                                    }
                                    if (docPane) {
                                        return (
                                            <DocSplitPane
                                                key={sessionId}
                                                paneId={sessionId}
                                                pane={docPane}
                                                isActive={index === activeSplitIndex}
                                                wide={splitHeadersWide(splitAreaWidth, splitLayout.sessionIds.length)}
                                                className={splitLayout.sessionIds.length === 3 && index === 2 ? 'col-span-2' : ''}
                                                leaveGuard={docPanes.guardFor(sessionId)}
                                                onActivate={() => chooseSplitPane(index)}
                                                onSetSource={source => docPanes.setSource(sessionId, source)}
                                                onNavigate={path => docPanes.setPath(sessionId, path)}
                                                onClose={() => handleRemoveFromSplit(sessionId)}
                                            />
                                        )
                                    }
                                    // Find session and workspace for header
                                    let foundSession: TerminalSession | undefined
                                    let foundWorkspace: Workspace | undefined
                                    for (const ws of workspaces) {
                                        const sess = ws.sessions?.find(s => s.id === sessionId)
                                        if (sess) {
                                            foundSession = sess
                                            foundWorkspace = ws
                                            break
                                        }
                                    }
                                    if (!foundSession) return null

                                    // For 3 terminals, make the third one span both columns
                                    const isThirdInThreeLayout = splitLayout.sessionIds.length === 3 && index === 2
                                    const gridClass = isThirdInThreeLayout ? 'col-span-2' : ''

                                    return (
                                        <div
                                            key={sessionId}
                                            className={`flex flex-col overflow-hidden pointer-events-none ${gridClass}`}
                                        >
                                            {/* Header only - clickable */}
                                            <div className="pointer-events-auto">
                                                <SplitTerminalHeader
                                                    session={foundSession}
                                                    workspace={foundWorkspace}
                                                    breadcrumb={buildSessionBreadcrumb(foundSession, foundWorkspace, workspaces, folders, sessionFolders, botFaces.titleOf)}
                                                    isActive={index === activeSplitIndex}
                                                    onRemove={handleRemoveFromSplit}
                                                    onOpenSearch={handleOpenSearchForWorkspace}
                                                    onOpenGit={(settings.showSourceControl ?? true) ? handleOpenGitForWorkspace : undefined}
                                                    onOpenSettings={() => handleOpenSettings('general')}
                                                    onOpenFullscreen={() => {
                                                        if (splitLayout) {
                                                            window.api.openFullscreenTerminal(sessionPaneIds(splitLayout.sessionIds))
                                                        }
                                                    }}
                                                    onPaneClick={() => chooseSplitPane(index)}
                                                    onReorder={handleSplitReorder}
                                                    wide={splitHeadersWide(splitAreaWidth, splitLayout.sessionIds.length)}
                                                    fontSize={settings.fontSize}
                                                    history={index === activeSplitIndex ? sessionHistory : undefined}
                                                    parents={parentSessionsOf(sessionRelations, sessionId, workspaces)}
                                                    onShowSession={id => showSessions([id])}
                                                />
                                            </div>
                                            {/* Terminal placeholder - clicks pass through to terminal below */}
                                            <div className="flex-1" data-terminal-slot={sessionId} />
                                        </div>
                                    )
                                })}
                                <SplitDividers count={splitLayout.sessionIds.length} />
                            </div>
                        )}

                    {/* ALL terminals - ALWAYS rendered to prevent unmount/remount */}
                    {/*
                      * The per-workspace list MUST carry a stable key. Without one React
                      * matches these nested arrays by index, so any change to the workspace
                      * array — a worktree sync importing or removing one — shifts every
                      * later position and remounts the TerminalViews there. The PTY survives
                      * (TerminalManager skips ids it already owns) but the xterm buffer is
                      * thrown away, which reads as "every terminal got reset".
                      */}
                    {workspaces.map(workspace => (
                        <React.Fragment key={workspace.id}>{workspace.sessions?.map(session => {
                            const splitIndex = splitLayout?.sessionIds.indexOf(session.id) ?? -1
                            const isInSplit = splitIndex >= 0
                            const isActive = activeSession?.id === session.id
                            // Visible if: in split view, OR (no split and is active session)
                            const isVisible = isInSplit || (!splitLayout && isActive)

                            // Calculate position for split view
                            // Uses top/bottom positioning instead of height for responsive vertical resize
                            const getSplitStyle = (): React.CSSProperties => {
                                if (!isInSplit || !splitLayout) {
                                    // Single view: absolute positioning with top/bottom for responsive height
                                    return {
                                        display: 'block',
                                        visibility: isVisible ? 'visible' : 'hidden',
                                        pointerEvents: isVisible ? 'auto' : 'none',
                                        position: 'absolute',
                                        top: 0,
                                        left: 0,
                                        right: 0,
                                        bottom: 0
                                    }
                                }

                                const count = splitLayout.sessionIds.length
                                const idx = splitIndex

                                // Panes touch: only the 1px divider line sits between them, the same
                                // `gap-px` the header grid above uses, so headers and terminals line up
                                // (report a81cd0ce asked for no space between panes).
                                const gap = SPLIT_DIVIDER_PX
                                const headerHeight = splitHeadersWide(splitAreaWidth, count) ? PANE_HEADER_WIDE_PX : PANE_HEADER_COMPACT_PX
                                const bottomPadding = 0 // single view has none either

                                // Use top/bottom for vertical positioning (responsive to parent height)
                                // Use left/right for horizontal positioning (responsive to parent width)
                                let top = '0px'
                                let bottom = `${bottomPadding}px`
                                let left = '0px'
                                let right = '0px'

                                if (count === 2) {
                                    // Side by side: each takes half width
                                    if (idx === 0) {
                                        right = `calc(50% + ${gap / 2}px)`
                                    } else {
                                        left = `calc(50% + ${gap / 2}px)`
                                    }
                                } else if (count === 3) {
                                    if (idx < 2) {
                                        // Top row: two terminals side by side
                                        bottom = `calc(50% + ${gap / 2}px)`
                                        if (idx === 0) {
                                            right = `calc(50% + ${gap / 2}px)`
                                        } else {
                                            left = `calc(50% + ${gap / 2}px)`
                                        }
                                    } else {
                                        // Bottom row (spans full width)
                                        top = `calc(50% + ${gap / 2}px)`
                                        bottom = `${bottomPadding}px`
                                    }
                                } else if (count === 4) {
                                    // 2x2 grid
                                    if (idx < 2) {
                                        // Top row
                                        bottom = `calc(50% + ${gap / 2}px)`
                                    } else {
                                        // Bottom row
                                        top = `calc(50% + ${gap / 2}px)`
                                        bottom = `${bottomPadding}px`
                                    }
                                    if (idx % 2 === 0) {
                                        // Left column
                                        right = `calc(50% + ${gap / 2}px)`
                                    } else {
                                        // Right column
                                        left = `calc(50% + ${gap / 2}px)`
                                    }
                                }

                                return {
                                    position: 'absolute',
                                    top,
                                    bottom,
                                    left,
                                    right,
                                    paddingTop: `${headerHeight}px`, // Account for header
                                    display: 'block'
                                }
                            }

                            // Check if this session is in grid view
                            const isInGridView = gridViewSessionIds.includes(session.id)

                            return (
                                <div
                                    key={session.id}
                                    style={getSplitStyle()}
                                >
                                    <div className="h-full w-full relative" data-session-id={session.id} data-session-pane={session.id}>
                                        {/* Show overlay when session is in grid view */}
                                        {isInGridView && isVisible && (
                                            <div className="absolute inset-0 z-50 bg-black flex flex-col items-center justify-center gap-4">
                                                <LayoutGrid size={48} className="text-gray-500" />
                                                <p className="text-gray-400 text-sm">Viewing in Grid Window</p>
                                                <p className="text-gray-500 text-xs">Close Grid Window to view here</p>
                                            </div>
                                        )}
                                        {(!workspace.pendingHomePath || mountedHomeSessions.current.has(session.id)) && <TerminalView
                                            id={session.id}
                                            cwd={session.cwd}
                                            visible={isVisible && !isInGridView}
                                            covered={Boolean(pluginTabs.activeId)}
                                            hasChat={isAgentSession(session)}
                                            shouldFocusOnShow={() => apiShowing.current !== session.id}
                                            onSessionStatusChange={handleSessionStatusChange}
                                            onFocus={(sessionId) => {
                                                // Update active split pane when terminal gains focus
                                                if (splitLayout) {
                                                    const index = splitLayout.sessionIds.indexOf(sessionId)
                                                    if (index >= 0) {
                                                        chooseSplitPane(index)
                                                    }
                                                }
                                            }}
                                            fontSize={terminalFontSize}
                                            fontFamily={settings.terminalFontFamily}
                                            initialCommand={session.initialCommand}
                                            // Resume with the command that started it: an alias
                                            // (`cldy`) carries flags that `claude` alone would drop.
                                            resumeCommand={session.remote ? undefined : resumeCommandFor(session)}
                                            remote={!!session.remote}
                                            workspaceId={workspace.id}
                                            shell={settings.defaultShell}
                                            keyboardSettings={settings.keyboard}
                                            hooksSettings={settings.hooks}
                                            fileLinksEnabled={settings.terminalFileLinks ?? true}
                                            disablePtyResize={isInGridView}
                                            onSessionLink={handleSessionLink}
                                            linkSchemes={settings.terminalLinkSchemes}
                                            onOpenLinkInApp={isInGridView ? undefined : openInBrowserTab}
                                        />}
                                        <SessionChatSlot
                                            sessionId={session.id}
                                            remote={!!session.remote}
                                            threadOrigin={threadOrigins.get(session.id)}
                                            visible={isVisible && !isInGridView}
                                            shouldFocusOnShow={() => apiShowing.current !== session.id}
                                            enabled={isAgentSession(session)}
                                            fontSize={settings.fontSize}
                                            preferences={chatPreferences}
                                            onSessionLink={handleSessionLink}
                                            onRenameSession={renameSessionById}
                                            onEndSession={(id) => {
                                                const owner = sessionOwnerById.get(id)
                                                if (owner) void handleRemoveSession(owner.workspace.id, id, false, 'recent')
                                            }}
                                            isThread={replyThreadIds.has(session.id)}
                                        />
                                        <SessionMemo
                                            ref={(handle) => {
                                                if (handle) {
                                                    memoRefsMap.current.set(session.id, handle)
                                                } else {
                                                    memoRefsMap.current.delete(session.id)
                                                }
                                            }}
                                            sessionId={session.id}
                                            workspaceId={workspace.id}
                                            initialMemo={session.memo}
                                            initialMemoPages={session.memoPages}
                                            memoStars={session.memoStars}
                                            remote={session.remote}
                                            hostMemo={session.hostMemo}
                                            visible={isVisible && !isInGridView}
                                            paper={memoPaper}
                                        />
                                        {/* 0018 ④: a remote session's dropped connection — since when, next try, Retry now */}
                                        {session.remote && isVisible && !isInGridView && (
                                            <RemoteConnectionBar sessionId={session.id} host={session.remote.host} />
                                        )}
                                        {/* AI Control API: a green edge marks a terminal something else may type into */}
                                        {visibleAiControl(session) && isVisible && !isInGridView && (
                                            <div className="absolute top-0 left-0 right-0 h-0.5 bg-emerald-500/70 z-30 pointer-events-none" />
                                        )}
                                    </div>
                                </div>
                            )
                        })}</React.Fragment>
                    ))}

                        {!activeSession && !splitLayout && (
                            <div className="h-full flex flex-col items-center justify-center text-gray-500">
                                {gettingStartedState && (
                                    <div className="mb-6 w-full flex justify-center">
                                        <GettingStartedCard
                                            state={gettingStartedState}
                                            variant="full"
                                            onDismiss={() => void gettingStarted.dismiss()}
                                            onAddFolder={() => void handleAddWorkspace()}
                                        />
                                    </div>
                                )}
                                {/* the checklist already says what to do next; the frozen-terminal tip only competes with it */}
                                {!gettingStartedState && (
                                    <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded mb-4">
                                        <p className="text-xs text-blue-200">
                                            <strong>Tip:</strong> If the terminal seems frozen, try pressing Enter
                                        </p>
                                    </div>
                                )}
                                please select a terminal

                                {settings.feedbackEmail && (
                                    <button
                                        onClick={async () => {
                                            const version = await window.api.getAppVersion()
                                            const subject = encodeURIComponent('[CLImanger] Issue Report')
                                            const body = encodeURIComponent(
                                                `\n\n---\nApp Version: ${version}\nOS: ${navigator.platform}`
                                            )
                                            window.api.openExternal(
                                                `mailto:${settings.feedbackEmail}?subject=${subject}&body=${body}`
                                            )
                                        }}
                                        className="mt-6 flex items-center gap-2 px-3 py-1.5 text-xs text-gray-400 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 rounded transition-colors"
                                    >
                                        <MessageSquare size={14} />
                                        Report Issue
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                </div>
                <StatusBar 
                    portFilter={settings.portFilter} 
                    ignoredPorts={settings.ignoredPorts}
                    ignoredProcesses={settings.ignoredProcesses}
                    onIgnorePort={handleIgnorePort}
                    onIgnoreProcess={handleIgnoreProcess}
                    onKillProcess={handleKillProcess}
                    onOpenSettings={() => handleOpenSettings('port-monitoring')}
                    onOpenUsageSettings={() => handleOpenSettings('agents')}
                    usageAlerts={settings.usageAlerts}
                />
            </div>

            <PluginInstallRequests />

            {/* Settings Modal */}
            <Settings
                isOpen={settingsOpen}
                homeWorkspace={workspaces.find(w => w.isHome)}
                onClose={() => {
                    if (settingsStaysOpen.current) return
                    setSettingsOpen(false)
                    void syncLiveSettingsFromMain()
                }}
                onSave={handleSaveSettings}
                onOpenPluginsTab={() => pluginTabs.open(PLUGINS_TAB_ID, 'Plugins')}
                staysOpen={settingsStaysOpen}
                initialCategory={settingsCategory}
                initialSetting={settingsReveal}
                onResetOnboarding={() => {
                    setShowOnboarding(true)
                    setSettings(prev => ({ ...prev, hasCompletedOnboarding: false }))
                }}
            />

            {/* Git Panel */}
            <GitPanel
                workspacePath={activeWorkspace?.path}
                isOpen={gitPanelOpen}
                onClose={() => setGitPanelOpen(false)}
            />

            {/* Diff review — opened from the header, beside Source Control */}
            {diffModalOpen && activeWorkspace && (
                <DiffModal
                    workspace={activeWorkspace}
                    sessions={activeWorkspace.sessions ?? []}
                    activeSessionId={activeSession?.id}
                    onClose={() => setDiffModalOpen(false)}
                />
            )}


            {/* Confirmation Modal */}
            {confirmationModal.isOpen && (
                <ConfirmationModal
                    title={confirmationModal.title}
                    message={confirmationModal.message}
                    onConfirm={() => {
                        confirmationModal.onConfirm()
                        setConfirmationModal(prev => ({ ...prev, isOpen: false }))
                    }}
                    onCancel={() => setConfirmationModal(prev => ({ ...prev, isOpen: false }))}
                    isDangerous={true}
                    holdsFocus
                    confirmText="Delete"
                />
            )}

            {/* Update Notification */}
            {showUpdateNotification && (
                <UpdateNotification
                    status={updateStatus}
                    optional={optionalUpdate}
                    version={updateVersion}
                    percent={updatePercent}
                    error={updateError}
                    onDownload={() => {
                        setUpdatePercent(0)
                        setUpdateStatus('downloading')
                        window.api.downloadUpdate()
                    }}
                    onInstall={() => window.api.installUpdate()}
                    onLater={() => {
                        window.api.installUpdateLater()
                        setShowUpdateNotification(false)
                        if (updateStatus === 'failed') setUpdateStatus('available')
                    }}
                />
            )}

            {/* File Search */}
            <FileSearch
                isOpen={fileSearchOpen}
                onClose={() => setFileSearchOpen(false)}
                workspacePath={activeWorkspace?.path || null}
                onFileSelect={handleFileSelect}
                initialMode={fileSearchMode}
            />

            {/* Files the Chat view names: pictures and text previewed, the rest in the Mac's own app */}
            <ChatFilePreview
                openInApp={settings.chat?.openFilesInApp !== false}
                onSideBySide={docPanes.placeBeside}
                sideBySideBlocked={docPanes.blockedReason}
            />
            {/* What the Terminal ↔ Chat switch could not carry (4b9cb0c2) */}
            <HandoffNoticeToast />
            <Bands mainWindow={isMainAppWindow}>
                {sessionNotice && (
                    <div
                        role="alert"
                        data-testid="session-link-notice"
                        className="max-w-full break-words px-3 py-1.5 rounded border border-white/10 bg-[#1e1e20] shadow-xl text-xs text-amber-200 !pointer-events-none"
                    >
                        {sessionNotice}
                    </div>
                )}
            </Bands>

            {/* Feedback widget — dev builds, or a machine unlocked in Settings > Feedback */}
            <FeedbackGate blockCapture={privateBrowserShown} />
        </div>
    )
}

export default App
