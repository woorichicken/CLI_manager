import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react'
import { Plus, PanelLeftClose, GripVertical, Folder, ChevronDown, ChevronRight, Search, ChevronsDownUp, ChevronsUpDown } from 'lucide-react'
import { Reorder, useDragControls } from 'framer-motion'
import { Dialog, Input } from '../ui'
import { Workspace, WorkspaceFolder, SessionFolder, SessionRelation, TerminalSession, SessionStatus, HooksSettings, SplitTerminalLayout, AgentStatusSource, SHOW_PLAYGROUND_DEFAULT, SHOW_BOTS_DEFAULT } from '../../../../shared/types'
import type { SessionFolderActions } from '../../hooks/useSessionFolders'
import { useWorkspaceBranches } from '../../hooks/useWorkspaceBranches'
import { useBranchMenu } from '../../hooks/useBranchMenu'
import { useTemplates } from '../../hooks/useTemplates'
import { useSidebarCollapseAll } from '../../hooks/useSidebarCollapseAll'
import { WorkspaceItem } from './WorkspaceItem'
import { WorkspaceContextMenu, WorktreeContextMenu, BranchMenu, SessionContextMenu, FolderContextMenu, type SessionHideItem } from './ContextMenus'
import { BranchPromptModal } from './Modals'
import { SidebarMoreMenu } from './SidebarMoreMenu'
import { SidebarSearchInput, SidebarSearchStatus, SidebarGroupHeading, findMatchingProjects, findMatchingSessions } from './SidebarSearch'
import { SidebarSessionList } from './SidebarSessionList'
import { SidebarAllSessions } from './SidebarAllSessions'
import { SidebarSessionTree } from './SidebarSessionTree'
import { sessionTreeFor, wouldMakeLoop, handParentsInTheWay, unlistedSessionIds, withoutThreadSessions } from '../../utils/relatedSessions'
import { relatedForAgent } from '../../utils/relatedForAgent'
import { DropNotice, SessionDropContext, SessionDropContextValue, useDropNotice } from './sessionDrop'
import { sessionsInSidebarOrder, sidebarWorkspaceOrder, orderForAllSessions, withKeptInPlace, type SessionLanding } from '../../utils/sessionNavigation'
import { isOrderHeldFor, setAllSessionsListElement } from '../../utils/allSessionsNav'
import { useDragAutoScroll } from '../../utils/dragAutoScroll'
import { SidebarHeaderStart } from './SidebarTitle'
import { CopyNotice, useCopyWithNotice } from './CopyNotice'
import { useShortcutHint } from '../../utils/shortcutHints'
import { SIDEBAR_SEARCH_REQUEST_EVENT, takeSidebarSearchRequest } from '../../utils/sidebarSearchRequest'
import { SIDEBAR_VIEW_REQUEST_EVENT, takeSidebarViewRequest } from '../../utils/sidebarViewRequest'
import { useBots } from '../../hooks/useBots'
import { withHostAway } from '../../hooks/useRemoteSessionStates'
import { terminateAllPrompt, withClosedHereHint } from '../../utils/endSessionPrompt'
import { botHomePaths, botPlaceOf, inBotHome, isBotHomeWorkspace } from '../../utils/bots'
import { sidebarLeads } from '../../utils/sidebarLeads'
import { SidebarBots } from './SidebarBots'
import { SidebarHostCatalog } from './SidebarHostCatalog'
import { mergedForest } from '../../utils/otherMacs'
import { useHostCatalogHosts } from '../../hooks/useHostCatalog'
import type { NewRemoteSessionRequest } from '../../../../shared/remoteSession'
import type { HostCatalogRow } from '../../../../shared/hostCatalog'
import { isSessionWorkRole } from '../../../../shared/sessionLabels'
import { remoteBotKey } from '../../../../shared/remoteBots'
import { remoteBotOfSession, useRemoteBots, useRemoteBotSessionIds } from '../../hooks/useRemoteBots'
import { GO_TO_FOLDER_REQUEST_EVENT, takeGoToFolderRequest } from '../../utils/goToFolderRequest'
import { onScreen } from '../../utils/sessionInputFocus'
import { SessionSelectionBar, useSessionSelection } from './SessionSelectionBar'
import { ConnectConversationDialog } from './ConnectConversationDialog'
import { AllSessionsToolbar, type AllSessionsLayout } from './AllSessionsToolbar'
import { SidebarStatusSummary, type StatusFilter } from './SidebarStatusSummary'
import { useScreenStatusCounts, useScreenStatusOptions, useSessionIdsInState } from '../../hooks/useSessionScreenStatus'
import type { SidebarView } from './SidebarViewMenu'
import { SidebarThreads } from './SidebarThreads'
import { SidebarClosedHere, SidebarHiddenSessions } from './SidebarHiddenSessions'
import { hiddenSessionGroups } from '../../utils/hiddenSessions'
import { useThreadsView } from './useThreadsView'
import { SidebarStarred } from './SidebarStarred'
import { useStarredView } from './useStarredView'
import { NewSessionDialog } from '../NewSessionDialog'
import { requestEditSessionLabels } from './SessionLabelsDialog'
import { SessionLabelFilterButton, useSessionLabelFilter } from './SessionLabelFilter'
import { matchesSessionLabels, tagsInUse, type SessionWorkRole } from '../../../../shared/sessionLabels'

/**
 * ReorderableRow - 워크스페이스·폴더 드래그 앤 드롭을 위한 래퍼 컴포넌트
 * 각 행마다 useDragControls 훅을 사용해야 하므로 별도 컴포넌트로 분리
 */
interface ReorderableRowProps<T> {
    value: T
    title: string
    children: React.ReactNode
    onDragStart: () => void
    onDragEnd: () => void
}

function ReorderableRow<T>({ value, title, children, onDragStart, onDragEnd }: ReorderableRowProps<T>) {
    const dragControls = useDragControls()
    // Track drag state in React rather than framer-motion's whileDrag.backgroundColor, which sticks after drop.
    // An opaque surface + shadow keeps an expanded workspace's rows from bleeding through onto siblings below (d95846c6).
    const [isDragging, setIsDragging] = useState(false)

    return (
        <Reorder.Item
            value={value}
            dragListener={false}
            dragControls={dragControls}
            transition={{ layout: { duration: 0 } }}
            data-dragging={isDragging ? 'true' : undefined}
            className={isDragging ? 'rounded-md bg-[var(--glass-panel-bg)] shadow-lg ring-1 ring-[var(--border-color)]' : undefined}
            onDragStart={() => {
                setIsDragging(true)
                onDragStart()
            }}
            onDragEnd={() => {
                setIsDragging(false)
                onDragEnd()
            }}
        >
            <div className="group/workspace relative">
                {/* Workspace drag handle */}
                <div
                    onPointerDown={(e) => {
                        if (e.button === 0) {
                            e.preventDefault()
                            e.stopPropagation()
                            dragControls.start(e)
                        }
                    }}
                    className="absolute left-0 top-1/2 -translate-y-1/2 -translate-x-1 z-10 cursor-grab active:cursor-grabbing p-0.5 opacity-0 group-hover/workspace:opacity-50 hover:!opacity-100 transition-opacity"
                    title={title}
                >
                    <GripVertical size={12} className="text-gray-500" />
                </div>
                {children}
            </div>
        </Reorder.Item>
    )
}

type SidebarViewMode = 'folders' | 'all'
/** Asking the status store for no session's counts: only whether the dots are on. */
const NO_SESSIONS: readonly string[] = []

const VIEW_MODE_STORAGE_KEY = 'sidebar-view-mode'
/** How long "Go to Folder" marks the row it lands on, and how many frames it waits for that row. */
const REVEAL_MARK_MS = 1600
const REVEAL_LOOK_FRAMES = 30

// List or Tree inside the All sessions view; a per-machine view choice like the view mode.
const ALL_SESSIONS_LAYOUT_STORAGE_KEY = 'sidebar-all-sessions-layout'

function readSavedAllSessionsLayout(): AllSessionsLayout {
    try {
        return localStorage.getItem(ALL_SESSIONS_LAYOUT_STORAGE_KEY) === 'tree' ? 'tree' : 'list'
    } catch {
        return 'list'
    }
}

// «No folder» in the All sessions view folds like a session folder (cbc0ee48). Session folders keep
// their state in the store; this row is not a folder, so it is a per-machine view choice like the view mode.
const NO_FOLDER_EXPANDED_STORAGE_KEY = 'sidebar-no-folder-expanded'

function readSavedNoFolderExpanded(): boolean {
    try {
        return localStorage.getItem(NO_FOLDER_EXPANDED_STORAGE_KEY) !== 'false'
    } catch {
        return true
    }
}

function readSavedViewMode(): SidebarViewMode {
    try {
        return localStorage.getItem(VIEW_MODE_STORAGE_KEY) === 'all' ? 'all' : 'folders'
    } catch {
        return 'folders'
    }
}

const NO_HIDDEN_BOTS: readonly string[] = []
const NO_BOT_HOMES: ReadonlySet<string> = new Set()

export interface SidebarRenameRequest {
    sessionId: string
    reveal: boolean
}

interface SidebarProps {
    workspaces: Workspace[]
    onSelect: (workspace: Workspace, session: TerminalSession) => void
    onAddWorkspace: () => void
    onRemoveWorkspace: (id: string) => void
    onAddSession: (workspaceId: string, type: 'regular' | 'worktree', branchName?: string, initialCommand?: string, sessionName?: string, templateId?: string, remote?: NewRemoteSessionRequest) => Promise<TerminalSession | undefined>
    onAddWorktreeWorkspace: (parentWorkspaceId: string, branchName: string) => void
    onRemoveSession: (workspaceId: string, sessionId: string, skipConfirm?: boolean, landing?: SessionLanding) => Promise<void>
    onCreatePlayground: () => void
    activeSessionId?: string
    viewedSessionId: string | null
    sessionStatuses?: Map<string, { status: SessionStatus, isClaudeCode: boolean, source?: AgentStatusSource, awaitingInput?: boolean }>
    hooksSettings?: HooksSettings
    terminalPreview?: { enabled: boolean; lineCount: number }
    onOpenInEditor: (workspacePath: string) => void
    onReloadWorktrees: (folder: string) => Promise<void>
    onOpenSettings: () => void
    settingsOpen?: boolean
    onRenameSession: (workspaceId: string, sessionId: string, newName: string) => void
    renameRequest?: SidebarRenameRequest | null
    onRenameRequestHandled?: (request: SidebarRenameRequest) => void
    onReorderSessions: (workspaceId: string, sessions: TerminalSession[]) => void
    onReorderWorkspaces: (workspaces: Workspace[]) => void
    onTogglePin: (workspaceId: string) => void
    onToggleSessionPin: (workspaceId: string, sessionId: string) => void
    /** The session menu's Hide / Show again for this session (6781dcc3). */
    sessionHideItem?: (session: TerminalSession) => SessionHideItem
    onShowHiddenSessions?: (sessionIds: string[]) => void
    onShowClosedHere: (id: string) => void
    /** Sets a session's role and/or tags (decision 0015); resolves false when refused. */
    onSetSessionLabels: (sessionId: string, change: { role?: SessionWorkRole | null; tags?: string[] }) => Promise<boolean>
    folders: WorkspaceFolder[]
    onCreateFolder: (name: string) => void
    onRenameFolder: (folderId: string, newName: string) => void
    onRemoveFolder: (folderId: string) => void
    onToggleFolderExpanded: (folderId: string) => void
    onSetFoldersExpanded: (folderIds: string[], expanded: boolean) => void
    onMoveWorkspaceToFolder: (workspaceId: string, folderId: string | null) => void
    onReorderFolders: (folders: WorkspaceFolder[]) => void
    width: number
    setWidth: (width: number) => void
    onClose: () => void
    fontSize?: number  // Sidebar font size for workspace/session names
    showSessionCount?: boolean  // Show session count next to workspace names
    showWorktrees?: boolean  // Show worktree workspaces and their menu entries
    showPlayground?: boolean  // Show the Playground section below the workspace list
    /** The Bots section above the Playground (decision 0027). Off: no section, and a bot's home is an ordinary workspace. */
    showBots?: boolean
    showAsleepBots?: boolean
    /** Bots taken off the section (Remove from Sidebar). */
    hiddenBots?: readonly string[]
    onHideBots?: (names: string[], hide: boolean) => Promise<string | null>
    /** Offer the Tree layout in All sessions (Settings). Off: the list only, and no List/Tree switch. */
    showSessionTree?: boolean
    /** Opens sessions by id — one as a sidebar click would, several side by side (App.showSessions). */
    onShowSessions?: (sessionIds: string[]) => void
    onResumeConversationPrepared?: (sessionId: string) => void
    /** Session relations (who opened whom), for the Tree layout. */
    sessionRelations?: SessionRelation[]
    // Split view props
    splitLayout?: SplitTerminalLayout | null
    onDragStartSession?: (sessionId: string) => void
    onDragEndSession?: () => void
    /** The inbox bell (App builds it: it needs the session navigation and link settings). Drawn first in the header. */
    inboxSlot?: React.ReactNode
    /** pinned to the bottom (the phone connection badge while it is on) */
    footerSlot?: React.ReactNode
    /** Folders of the All sessions view (useSessionFolders). */
    sessionFolders?: SessionFolder[]
    sessionFolderActions?: SessionFolderActions
}

/**
 * 사이드바 컴포넌트
 * 워크스페이스와 터미널 세션 관리 UI 제공
 *
 * 리팩토링 포인트:
 * - 820줄에서 200줄 이하로 축소
 * - 커스텀 훅으로 상태 관리 분리 (useWorkspaceBranches, useTemplates)
 * - 재사용 가능한 컴포넌트로 분리 (WorkspaceItem, ContextMenus, Modals)
 */
export function Sidebar({
    workspaces,
    onSelect,
    onAddWorkspace,
    onRemoveWorkspace,
    onAddSession,
    onAddWorktreeWorkspace,
    onRemoveSession,
    onCreatePlayground,
    activeSessionId,
    viewedSessionId,
    sessionStatuses,
    hooksSettings,
    terminalPreview,
    onOpenInEditor,
    onReloadWorktrees,
    onOpenSettings,
    settingsOpen,
    onRenameSession,
    renameRequest,
    onRenameRequestHandled,
    onReorderSessions: onReorderSessionsProp,
    onReorderWorkspaces,
    onTogglePin,
    onToggleSessionPin,
    sessionHideItem,
    onShowHiddenSessions,
    onShowClosedHere,
    onSetSessionLabels,
    folders,
    onCreateFolder,
    onRenameFolder,
    onRemoveFolder,
    onToggleFolderExpanded,
    onSetFoldersExpanded,
    onMoveWorkspaceToFolder,
    onReorderFolders,
    width,
    setWidth,
    onClose,
    fontSize = 14,
    showSessionCount = false,
    showWorktrees = true,
    showPlayground = SHOW_PLAYGROUND_DEFAULT,
    showBots = SHOW_BOTS_DEFAULT,
    showAsleepBots = false,
    hiddenBots = NO_HIDDEN_BOTS,
    onHideBots,
    showSessionTree = true,
    onShowSessions,
    onResumeConversationPrepared,
    sessionRelations = [],
    splitLayout,
    onDragStartSession,
    onDragEndSession,
    inboxSlot,
    footerSlot,
    sessionFolders = [],
    sessionFolderActions
}: SidebarProps) {
    // 커스텀 훅으로 상태 관리
    const customTemplates = useTemplates(settingsOpen)
    const { branchNames, refreshBranchNames } = useWorkspaceBranches(workspaces)

    // UI 상태
    const [expanded, setExpanded] = useState<Set<string>>(new Set())
    const [menuOpen, setMenuOpen] = useState<{ x: number, y: number, workspaceId: string, workspacePath: string } | null>(null)
    const [worktreeMenuOpen, setWorktreeMenuOpen] = useState<{ x: number, y: number, workspace: Workspace } | null>(null)
    const [sessionMenuOpen, setSessionMenuOpen] = useState<{ x: number, y: number, workspaceId: string, sessionId: string } | null>(null)
    const [conversationSessionId, setConversationSessionId] = useState<string | null>(null)
    const [renamingSession, setRenamingSession] = useState<{ id: string; temporary: boolean } | null>(null)
    const renamingSessionId = renamingSession?.temporary ? null : renamingSession?.id ?? null
    const setRenamingSessionId = useCallback((id: string | null) => {
        setRenamingSession(id ? { id, temporary: false } : null)
    }, [])
    const [showPrompt, setShowPrompt] = useState<{ workspaceId: string } | null>(null)
    const [folderMenuOpen, setFolderMenuOpen] = useState<{ x: number, y: number, folderId: string } | null>(null)
    // The one "new folder" box serves both views: a workspace folder, or a session folder in All sessions.
    const [showFolderPrompt, setShowFolderPrompt] = useState<false | 'workspace' | 'session'>(false)
    const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null)
    const [searchOpen, setSearchOpen] = useState(false)
    const [searchQuery, setSearchQuery] = useState('')

    // "All sessions" swaps the workspace tree for one flat list of every session. Kept in
    // localStorage like the Playground height: a per-machine view choice, not workspace data.
    const [viewMode, setViewMode] = useState<SidebarViewMode>(readSavedViewMode)
    const [savedLayout, setSavedLayout] = useState<AllSessionsLayout>(readSavedAllSessionsLayout)
    // Turning the tree off in Settings shows the list but keeps the saved choice for when it comes back.
    const allSessionsLayout: AllSessionsLayout = showSessionTree ? savedLayout : 'list'
    const [recentIds, setRecentIds] = useState<string[]>([])
    // A click inside the list changes the active session; reordering the rows under the pointer
    // at that moment would move what the user is about to click next.
    const pointerInSessionListRef = useRef(false)

    // Newest-first ids from main. The active session is put in front here because the report of
    // "now viewing X" travels to main separately and may not have landed when this runs.
    const refreshRecentIds = useCallback(() => {
        window.api.getRecentSessions().then(ids => {
            setRecentIds(activeSessionId ? [activeSessionId, ...ids.filter(id => id !== activeSessionId)] : ids)
        }).catch(() => {})
    }, [activeSessionId])

    // The list is on screen only in the All view and while no search result list replaces it.
    // When it goes, the pointer goes with it: an unmounted list never gets its mouseleave.
    const allSessionListShown = viewMode === 'all' && !(searchOpen && searchQuery.trim().length > 0)
    useEffect(() => {
        if (!allSessionListShown) {
            pointerInSessionListRef.current = false
            return
        }
        // Cmd+[ / ] walks the rows as they stand (dc11b60f): the session it selected keeps its place.
        if (!pointerInSessionListRef.current && !isOrderHeldFor(activeSessionId ?? null)) refreshRecentIds()
    }, [allSessionListShown, refreshRecentIds, activeSessionId])

    const { anyExpanded, toggleCollapseAll } = useSidebarCollapseAll({
        workspaces,
        folders,
        expanded,
        setExpanded,
        onSetFoldersExpanded,
        showWorktrees
    })
    const { notice: copyNotice, copy } = useCopyWithNotice()
    const hint = useShortcutHint()
    const [noFolderExpanded, setNoFolderExpandedState] = useState(readSavedNoFolderExpanded)
    const setNoFolderExpanded = useCallback((expanded: boolean) => {
        setNoFolderExpandedState(expanded)
        try {
            localStorage.setItem(NO_FOLDER_EXPANDED_STORAGE_KEY, String(expanded))
        } catch {
            // the choice just does not outlive the window
        }
    }, [])
    // «No folder» is shown only next to session folders, so it counts only then.
    const anySessionFolderExpanded = sessionFolders.some(f => f.isExpanded) || (sessionFolders.length > 0 && noFolderExpanded)
    const setAllSessionFoldersExpanded = (expanded: boolean): void => {
        if (!sessionFolderActions) return
        void sessionFolderActions.setExpanded(sessionFolders.map(f => f.id), expanded)
        setNoFolderExpanded(expanded)
    }

    // A session row dragged onto another row relates the two (report 269168e4). Rows read the
    // dragged id from context, since dragover cannot read the drag's data.
    const [draggingSessionId, setDraggingSessionId] = useState<string | null>(null)
    const { text: dropNotice, show: showDropNotice } = useDropNotice()
    // A phone ended a session (f683eafe r2): its row just goes, so the sidebar says who did it — the same
    // line at the bottom a drop uses
    useEffect(() => window.api.onPhoneEndedSession(({ name, by, runsOn }) => showDropNotice(`${runsOn ? 'Closed' : 'Ended'} from phone (${by}): ${name}`)), [showDropNotice])
    // The list a dragged row scrolls when held near its top or bottom (0edb46cc): whichever view is shown.
    const sessionListScrollRef = useRef<HTMLDivElement | null>(null)
    useDragAutoScroll(draggingSessionId !== null, sessionListScrollRef)
    const allSessionsListRef = useCallback((element: HTMLDivElement | null) => {
        sessionListScrollRef.current = element
        setAllSessionsListElement(element)
    }, [])
    const sessionNameRef = useRef<(id: string) => string>(() => '')
    sessionNameRef.current = (id: string) => {
        for (const workspace of workspaces) {
            const found = workspace.sessions?.find(s => s.id === id)
            if (found) return found.name
        }
        return id.slice(0, 8)
    }
    // Read at drop time, so the context value does not change with every relation update.
    const treeRulesRef = useRef({
        makesLoop: (_parentId: string, _childId: string): boolean => false,
        inTheWay: (_parentId: string, _childId: string): SessionRelation[] => []
    })
    treeRulesRef.current = {
        makesLoop: (parentId, childId) => wouldMakeLoop(sessionRelations, parentId, childId, workspaces),
        inTheWay: (parentId, childId) => handParentsInTheWay(sessionRelations, parentId, childId, workspaces)
    }
    const sessionDrop = useMemo<SessionDropContextValue>(() => ({
        draggingId: draggingSessionId,
        beginDrag: setDraggingSessionId,
        endDrag: () => setDraggingSessionId(null),
        onRelate: (targetId, draggedId) => {
            setDraggingSessionId(null)
            const dragged = sessionNameRef.current(draggedId)
            const target = sessionNameRef.current(targetId)
            // The dropped-on row becomes the parent (9fa825e7): a row cannot go under its own child.
            if (treeRulesRef.current.makesLoop(targetId, draggedId)) {
                showDropNotice(`Can't put ${dragged} under ${target}: ${target} is below it`)
                return
            }
            // Already its parent once, but dragged elsewhere since: the latest drop wins, so the
            // hand-added pairs holding it there go (a later drag there brings them back).
            const inTheWay = treeRulesRef.current.inTheWay(targetId, draggedId)
            if (inTheWay.length > 0) {
                Promise.all(inTheWay.map(relation => window.api.removeSessionRelation(relation.from, draggedId)))
                    .then(() => showDropNotice(`${dragged} is back under ${target}`))
                    .catch(() => showDropNotice('Could not move the session'))
                return
            }
            // The same call as the Related list's "Add by hand": a pair removed there comes back.
            window.api.addSessionRelation(targetId, draggedId).then(added => {
                showDropNotice(added ? `${dragged} is now under ${target}` : `Already related: ${dragged} ↔ ${target}`)
            }).catch(() => showDropNotice('Could not relate the sessions'))
        }
    }), [draggingSessionId, showDropNotice])
    // A drag that ends outside every row (or is cancelled) still has to clear the dragged id. A drop on
    // a session folder moves the row to another list, so its own dragend never comes: end the split
    // view's drag too, or its drop zone stays over the terminals until the mouse moves.
    useEffect(() => {
        if (!draggingSessionId) return
        const clear = (): void => {
            setDraggingSessionId(null)
            onDragEndSession?.()
        }
        // Bubble phase: a row's own drop handler runs first and still sees the id.
        window.addEventListener('dragend', clear)
        window.addEventListener('drop', clear)
        return () => {
            window.removeEventListener('dragend', clear)
            window.removeEventListener('drop', clear)
        }
    }, [draggingSessionId, onDragEndSession])

    // Resizing logic (horizontal - sidebar width)
    const isResizing = useRef(false)
    const sidebarRef = useRef<HTMLDivElement>(null)

    // Track previous workspace IDs for detecting new additions
    const prevWorkspaceIdsRef = useRef<Set<string>>(new Set())

    // Track workspace drag state to prevent toggle on drag
    const isDraggingWorkspaceRef = useRef(false)
    // Same purpose for folders: the header's click toggles expand, and a drag ends with a click
    const isDraggingFolderRef = useRef(false)

    // Vertical resizing logic (Playground section height)
    const [playgroundHeight, setPlaygroundHeight] = useState(() => {
        // Load saved height from localStorage, default to 200px
        const saved = localStorage.getItem('sidebar-playground-height')
        return saved ? parseInt(saved, 10) : 200
    })
    const isResizingVertical = useRef(false)
    const sidebarContainerRef = useRef<HTMLDivElement>(null)

    const startResizing = useCallback(() => {
        isResizing.current = true
        document.body.style.cursor = 'col-resize'
        document.body.style.userSelect = 'none' // Prevent text selection while resizing
    }, [])

    const stopResizing = useCallback(() => {
        isResizing.current = false
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
    }, [])

    const resize = useCallback(
        (mouseMoveEvent: MouseEvent) => {
            if (isResizing.current) {
                const newWidth = mouseMoveEvent.clientX
                if (newWidth >= 50 && newWidth <= 480) { // Min 50px, Max 480px
                    setWidth(newWidth)
                }
            }
        },
        [setWidth]
    )

    // Vertical resize functions for Playground section
    const startResizingVertical = useCallback(() => {
        isResizingVertical.current = true
        document.body.style.cursor = 'row-resize'
        document.body.style.userSelect = 'none'
    }, [])

    const stopResizingVertical = useCallback(() => {
        if (isResizingVertical.current) {
            isResizingVertical.current = false
            document.body.style.cursor = ''
            document.body.style.userSelect = ''
            // Save to localStorage when resize ends
            localStorage.setItem('sidebar-playground-height', playgroundHeight.toString())
        }
    }, [playgroundHeight])

    const resizeVertical = useCallback(
        (mouseMoveEvent: MouseEvent) => {
            if (isResizingVertical.current && sidebarContainerRef.current) {
                const containerRect = sidebarContainerRef.current.getBoundingClientRect()
                // Calculate height from bottom of container to mouse position
                const newHeight = containerRect.bottom - mouseMoveEvent.clientY
                // Min 100px, Max 60% of container height
                const maxHeight = containerRect.height * 0.6
                if (newHeight >= 100 && newHeight <= maxHeight) {
                    setPlaygroundHeight(newHeight)
                }
            }
        },
        []
    )

    useEffect(() => {
        window.addEventListener('mousemove', resize)
        window.addEventListener('mouseup', stopResizing)
        return () => {
            window.removeEventListener('mousemove', resize)
            window.removeEventListener('mouseup', stopResizing)
        }
    }, [resize, stopResizing])

    useEffect(() => {
        window.addEventListener('mousemove', resizeVertical)
        window.addEventListener('mouseup', stopResizingVertical)
        return () => {
            window.removeEventListener('mousemove', resizeVertical)
            window.removeEventListener('mouseup', stopResizingVertical)
        }
    }, [resizeVertical, stopResizingVertical])

    // ⌘⇧S (5dec4dad): open the search, or put the cursor back in it when it is already open. A request made while
    // the sidebar was closed is waiting for this mount.
    const [searchFocusTick, setSearchFocusTick] = useState(0)
    useEffect(() => {
        const handle = (): void => {
            if (!takeSidebarSearchRequest()) return
            setSearchOpen(true)
            setSearchFocusTick(tick => tick + 1)
        }
        handle()
        window.addEventListener(SIDEBAR_SEARCH_REQUEST_EVENT, handle)
        return () => window.removeEventListener(SIDEBAR_SEARCH_REQUEST_EVENT, handle)
    }, [])

    const isSearching = searchOpen && searchQuery.trim().length > 0
    const starredView = useStarredView({ workspaces, viewedSessionId, onSelect })
    const startSessionRename = useCallback((sessionId: string, reveal: boolean) => {
        const id = CSS.escape(sessionId)
        const row = Array.from(sidebarRef.current?.querySelectorAll(`[data-session-item="${id}"], [data-thread-nav="${id}"]`) ?? []).find(onScreen)
        row?.scrollIntoView({ block: 'nearest' })
        setRenamingSession({ id: sessionId, temporary: reveal && (!row || (starredView.open && !isSearching)) })
    }, [starredView.open, isSearching])

    useLayoutEffect(() => {
        if (!renameRequest) return
        startSessionRename(renameRequest.sessionId, renameRequest.reveal)
        onRenameRequestHandled?.(renameRequest)
    }, [renameRequest, onRenameRequestHandled, startSessionRename])

    // Helper functions for native dialogs with app logo
    const showAlert = useCallback(async (title: string, message: string, type: 'info' | 'warning' | 'error' = 'info') => {
        await window.api.showMessageBox({ type, title, message, buttons: ['OK'] })
    }, [])

    const showConfirm = useCallback(async (title: string, message: string): Promise<boolean> => {
        const result = await window.api.showMessageBox({
            type: 'question',
            title,
            message,
            buttons: ['Cancel', 'OK']
        })
        return result.response === 1
    }, [])

    // 새로 추가된 워크스페이스만 자동 펼치기
    useEffect(() => {
        const currentIds = new Set(workspaces.map(w => w.id))
        const prevIds = prevWorkspaceIdsRef.current

        // Find newly added workspaces
        const newIds = [...currentIds].filter(id => !prevIds.has(id))

        if (newIds.length > 0) {
            setExpanded(prev => {
                const next = new Set(prev)
                newIds.forEach(id => next.add(id))
                return next
            })
        }

        // Clean up deleted workspace IDs from expanded set
        setExpanded(prev => {
            const next = new Set([...prev].filter(id => currentIds.has(id)))
            // Only update if something was removed
            if (next.size !== prev.size) {
                return next
            }
            return prev
        })

        prevWorkspaceIdsRef.current = currentIds
    }, [workspaces])

    const branchMenu = useBranchMenu({
        onBranchesRead: refreshBranchNames,
        onCheckoutFailed: () => void showAlert('Checkout Failed', 'Failed to checkout branch. Make sure you have no uncommitted changes.', 'error')
    })
    const closeBranchMenu = branchMenu.close

    // 메뉴 외부 클릭 시 닫기
    useEffect(() => {
        const handleClick = () => {
            setMenuOpen(null)
            closeBranchMenu()
            setWorktreeMenuOpen(null)
            setSessionMenuOpen(null)
            setFolderMenuOpen(null)
        }
        window.addEventListener('click', handleClick)
        return () => window.removeEventListener('click', handleClick)
    }, [closeBranchMenu])

    const toggleExpand = (id: string) => {
        // Ignore toggle if workspace is being dragged
        if (isDraggingWorkspaceRef.current) return

        setExpanded(prev => {
            const next = new Set(prev)
            next.has(id) ? next.delete(id) : next.add(id)
            return next
        })
    }

    const handleContextMenu = (e: React.MouseEvent, workspaceId: string) => {
        e.preventDefault()
        e.stopPropagation()

        const workspace = workspaces.find(w => w.id === workspaceId)
        if (!workspace) return

        // Worktree workspace인 경우 별도 메뉴
        if (workspace.parentWorkspaceId) {
            setWorktreeMenuOpen({ x: e.clientX, y: e.clientY, workspace })
        } else {
            setMenuOpen({ x: e.clientX, y: e.clientY, workspaceId, workspacePath: workspace.path })
        }
    }

    const handleSessionContextMenu = (e: React.MouseEvent, workspaceId: string, sessionId: string) => {
        e.preventDefault()
        e.stopPropagation()
        setSessionMenuOpen({ x: e.clientX, y: e.clientY, workspaceId, sessionId })
    }

    const handleBranchClick = (e: React.MouseEvent, workspace: Workspace) => {
        e.preventDefault()
        e.stopPropagation()

        branchMenu.openAt(e.clientX, e.clientY, workspace)
    }

    const reloadWorktrees = async (parentId: string | undefined) => {
        const parent = workspaces.find(w => w.id === parentId)
        if (!parent) return showAlert('Reload Failed', 'Parent workspace not found.', 'error')
        try {
            await onReloadWorktrees(parent.path)
        } catch (err) {
            await showAlert('Reload Failed', err instanceof Error ? err.message : 'Failed to reload worktrees.', 'error')
        }
    }

    // Local Git handlers
    const handleMergeToMain = async () => {
        if (!worktreeMenuOpen) return

        const parentWorkspace = workspaces.find(w => w.id === worktreeMenuOpen.workspace.parentWorkspaceId)
        if (!parentWorkspace) {
            await showAlert('Error', 'Parent workspace not found.', 'error')
            return
        }

        // Get the base branch (the branch we branched from), fallback to 'main'
        const baseBranch = worktreeMenuOpen.workspace.baseBranch || 'main'

        console.log('[handleMergeToMain] ========== START ==========')
        console.log('[handleMergeToMain] Worktree:', worktreeMenuOpen.workspace.name)
        console.log('[handleMergeToMain] Worktree path:', worktreeMenuOpen.workspace.path)
        console.log('[handleMergeToMain] Worktree branch:', worktreeMenuOpen.workspace.branchName)
        console.log('[handleMergeToMain] Base branch:', baseBranch)
        console.log('[handleMergeToMain] Parent workspace:', parentWorkspace.name)
        console.log('[handleMergeToMain] Parent path:', parentWorkspace.path)

        const result = await window.api.showMessageBox({
            type: 'question',
            title: 'Merge Worktree',
            message: `Merge "${worktreeMenuOpen.workspace.branchName}" into "${baseBranch}"?\n\nThis will checkout "${baseBranch}" in the parent workspace and merge your changes.`,
            buttons: ['Cancel', 'Merge']
        })

        // response: 0 = Cancel, 1 = Merge
        if (result.response !== 1) return

        try {
            // First, checkout the base branch in parent workspace
            console.log('[handleMergeToMain] Checking out base branch:', baseBranch)
            await window.api.gitCheckout(parentWorkspace.path, baseBranch)
            refreshBranchNames()

            console.log('[handleMergeToMain] Calling gitMerge...')
            console.log('[handleMergeToMain] - path:', parentWorkspace.path)
            console.log('[handleMergeToMain] - branch:', worktreeMenuOpen.workspace.branchName)

            const mergeResult = await window.api.gitMerge(parentWorkspace.path, worktreeMenuOpen.workspace.branchName!)

            console.log('[handleMergeToMain] gitMerge result:', JSON.stringify(mergeResult, null, 2))

            if (mergeResult.success) {
                console.log('[handleMergeToMain] Merge SUCCESS')
                // Check if already up to date (no actual changes)
                if (mergeResult.data?.alreadyUpToDate) {
                    await showAlert('Already Up to Date', 'The branch has no new commits to merge.')
                } else {
                    await showAlert('Merge Completed', 'Merge completed successfully!')
                }
            } else {
                console.log('[handleMergeToMain] Merge FAILED')
                console.log('[handleMergeToMain] Error:', mergeResult.error)
                console.log('[handleMergeToMain] Conflicts:', mergeResult.data?.conflicts)

                if (mergeResult.data?.conflicts && mergeResult.data.conflicts.length > 0) {
                    // Ask user if they want to open editor to resolve conflicts
                    const openEditor = await showConfirm(
                        'Merge Conflict',
                        `Merge conflict occurred:\n${mergeResult.data.conflicts.join('\n')}\n\nWould you like to open the editor to resolve conflicts?`
                    )
                    if (openEditor) {
                        onOpenInEditor(parentWorkspace.path)
                    }
                } else {
                    await showAlert('Merge Failed', `Merge failed: ${mergeResult.error}`, 'error')
                }
            }
        } catch (err: any) {
            console.error('[handleMergeToMain] Exception:', err)
            await showAlert('Merge Failed', `Merge failed: ${err.message}`, 'error')
        }
        console.log('[handleMergeToMain] ========== END ==========')
    }

    const handlePullFromMain = async () => {
        if (!worktreeMenuOpen) return

        const parentWorkspace = workspaces.find(w => w.id === worktreeMenuOpen.workspace.parentWorkspaceId)
        if (!parentWorkspace) {
            await showAlert('Error', 'Parent workspace not found.', 'error')
            return
        }

        let mainBranch: string
        try {
            mainBranch = (await window.api.gitAskCurrentBranch(parentWorkspace.path)) || 'main'
        } catch {
            await showAlert('Pull Failed', `Could not read which branch "${parentWorkspace.name}" is on. Nothing was merged.`, 'error')
            return
        }

        console.log('[handlePullFromMain] ========== START ==========')
        console.log('[handlePullFromMain] Worktree:', worktreeMenuOpen.workspace.name)
        console.log('[handlePullFromMain] Worktree path:', worktreeMenuOpen.workspace.path)
        console.log('[handlePullFromMain] Worktree branch:', worktreeMenuOpen.workspace.branchName)
        console.log('[handlePullFromMain] Main branch to pull:', mainBranch)

        const confirmed = await showConfirm(
            'Pull from Main',
            `Pull changes from "${mainBranch}" into "${worktreeMenuOpen.workspace.branchName}"?`
        )
        if (!confirmed) return

        try {
            console.log('[handlePullFromMain] Calling gitMerge...')
            console.log('[handlePullFromMain] - path:', worktreeMenuOpen.workspace.path)
            console.log('[handlePullFromMain] - branch:', mainBranch)

            const mergeResult = await window.api.gitMerge(worktreeMenuOpen.workspace.path, mainBranch)

            console.log('[handlePullFromMain] gitMerge result:', JSON.stringify(mergeResult, null, 2))

            if (mergeResult.success) {
                console.log('[handlePullFromMain] Pull SUCCESS')
                // Check if already up to date (no actual changes)
                if (mergeResult.data?.alreadyUpToDate) {
                    await showAlert('Already Up to Date', 'No new changes from main branch.')
                } else {
                    await showAlert('Pull Completed', 'Successfully pulled changes from main!')
                }
            } else {
                console.log('[handlePullFromMain] Pull FAILED')
                console.log('[handlePullFromMain] Error:', mergeResult.error)
                console.log('[handlePullFromMain] Conflicts:', mergeResult.data?.conflicts)

                if (mergeResult.data?.conflicts && mergeResult.data.conflicts.length > 0) {
                    // Ask user if they want to open editor to resolve conflicts
                    const openEditor = await showConfirm(
                        'Merge Conflict',
                        `Merge conflict occurred:\n${mergeResult.data.conflicts.join('\n')}\n\nWould you like to open the editor to resolve conflicts?`
                    )
                    if (openEditor) {
                        onOpenInEditor(worktreeMenuOpen.workspace.path)
                    }
                } else {
                    await showAlert('Merge Failed', `Merge failed: ${mergeResult.error}`, 'error')
                }
            }
        } catch (err: any) {
            console.error('[handlePullFromMain] Exception:', err)
            await showAlert('Merge Failed', `Merge failed: ${err.message}`, 'error')
        }
        console.log('[handlePullFromMain] ========== END ==========')
    }

    const handleRenameSubmit = (workspaceId: string, sessionId: string, newName: string) => {
        onRenameSession(workspaceId, sessionId, newName)
        setRenamingSessionId(null)
    }

    const handleTogglePin = (workspaceId: string) => {
        onTogglePin(workspaceId)
    }

    // Reply threads are not listed as sessions (1b965ad1): they live under their reply, in the thread
    // pane and in the Threads list. Nor are Autocron's background sessions, until a person opens one
    // (TerminalSession.hidden). Search still finds both, and the one on screen keeps its row.
    const threadIds = useMemo(() => unlistedSessionIds(sessionRelations, workspaces), [sessionRelations, workspaces])
    const onScreenKey = [activeSessionId ?? '', ...(splitLayout?.sessionIds ?? [])].join('\n')
    const onScreenIds = useMemo(() => onScreenKey.split('\n').filter(Boolean), [onScreenKey])
    // The bots of other Macs (decision 0027, 2026-12-19) are read by the same rule as this Mac's (below); their sessions,
    // shown here by slice 3b, are drawn among the folders in the Bots section only — All sessions keeps their rows.
    const remoteBotSessions = useRemoteBotSessionIds()
    const foldersDrawBotsOnly = showBots && viewMode === 'folders'
    const listedWorkspaces = useMemo(() => {
        const listed = withoutThreadSessions(workspaces, threadIds, onScreenKey.split('\n'))
        if (!foldersDrawBotsOnly || remoteBotSessions.size === 0) return listed
        return listed.map((w) => (w.sessions.some((s) => remoteBotOfSession(remoteBotSessions, s)) ? { ...w, sessions: w.sessions.filter((s) => !remoteBotOfSession(remoteBotSessions, s)) } : w))
    }, [workspaces, threadIds, onScreenKey, foldersDrawBotsOnly, remoteBotSessions])
    const hiddenGroups = useMemo(() => hiddenSessionGroups(sessionsInSidebarOrder(workspaces, folders, true, true)), [workspaces, folders])
    // A drag in a workspace's list orders only the rows shown; the hidden threads keep their place at
    // the end, or the saved order (main keeps exactly the ids it is given) would drop them.
    const onReorderSessions = useCallback((workspaceId: string, ordered: TerminalSession[]) => {
        const named = new Set(ordered.map(session => session.id))
        const rest = (workspaces.find(w => w.id === workspaceId)?.sessions ?? []).filter(session => !named.has(session.id))
        onReorderSessionsProp(workspaceId, [...ordered, ...rest])
    }, [workspaces, onReorderSessionsProp])

    // The Bots section (decision 0027): in both views, under the list. A bot's home (and its worktrees) is drawn there
    // only among the folders, and nowhere with the section off — like the Playground; All sessions keeps listing a bot's
    // sessions as rows, the one place their session menu is. Read while the folders, the section, a search or a
    // session's menu (Go to Folder) are up.
    const botsSectionOn = showBots
    const { bots, root: botsRoot, reload: reloadBots } = useBots(viewMode === 'folders' || botsSectionOn || searchOpen || sessionMenuOpen !== null)
    const remoteBotHosts = useRemoteBots(botsSectionOn)
    const botHomes = useMemo(() => (bots ? botHomePaths(bots, workspaces) : NO_BOT_HOMES), [bots, workspaces])
    const notBotHome = (w: Workspace): boolean => !isBotHomeWorkspace(w, botHomes)
    // A drag orders the rows shown; a bot's home keeps its place among them, or the saved order would send it to the end.
    const onReorderShownWorkspaces = (shown: Workspace[]): void => {
        const unfoldered = listedWorkspaces.filter(w => !w.isPlayground && !w.parentWorkspaceId && !w.isHome && !w.isPinned && !w.folderId)
        onReorderWorkspaces(withKeptInPlace(unfoldered, shown, w => !notBotHome(w)))
    }

    // 홈, 일반 워크스페이스, Playground 분리
    const homeWorkspace = listedWorkspaces.find(w => w.isHome)
    const pinnedWorkspaces = listedWorkspaces.filter(w => !w.isPlayground && !w.parentWorkspaceId && !w.isHome && w.isPinned && notBotHome(w))
    const regularWorkspaces = listedWorkspaces.filter(w => !w.isPlayground && !w.parentWorkspaceId && !w.isHome && !w.isPinned && !w.folderId && notBotHome(w))
    const playgroundWorkspaces = listedWorkspaces.filter(w => w.isPlayground)

    // While searching, the grouped list (pinned / folders / drag-reorderable rows) is
    // replaced by a flat result list. Reorder groups must see the whole list: the
    // reorder handlers save the order they are given, so a filtered one would drop rows.
    const searchResults = isSearching
        ? findMatchingProjects(workspaces, folders, searchQuery, showWorktrees).filter(w => !inBotHome(w, workspaces, botHomes))
        : []

    const allSessionEntries = sessionsInSidebarOrder(listedWorkspaces, folders, showWorktrees, showPlayground)
    // The role/tag filter (decision 0015) narrows only what All sessions shows; selection, counts in
    // the folder view and ⌘[ ] keep every session.
    const labelFilter = useSessionLabelFilter()
    const knownTags = useMemo(() => tagsInUse(workspaces.flatMap(w => w.sessions)), [workspaces])
    // a reply thread opens with role work (fb-1204 a71d6af7) but the lists leave it out: it alone does not bring the button —
    // not while one is on screen either (the lists keep it then: the button would come and go)
    const anyLabels = knownTags.length > 0 || workspaces.some(w => w.sessions.some(s => s.role && !threadIds.has(s.id)))
    const labelledSessionEntries = labelFilter.active
        ? allSessionEntries.filter(entry => matchesSessionLabels(entry.session, labelFilter.filter))
        : allSessionEntries
    // The status summary (agent visualisation ②) counts what the list shows and filters it to one state. Like the
    // label filter it narrows All sessions only; it lets go when the summary is gone (view, setting, dots off).
    const [statusFilter, setStatusFilter] = useState<StatusFilter | null>(null)
    const statusOptions = useScreenStatusOptions()
    const dotsOn = useScreenStatusCounts(NO_SESSIONS).enabled
    const labelledIdsKey = labelledSessionEntries.map(entry => entry.session.id).join('\n')
    const labelledIds = useMemo(() => (labelledIdsKey ? labelledIdsKey.split('\n') : []), [labelledIdsKey])
    const statusIds = useSessionIdsInState(statusFilter, labelledIds)
    const shownSessionEntries = statusIds
        ? labelledSessionEntries.filter(entry => statusIds.has(entry.session.id))
        : labelledSessionEntries
    // Another Mac's sessions this Mac has only list rows for (decision 0030). The role/tag filter reads them too; a status
    // filter leaves them out, as its counts do: it asks what needs a look here.
    const otherHosts = useHostCatalogHosts()
    const leads = useMemo(() => {
        if (!botsSectionOn) return []
        const entries = sessionsInSidebarOrder(workspaces, folders, showWorktrees, showPlayground)
            .filter(({ session }) => !threadIds.has(session.id))
        if (!entries.some(({ session }) => session.role === 'lead' && !session.bot)) return []
        const forest = mergedForest(sessionRelations, orderForAllSessions(entries, []), otherHosts)
        return sidebarLeads(entries, threadIds, forest, session => !!remoteBotOfSession(remoteBotSessions, session))
    }, [botsSectionOn, workspaces, folders, showWorktrees, showPlayground, threadIds, sessionRelations, otherHosts, remoteBotSessions])
    const hostsWithRows = (keeps: (row: HostCatalogRow) => boolean) =>
        otherHosts.map(host => ({ ...host, rows: host.rows.filter(keeps) })).filter(host => host.rows.length > 0)
    const listedHosts = useMemo(
        () => statusIds
            ? []
            : labelFilter.active
                ? hostsWithRows(row => matchesSessionLabels({ role: isSessionWorkRole(row.role) ? row.role : undefined, tags: row.tags }, labelFilter.filter))
                : otherHosts,
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [otherHosts, statusIds, labelFilter.active, labelFilter.filter]
    )
    const foundHosts = isSearching ? hostsWithRows(row => findMatchingSessions([{ session: row }], searchQuery).length > 0) : []
    // All sessions' "New session" (c63a93c0) offers the projects the sidebar shows, in its order.
    const [newSessionOpen, setNewSessionOpen] = useState(false)
    // Opened from a session folder's right-click menu: the new session is filed there (b9038a0e).
    const [newSessionFolderId, setNewSessionFolderId] = useState<string | null>(null)
    const closeNewSession = useCallback(() => setNewSessionOpen(false), [])
    const newSessionFolderName = newSessionFolderId ? sessionFolders.find(f => f.id === newSessionFolderId)?.name : undefined
    const newSessionWorkspaces = sidebarWorkspaceOrder(workspaces, folders, showWorktrees, showPlayground)
    // One sessionTreeFor per root: kept between the renders status updates cause. No recently viewed
    // order here: the tree stays put while the user clicks through it (d44191ed) — pinned roots
    // first, then sidebar order.
    const sessionForest = useMemo(
        () => allSessionsLayout === 'tree'
            ? mergedForest(sessionRelations, orderForAllSessions(
                sessionsInSidebarOrder(listedWorkspaces, folders, showWorktrees, showPlayground)
                    .filter(entry => !labelFilter.active || matchesSessionLabels(entry.session, labelFilter.filter))
                    .filter(entry => !statusIds || statusIds.has(entry.session.id)),
                []
            ), listedHosts)
            : null,
        [allSessionsLayout, sessionRelations, listedWorkspaces, folders, showWorktrees, showPlayground, labelFilter.active, labelFilter.filter, statusIds, listedHosts]
    )
    const sessionResults = isSearching ? findMatchingSessions(sessionsInSidebarOrder(workspaces, folders, showWorktrees, showPlayground), searchQuery) : []
    const isAllSessionsView = viewMode === 'all'
    // Rows picked with their check boxes in All sessions (0d1e3d34). Closed sessions drop out.
    // A row a filter hides stays picked — it comes back when the filter lets go — but Copy IDs and Side by side
    // act only on what is on screen, and the bar says how many are hidden (the Related filter's rule, T137 r2).
    const allSessionIdsKey = allSessionEntries.map(entry => entry.session.id).join('\n')
    const existingSessionIds = useMemo(() => new Set(allSessionIdsKey.split('\n')), [allSessionIdsKey])
    const sessionIdsKey = shownSessionEntries.map(entry => entry.session.id).join('\n')
    const shownSessionIds = useMemo(() => new Set(sessionIdsKey.split('\n')), [sessionIdsKey])
    const { selected: pickedSessionIds, selection: sessionSelection, clear: clearSessionSelection } = useSessionSelection(existingSessionIds)
    const selectedSessionIds = useMemo(() => pickedSessionIds.filter(id => shownSessionIds.has(id)), [pickedSessionIds, shownSessionIds])
    const hiddenPickCount = pickedSessionIds.length - selectedSessionIds.length
    // The bar lives in All sessions; leaving the view drops the pick rather than hiding it.
    useEffect(() => {
        if (!isAllSessionsView) {
            clearSessionSelection()
            setNewSessionOpen(false)
        }
    }, [isAllSessionsView, clearSessionSelection])

    const saveViewMode = (next: SidebarViewMode) => {
        setViewMode(next)
        try {
            localStorage.setItem(VIEW_MODE_STORAGE_KEY, next)
        } catch { /* storage blocked: the choice just won't survive a restart */ }
    }

    // All sessions › Threads (its own icon beside List / Tree): every thread in the app.
    const threadsView = useThreadsView({ inAllSessions: isAllSessionsView, workspaces, viewedSessionId, onSelect })
    const statusSummaryShown = isAllSessionsView && !threadsView.threadsOpen && !starredView.open && !isSearching && dotsOn && statusOptions.statusSummary
    // ...and when nothing is left in its state (the last waiting session got its answer, the done one was opened):
    // an empty list with only «Clear filter» would hide every session for no reason (②).
    const statusFilterEmpty = statusIds !== null && statusIds.size === 0
    useEffect(() => {
        if (!statusSummaryShown || (statusFilter === 'done' && !statusOptions.markUnseenDone) || statusFilterEmpty) setStatusFilter(null)
    }, [statusSummaryShown, statusFilter, statusOptions.markUnseenDone, statusFilterEmpty])
    // ⌘R while the Threads list is shown names a row there; a session with no row is left alone — else
    // its sidebar row would open in rename mode later, unasked
    useEffect(() => {
        if (!renamingSessionId || isSearching) return
        if (starredView.open || (isAllSessionsView && threadsView.threadsOpen && !threadsView.threads.some((thread) => thread.childId === renamingSessionId))) {
            setRenamingSessionId(null)
        }
    }, [isSearching, isAllSessionsView, threadsView.threadsOpen, threadsView.threads, starredView.open, renamingSessionId, setRenamingSessionId])
    // Only reaches here from a focused check box or button in the All sessions list or its toolbar;
    // Esc typed in a terminal never bubbles through the sidebar. Esc in a rename box cancels the
    // rename and must leave the pick alone.
    const clearSelectionOnEscape = (e: React.KeyboardEvent<HTMLDivElement>): void => {
        const target = e.target as HTMLElement
        const typing = target instanceof HTMLTextAreaElement
            || (target instanceof HTMLInputElement && target.type !== 'checkbox')
        if (e.key !== 'Escape' || typing) return
        // the pick first, then the status summary's filter
        if (pickedSessionIds.length > 0) {
            clearSessionSelection()
            // The check box that held the keyboard goes away with the pick (QA 12-03 ecaa40b5): without a place to
            // keep it, focus drops to <body> and the next Esc never reaches the status filter below.
            if (target instanceof HTMLInputElement) sessionListScrollRef.current?.focus({ preventScroll: true })
        } else if (statusFilter) setStatusFilter(null)
    }

    // View ▾ (view-filter-1127): Folders is the view mode; List and Tree are All sessions in that layout.
    // The keys stay the ones the header toggle and the List / Tree buttons wrote, so saved choices open as before.
    const currentView: SidebarView = isAllSessionsView ? allSessionsLayout : 'folders'
    const chooseView = (next: SidebarView) => {
        starredView.setOpen(false)
        if (next === 'folders') {
            saveViewMode('folders')
            return
        }
        // Picking List or Tree while Threads is on goes back to the session list in that layout.
        threadsView.setThreadsOpen(false)
        saveViewMode('all')
        setSavedLayout(next)
        try {
            localStorage.setItem(ALL_SESSIONS_LAYOUT_STORAGE_KEY, next)
        } catch { /* storage blocked: the choice just won't survive a restart */ }
    }

    const closeSearch = () => {
        setSearchOpen(false)
        setSearchQuery('')
    }

    // ⌘1–⌘3 (fb-1205 f23569f9): the view asked for, from the keyboard. Search results cover every view, so the search
    // closes — the key asked to see that view. A request made while the sidebar was closed is waiting for this mount.
    const chooseViewRef = useRef(chooseView)
    chooseViewRef.current = (next: SidebarView) => {
        closeSearch()
        chooseView(next)
    }
    useEffect(() => {
        const handle = (): void => {
            const view = takeSidebarViewRequest()
            if (view) chooseViewRef.current(view)
        }
        handle()
        window.addEventListener(SIDEBAR_VIEW_REQUEST_EVENT, handle)
        return () => window.removeEventListener(SIDEBAR_VIEW_REQUEST_EVENT, handle)
    }, [])

    // "Go to Folder" (14d866d3): the Folders view, opened down to the session's row, which then
    // scrolls into view and is marked for a moment. The session on screen does not change.
    const [revealSessionId, setRevealSessionId] = useState<string | null>(null)
    // A bot's own session is its row in the Bots section (decision 0027): Go to Folder brings that row into view.
    const [botOpenRequest, setBotOpenRequest] = useState<{ name: string } | null>(null)
    const clearBotOpenRequest = useCallback(() => setBotOpenRequest(null), [])
    const shownBotNames = showBots && bots ? bots.filter(bot => !hiddenBots.includes(bot.name)).map(bot => bot.name) : []
    const botPlaceOfWorkspace = (workspace: Workspace) => botPlaceOf(workspace, workspaces, bots ?? [], shownBotNames)
    // in a bot's home only the bot's own session is drawn (its row); the home's other sessions are in no folder
    const goToFolderShows = (workspace: Workspace | undefined, session: TerminalSession | undefined): boolean => {
        // another Mac's bot: its row, while the section draws it
        if (session && remoteBotOfSession(remoteBotSessions, session)) return showBots
        const place = workspace ? botPlaceOfWorkspace(workspace) : null
        return place === null || (place !== 'none' && session?.bot === place.bot)
    }
    const goToFolder = (workspaceId: string, sessionId: string) => {
        const workspace = workspaces.find(w => w.id === workspaceId)
        if (!workspace) return
        const session = workspace.sessions.find(s => s.id === sessionId)
        const remoteBot = session ? remoteBotOfSession(remoteBotSessions, session) : undefined
        if (remoteBot) {
            setBotOpenRequest({ name: remoteBotKey(remoteBot.hostId, remoteBot.name) })
            closeSearch()
            chooseView('folders')
            return
        }
        const botPlace = botPlaceOfWorkspace(workspace)
        if (botPlace === 'none') return
        if (botPlace) {
            setBotOpenRequest({ name: botPlace.bot })
            closeSearch()
            chooseView('folders')
            return
        }
        // A worktree is drawn under its parent, so the parent and the parent's folder open too.
        const parent = workspace.parentWorkspaceId ? workspaces.find(w => w.id === workspace.parentWorkspaceId) : undefined
        const folderId = (parent ?? workspace).folderId
        if (folderId && folders.some(f => f.id === folderId && !f.isExpanded)) onSetFoldersExpanded([folderId], true)
        // Add, never toggle: a workspace that is already open stays open.
        setExpanded(prev => new Set([...prev, workspace.id, ...(parent ? [parent.id] : [])]))
        closeSearch()
        chooseView('folders')
        setRevealSessionId(sessionId)
    }
    useEffect(() => {
        if (!revealSessionId) return
        // Left Folders before the mark faded: drop it, or coming back later would scroll to and mark
        // that old row unasked (review r2). goToFolder switches the view in the same render, so this
        // never drops a fresh one.
        if (viewMode !== 'folders') {
            setRevealSessionId(null)
            return
        }
        let frame = 0
        let tries = 0
        let row: HTMLElement | null = null
        let fade = 0
        // The row appears once the view switch and the opened folders have rendered; look for a few frames.
        const look = () => {
            row = document.querySelector<HTMLElement>(`[data-session-item="${CSS.escape(revealSessionId)}"]`)
            if (!row) {
                if (++tries < REVEAL_LOOK_FRAMES) frame = requestAnimationFrame(look)
                else setRevealSessionId(null)
                return
            }
            row.scrollIntoView({ block: 'nearest' })
            row.setAttribute('data-revealed', 'true')
            fade = window.setTimeout(() => {
                row?.removeAttribute('data-revealed')
                setRevealSessionId(null)
            }, REVEAL_MARK_MS)
        }
        frame = requestAnimationFrame(look)
        return () => {
            cancelAnimationFrame(frame)
            window.clearTimeout(fade)
            row?.removeAttribute('data-revealed')
        }
    }, [revealSessionId, viewMode])
    // «Go to Folder» from a Board card's or a Map pill's menu (fb-1203 6d9a9b3b): the same move as this menu's item.
    // Taken on mount too — the App opens a closed sidebar first, and the request waits for it (utils/goToFolderRequest).
    const goToFolderRef = useRef(goToFolder)
    goToFolderRef.current = goToFolder
    useEffect(() => {
        const handle = () => {
            const request = takeGoToFolderRequest()
            if (request) goToFolderRef.current(request.workspaceId, request.sessionId)
        }
        handle()
        window.addEventListener(GO_TO_FOLDER_REQUEST_EVENT, handle)
        return () => window.removeEventListener(GO_TO_FOLDER_REQUEST_EVENT, handle)
    }, [])

    const openTopSearchResult = () => {
        const top = searchResults[0]
        // Projects keep their place at the top; a name that only matches a session opens that session.
        if (!top && sessionResults[0]) {
            onSelect(sessionResults[0].workspace, sessionResults[0].session)
            return
        }
        if (!top) return
        if (top.sessions.length > 0) {
            onSelect(top, top.sessions[0])
        } else if (!expanded.has(top.id)) {
            toggleExpand(top.id)
        }
    }

    // The All sessions list is ordered by what the user looked at, so closing a session there
    // goes back to the one looked at before it rather than to its workspace neighbour.
    const closingLanding: SessionLanding = isAllSessionsView ? 'recent' : 'neighbor'
    const removeFromList = (workspaceId: string, sessionId: string, skipConfirm?: boolean) =>
        onRemoveSession(workspaceId, sessionId, skipConfirm, closingLanding)

    const sessionListProps = {
        activeSessionId,
        sessionStatuses,
        hooksSettings,
        terminalPreview,
        renamingSessionId,
        fontSize,
        splitLayout,
        onSelect,
        onRemoveSession: removeFromList,
        onRenameSession: handleRenameSubmit,
        onSessionContextMenu: handleSessionContextMenu,
        onRenameCancel: () => setRenamingSessionId(null),
        onDragStartSession,
        onDragEndSession
    }
    const allSessionsListProps = { ...sessionListProps, selection: onShowSessions ? sessionSelection : undefined }
    const temporaryRenameWorkspace = renamingSession?.temporary
        ? workspaces.find(workspace => workspace.sessions.some(session => session.id === renamingSession.id))
        : undefined
    const temporaryRenameSession = temporaryRenameWorkspace?.sessions.find(session => session.id === renamingSession?.id)
    const hiddenSessionsLine = onShowHiddenSessions && (
        <SidebarHiddenSessions
            groups={hiddenGroups}
            activeSessionId={activeSessionId}
            fontSize={fontSize}
            onSelect={onSelect}
            onShowAgain={onShowHiddenSessions}
            onSessionContextMenu={handleSessionContextMenu}
        />
    )

    return (
        <SessionDropContext.Provider value={sessionDrop}>
            {/* Context Menus */}
            {menuOpen && (() => {
                const workspace = workspaces.find(w => w.id === menuOpen.workspaceId)
                return (
                    <WorkspaceContextMenu
                        showWorktrees={showWorktrees}
                        x={menuOpen.x}
                        y={menuOpen.y}
                        workspaceId={menuOpen.workspaceId}
                        workspaceName={workspace?.name ?? ''}
                        workspacePath={menuOpen.workspacePath}
                        sessions={workspace?.sessions || []}
                        templates={customTemplates}
                        isPinned={workspace?.isPinned}
                        onTogglePin={() => {
                            handleTogglePin(menuOpen.workspaceId)
                            setMenuOpen(null)
                        }}
                        onAddSession={(type, template) => {
                            if (type === 'worktree') {
                                setShowPrompt({ workspaceId: menuOpen.workspaceId })
                            } else {
                                onAddSession(menuOpen.workspaceId, 'regular', undefined, template?.command, template?.name, template?.id)
                            }
                        }}
                        onTerminateAll={async () => {
                            if (!workspace) return

                            // Check if any session has running processes
                            const runningChecks = await Promise.all(
                                workspace.sessions.map(async s => ({
                                    id: s.id,
                                    running: await window.api.hasRunningProcess(s.id)
                                }))
                            )
                            const hasRunning = runningChecks.some(c => c.running)

                            const hidden = workspace.sessions.some(s => s.putAway && !s.remote?.hostOwned && !s.fromOtherMac)

                            if (hasRunning || hidden) {
                                const { title, message } = withClosedHereHint(terminateAllPrompt(workspace.sessions.map(withHostAway), hasRunning), workspace.sessions)
                                const confirmed = await showConfirm(title, message)
                                if (!confirmed) return
                            }

                            // Copy session IDs first (avoid mutation during iteration)
                            const sessionIds = workspace.sessions.map(s => s.id)

                            // Remove all sessions sequentially (skipConfirm since we already confirmed)
                            for (const sessionId of sessionIds) {
                                await onRemoveSession(menuOpen.workspaceId, sessionId, true)
                            }
                        }}
                        onOpenSettings={onOpenSettings}
                        onReloadWorktrees={workspace?.isHome || workspace?.isPlayground ? undefined : () => reloadWorktrees(menuOpen.workspaceId)}
                        folders={folders.map(f => ({ id: f.id, name: f.name }))}
                        currentFolderId={workspace?.folderId}
                        onMoveToFolder={(folderId) => {
                            onMoveWorkspaceToFolder(menuOpen.workspaceId, folderId)
                            setMenuOpen(null)
                        }}
                        onClose={() => setMenuOpen(null)}
                        onCopy={copy}
                    />
                )
            })()}

            {worktreeMenuOpen && (
                <WorktreeContextMenu
                    x={worktreeMenuOpen.x}
                    y={worktreeMenuOpen.y}
                    workspace={worktreeMenuOpen.workspace}
                    templates={customTemplates}
                    onMergeToMain={handleMergeToMain}
                    onPullFromMain={handlePullFromMain}
                    onReloadWorktrees={() => reloadWorktrees(worktreeMenuOpen.workspace.parentWorkspaceId)}
                    onAddSession={(workspaceId, template) => {
                        onAddSession(workspaceId, 'regular', undefined, template?.command, template?.name, template?.id)
                    }}
                    onClose={() => setWorktreeMenuOpen(null)}
                    onCopy={copy}
                />
            )}

            {branchMenu.menu && (
                <BranchMenu
                    x={branchMenu.menu.x}
                    y={branchMenu.menu.y}
                    branches={branchMenu.menu.all}
                    currentBranch={branchMenu.menu.current}
                    worktreeBranches={branchMenu.menu.worktreeBranches}
                    loading={branchMenu.menu.state === 'loading'}
                    failed={branchMenu.menu.state === 'failed'}
                    onCheckout={branchMenu.checkout}
                    onRefresh={branchMenu.refresh}
                    onClose={closeBranchMenu}
                />
            )}

            {sessionMenuOpen && (() => {
                const menuWorkspace = workspaces.find(w => w.id === sessionMenuOpen.workspaceId)
                const menuSession = menuWorkspace?.sessions.find(s => s.id === sessionMenuOpen.sessionId)
                return (
                    <SessionContextMenu
                        x={sessionMenuOpen.x}
                        y={sessionMenuOpen.y}
                        sessionId={sessionMenuOpen.sessionId}
                        sessionName={menuSession?.name ?? ''}
                        sessionPath={menuSession?.cwd || menuWorkspace?.path || ''}
                        isPinned={menuSession?.isPinned === true}
                        onTogglePin={() => onToggleSessionPin(sessionMenuOpen.workspaceId, sessionMenuOpen.sessionId)}
                        onCopy={copy}
                        onCopyForAgent={menuSession ? () => {
                            // The Related list's text with its defaults (newest first, every related session),
                            // states read once now instead of the dialog's polling.
                            const tree = sessionTreeFor(sessionRelations, menuSession.id, workspaces)
                            const ids = [...tree.descendants, ...tree.ancestors, ...tree.siblings, ...tree.other].map(entry => entry.session.id)
                            const peeks = ids.length > 0 ? window.api.peekSessions(ids).catch(() => []) : Promise.resolve([])
                            void peeks.then(list => copy(
                                relatedForAgent({ id: menuSession.id, name: menuSession.name }, tree, new Map(list.map(peek => [peek.sessionId, peek]))),
                                'for agent'
                            ))
                        } : undefined}
                        onRename={() => {
                            startSessionRename(sessionMenuOpen.sessionId, true)
                            setSessionMenuOpen(null)
                        }}
                        onDelete={() => {
                            onRemoveSession(sessionMenuOpen.workspaceId, sessionMenuOpen.sessionId, false, closingLanding)
                            setSessionMenuOpen(null)
                        }}
                        onClear={() => {
                            window.api.clearTerminal(sessionMenuOpen.sessionId)
                            setSessionMenuOpen(null)
                        }}
                        // Only where no conversation is connected yet (2ea599ad): a saved conversation id is one.
                        // A remembered tool name is not — a Codex template's session keeps `cliToolName` with a
                        // shell in front and no conversation, which is what this item is for (T104). The renderer
                        // cannot see the foreground program; the dialog says what is in front.
                        // The AI mark has no item — it is a mark, not a permission (0006).
                        // not a remote session (0018): the id would be this Mac's, typed into the host's shell
                        onConnectConversation={menuSession && !menuSession.cliSessionId && !menuSession.remote
                            ? () => setConversationSessionId(sessionMenuOpen.sessionId)
                            : undefined}
                        onGoToFolder={isAllSessionsView && allSessionEntries.some(entry => entry.session.id === sessionMenuOpen.sessionId)
                            && goToFolderShows(menuWorkspace, menuSession)
                            ? () => goToFolder(sessionMenuOpen.workspaceId, sessionMenuOpen.sessionId)
                            : undefined}
                        role={menuSession?.role}
                        tagCount={menuSession?.tags?.length ?? 0}
                        onSetRole={role => { void onSetSessionLabels(sessionMenuOpen.sessionId, { role }) }}
                        onEditLabels={() => requestEditSessionLabels(sessionMenuOpen.sessionId)}
                        onClose={() => setSessionMenuOpen(null)}
                        hideItem={menuSession && sessionHideItem?.(menuSession)}
                    />
                )
            })()}

            {/* Drawn here, outside the All sessions list, so the list's pointer tracking does not
                count the dialog as "pointer in the list" (see AllSessionsToolbar). A session made
                here is related to nothing: there is no session it was started from. */}
            {newSessionOpen && (
                <NewSessionDialog
                    source="all-sessions"
                    overlay="window"
                    defaultWorkspaceId={
                        newSessionWorkspaces.find(w => w.sessions?.some(session => session.id === activeSessionId))?.id
                        ?? newSessionWorkspaces[0]?.id
                        ?? ''
                    }
                    workspaces={newSessionWorkspaces}
                    templates={customTemplates}
                    allowRemote
                    onCreate={async (workspaceId, template, name, remote) => {
                        const created = await onAddSession(workspaceId, 'regular', undefined, template.command, name || template.name, template.id, remote)
                        // App resolves to nothing when main could not start it: the dialog stays and says so.
                        if (!created) return false
                        if (newSessionFolderId && sessionFolderActions) await sessionFolderActions.moveSession(created.id, newSessionFolderId)
                        setNewSessionOpen(false)
                        return true
                    }}
                    onCancel={closeNewSession}
                    note={newSessionFolderName ? `Opens it in the chosen project, filed in ${newSessionFolderName}.` : 'Opens it in the chosen project.'}
                />
            )}

            {conversationSessionId && <ConnectConversationDialog
                sessionId={conversationSessionId}
                sessionName={workspaces.flatMap(workspace => workspace.sessions).find(session => session.id === conversationSessionId)?.name ?? ''}
                onClose={() => setConversationSessionId(null)}
                onResumePrepared={sessionId => { setConversationSessionId(null); onResumeConversationPrepared?.(sessionId) }}
            />}

            {folderMenuOpen && (
                <FolderContextMenu
                    x={folderMenuOpen.x}
                    y={folderMenuOpen.y}
                    onRename={() => {
                        setRenamingFolderId(folderMenuOpen.folderId)
                        setFolderMenuOpen(null)
                    }}
                    onDelete={() => {
                        onRemoveFolder(folderMenuOpen.folderId)
                        setFolderMenuOpen(null)
                    }}
                    onClose={() => setFolderMenuOpen(null)}
                />
            )}

            {/* Modals */}
            {showPrompt && (
                <BranchPromptModal
                    onSubmit={(branchName) => {
                        onAddWorktreeWorkspace(showPrompt.workspaceId, branchName)
                        setShowPrompt(null)
                    }}
                    onCancel={() => setShowPrompt(null)}
                />
            )}

            {showFolderPrompt && (
                <Dialog
                    title={showFolderPrompt === 'session' ? 'New Session Folder' : 'New Folder'}
                    onBackdropClick={() => setShowFolderPrompt(false)}
                    onClick={e => e.stopPropagation()}
                >
                    <Input
                        autoFocus
                        aria-label="Folder name"
                        placeholder="Folder name"
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                const value = (e.target as HTMLInputElement).value.trim()
                                if (value) {
                                    if (showFolderPrompt === 'session') void sessionFolderActions?.create(value)
                                    else onCreateFolder(value)
                                }
                                setShowFolderPrompt(false)
                            }
                            if (e.key === 'Escape') {
                                setShowFolderPrompt(false)
                            }
                        }}
                    />
                    <div className="mt-2 text-ds-meta text-ds-ink-2">Press Enter to create, Escape to cancel</div>
                </Dialog>
            )}

            {/* Sidebar Content */}
            <div
                ref={(el) => {
                    sidebarRef.current = el
                    sidebarContainerRef.current = el
                }}
                className="glass-panel m-2 rounded-lg flex flex-col overflow-hidden relative"
                style={{ width: width, minWidth: 50, maxWidth: 480 }}
            >
                {/* Same height and top edge as the main header (App.tsx) so the two divider lines meet */}
                <div data-testid="sidebar-header" className={`${splitLayout ? 'h-6' : 'h-10'} px-2 border-b border-white/10 flex items-center justify-between draggable transition-all`}>
                    <SidebarHeaderStart title={isAllSessionsView ? 'All sessions' : 'Workspaces'} />
                    <div className="flex items-center gap-0.5 no-drag shrink-0">
                        {inboxSlot}
                        <button
                            data-testid="sidebar-search-toggle"
                            onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
                            className={`p-1 hover:bg-white/10 rounded transition-colors ${searchOpen ? 'bg-white/10' : ''}`}
                            title={hint('Search projects and sessions', 'searchSessions', false)}
                        >
                            <Search size={14} className={searchOpen ? 'text-blue-400' : 'text-gray-400'} />
                        </button>
                        {/* The menu follows the view: workspace folders in the folder tree, session folders
                            in All sessions (afbc3546 · 078ee766). With no way to add session folders the All
                            view drops it, as 1.19 did. The view itself is picked in the toolbar's View ▾ since
                            view-filter-1127; the place the header toggle had is left empty (person 11-27). */}
                        {!isAllSessionsView ? (
                            <SidebarMoreMenu
                                anyExpanded={anyExpanded}
                                onToggleCollapseAll={toggleCollapseAll}
                                onNewFolder={() => setShowFolderPrompt('workspace')}
                            />
                        ) : sessionFolderActions && (
                            <SidebarMoreMenu
                                folderKind="session"
                                anyExpanded={anySessionFolderExpanded}
                                showCollapseAll={false}
                                onToggleCollapseAll={() => setAllSessionFoldersExpanded(!anySessionFolderExpanded)}
                                onNewFolder={() => setShowFolderPrompt('session')}
                                onAddWorkspace={onAddWorkspace}
                            />
                        )}
                        {/* Adding a project folder belongs to the folder view; All sessions keeps it in
                            the … menu (report d9783659). */}
                        {/* All sessions: folding every session folder is one press on the header (report
                            09aa3d01 — it was inside the … menu). It takes the slot the folder view gives
                            «+», so both views keep the same button count and Close Sidebar stays put. */}
                        {isAllSessionsView && sessionFolderActions && sessionFolders.length > 0 && (
                            <button
                                data-testid="sidebar-collapse-session-folders"
                                data-state={anySessionFolderExpanded ? 'expanded' : 'collapsed'}
                                onClick={() => setAllSessionFoldersExpanded(!anySessionFolderExpanded)}
                                className="p-1 hover:bg-white/10 rounded transition-colors"
                                title={anySessionFolderExpanded ? 'Collapse all session folders' : 'Expand all session folders'}
                            >
                                {anySessionFolderExpanded
                                    ? <ChevronsDownUp size={14} className="text-gray-400" />
                                    : <ChevronsUpDown size={14} className="text-gray-400" />}
                            </button>
                        )}
                        {!isAllSessionsView && (
                            <button
                                data-testid="sidebar-add-workspace"
                                onClick={onAddWorkspace}
                                className="p-1 hover:bg-white/10 rounded transition-colors"
                                title="Add Workspace"
                            >
                                <Plus size={14} className="text-gray-400" />
                            </button>
                        )}
                        <button
                            onClick={onClose}
                            className="p-1 hover:bg-white/10 rounded transition-colors"
                            title={hint('Close Sidebar', 'toggleSidebar')}
                        >
                            <PanelLeftClose size={14} className="text-gray-400" />
                        </button>
                    </div>
                </div>

                {searchOpen && (
                    <SidebarSearchInput
                        focusTick={searchFocusTick}
                        query={searchQuery}
                        onQueryChange={setSearchQuery}
                        onSubmit={openTopSearchResult}
                        onClose={closeSearch}
                    />
                )}

                {/* One toolbar for both views, above the scrolling list: View ▾ is the only way to change the
                    view, so it must not scroll away, and staying one element keeps its focus across a switch. */}
                {!isSearching && (
                    // Esc on a toolbar button drops the pick too, as it did when the toolbar sat inside the list.
                    <div className="px-2 pt-2 shrink-0" onKeyDown={isAllSessionsView ? clearSelectionOnEscape : undefined}>
                        <AllSessionsToolbar
                            view={currentView}
                            showTree={showSessionTree}
                            onChooseView={chooseView}
                            canCreate={newSessionWorkspaces.length > 0}
                            onNewSession={() => { setNewSessionFolderId(null); setNewSessionOpen(true) }}
                            newSessionOpen={newSessionOpen}
                            threads={isAllSessionsView ? {
                                open: threadsView.threadsOpen,
                                onToggle: () => {
                                    starredView.setOpen(false)
                                    threadsView.setThreadsOpen(!threadsView.threadsOpen)
                                },
                                waiting: threadsView.waitingThreads
                            } : undefined}
                            starred={{
                                open: starredView.open,
                                onToggle: () => {
                                    threadsView.setThreadsOpen(false)
                                    starredView.setOpen(!starredView.open)
                                }
                            }}
                            // Only once some session has a role or a tag: until then the button would only
                            // squeeze "New session" in a narrow sidebar.
                            labelFilter={isAllSessionsView && (labelFilter.active || anyLabels) && (
                                <SessionLabelFilterButton
                                    filter={labelFilter.filter}
                                    active={labelFilter.active}
                                    onChange={labelFilter.setFilter}
                                    knownTags={knownTags}
                                />
                            )}
                        />
                        {statusSummaryShown && (
                            <SidebarStatusSummary sessionIds={labelledIds} filter={statusFilter} onFilter={setStatusFilter} />
                        )}
                    </div>
                )}

                {temporaryRenameWorkspace && temporaryRenameSession && (
                    <div className="px-2 pt-1 shrink-0">
                        <SidebarSessionList
                            entries={[{ workspace: temporaryRenameWorkspace, session: temporaryRenameSession }]}
                            {...sessionListProps}
                            renamingSessionId={temporaryRenameSession.id}
                        />
                    </div>
                )}

                {isSearching ? (
                    <div data-testid="sidebar-search-results" className="flex-1 overflow-y-auto p-2 space-y-0.5">
                        <SidebarSearchStatus query={searchQuery} projectCount={searchResults.length} sessionCount={sessionResults.length + foundHosts.length} />
                        {searchResults.map(workspace => (
                            <WorkspaceItem
                                key={workspace.id}
                                workspace={workspace}
                                childWorktrees={showWorktrees && !workspace.isHome
                                    ? workspaces.filter(w => w.parentWorkspaceId === workspace.id)
                                    : []}
                                expanded={expanded.has(workspace.id)}
                                expandedSet={expanded}
                                currentBranch={branchNames.get(workspace.id)}
                                activeSessionId={activeSessionId}
                                sessionStatuses={sessionStatuses}
                                hooksSettings={hooksSettings}
                                terminalPreview={terminalPreview}
                                renamingSessionId={renamingSessionId}
                                fontSize={fontSize}
                                showSessionCount={showSessionCount}
                                isPinned={workspace.isPinned}
                                onToggleExpand={toggleExpand}
                                onContextMenu={handleContextMenu}
                                onSessionContextMenu={handleSessionContextMenu}
                                onBranchClick={handleBranchClick}
                                onSelect={onSelect}
                                onRemoveSession={onRemoveSession}
                                onRemoveWorkspace={onRemoveWorkspace}
                                onOpenInEditor={onOpenInEditor}
                                onRenameSession={handleRenameSubmit}
                                onRenameCancel={() => setRenamingSessionId(null)}
                                onReorderSessions={onReorderSessions}
                                splitLayout={splitLayout}
                                onDragStartSession={onDragStartSession}
                                onDragEndSession={onDragEndSession}
                            />
                        ))}
                        {sessionResults.length > 0 && (
                            <>
                                <SidebarGroupHeading
                                    testId="sidebar-search-sessions-heading"
                                    label={sessionResults.length === 1 ? 'session' : 'sessions'}
                                    count={sessionResults.length}
                                />
                                <div data-testid="sidebar-search-session-results">
                                    <SidebarSessionList entries={sessionResults} {...sessionListProps} />
                                </div>
                            </>
                        )}
                        <SidebarHostCatalog hosts={foundHosts} fontSize={fontSize} allOpen />
                    </div>
                ) : starredView.open ? (
                    <div data-testid="sidebar-starred-list" className="flex-1 overflow-y-auto px-2 pb-2">
                        <SidebarStarred rows={starredView.rows} selectedId={starredView.selectedId} onOpen={(row) => void starredView.openRow(row)} onPick={starredView.pickInChat} />
                    </div>
                ) : isAllSessionsView ? (
                    <>
                    <div
                        data-testid="sidebar-all-sessions"
                        ref={allSessionsListRef}
                        tabIndex={-1}
                        className="flex-1 overflow-y-auto px-2 pb-2 outline-none"
                        onKeyDown={clearSelectionOnEscape}
                        onMouseEnter={() => { pointerInSessionListRef.current = true }}
                        onMouseLeave={() => {
                            pointerInSessionListRef.current = false
                            // Clicks inside the list were held back; the pointer is gone, so catch up now.
                            refreshRecentIds()
                        }}
                    >
                        {threadsView.threadsOpen ? (
                            <SidebarThreads
                                threads={threadsView.threads}
                                selectedChildId={threadsView.selectedChildId}
                                onOpen={threadsView.openThreadRow}
                                onOpenBeside={threadsView.openThreadBeside}
                                renamingChildId={renamingSessionId}
                                onStartRename={setRenamingSessionId}
                                onFinishRename={(childId, name) => {
                                    const owner = workspaces.find((w) => w.sessions?.some((s) => s.id === childId))
                                    if (owner && name) handleRenameSubmit(owner.id, childId, name)
                                    else setRenamingSessionId(null)
                                }}
                                // The sidebar's Delete and session menu, on the thread's own session (385ccba4)
                                onCloseThread={(childId) => {
                                    const owner = workspaces.find((w) => w.sessions?.some((s) => s.id === childId))
                                    if (owner) void removeFromList(owner.id, childId, false)
                                }}
                                onThreadContextMenu={(event, childId) => {
                                    const owner = workspaces.find((w) => w.sessions?.some((s) => s.id === childId))
                                    if (owner) handleSessionContextMenu(event, owner.id, childId)
                                }}
                            />
                        ) : sessionForest && (shownSessionEntries.length > 0 || sessionForest.macs.length > 0) ? (
                            <SidebarSessionTree forest={sessionForest} listProps={allSessionsListProps} knownIds={existingSessionIds} />
                        ) : allSessionEntries.length === 0 ? (
                            <div className="px-2 py-3 text-xs text-gray-500">No sessions yet</div>
                        ) : shownSessionEntries.length === 0 ? (
                            <div className="px-2 py-3 text-xs text-gray-500" data-testid="all-sessions-filter-empty">
                                No session matches the filter.{' '}
                                <button className="text-blue-300 hover:underline" onClick={() => { labelFilter.setFilter({ role: null, tag: null }); setStatusFilter(null) }}>Clear filter</button>
                            </div>
                        ) : sessionFolderActions ? (
                            <SidebarAllSessions
                                entries={orderForAllSessions(shownSessionEntries, recentIds)}
                                // While filtering, a folder with no matching session is not drawn as an empty "(0)".
                                sessionFolders={labelFilter.active || statusIds
                                    ? sessionFolders.filter(folder => shownSessionEntries.some(entry => entry.session.sessionFolderId === folder.id))
                                    : sessionFolders}
                                folderActions={sessionFolderActions}
                                listProps={allSessionsListProps}
                                fontSize={fontSize}
                                showSessionCount={showSessionCount}
                                onCopy={copy}
                                noFolderExpanded={noFolderExpanded}
                                onToggleNoFolder={() => setNoFolderExpanded(!noFolderExpanded)}
                                onNewSessionIn={(folderId) => { setNewSessionFolderId(folderId); setNewSessionOpen(true) }}
                            />
                        ) : (
                            <SidebarSessionList entries={orderForAllSessions(shownSessionEntries, recentIds)} dividePinned {...allSessionsListProps} />
                        )}
                        {!threadsView.threadsOpen && !sessionForest && <SidebarHostCatalog hosts={listedHosts} fontSize={fontSize} />}
                        {!threadsView.threadsOpen && hiddenSessionsLine}
                        <SidebarClosedHere onShow={onShowClosedHere} />
                    </div>
                    {onShowSessions && (
                        <SessionSelectionBar
                            selected={selectedSessionIds}
                            hiddenCount={hiddenPickCount}
                            onShowSessions={onShowSessions}
                            onClear={clearSessionSelection}
                        />
                    )}
                    </>
                ) : (
                <div ref={sessionListScrollRef} data-testid="sidebar-workspace-list" className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
                    {/* Home workspace first */}
                    {homeWorkspace && (
                        <WorkspaceItem
                            key={homeWorkspace.id}
                            workspace={homeWorkspace}
                            childWorktrees={[]}
                            expanded={expanded.has(homeWorkspace.id)}
                            expandedSet={expanded}
                            currentBranch={branchNames.get(homeWorkspace.id)}
                            activeSessionId={activeSessionId}
                            sessionStatuses={sessionStatuses}
                            hooksSettings={hooksSettings}
                            terminalPreview={terminalPreview}
                            renamingSessionId={renamingSessionId}
                            fontSize={fontSize}
                            showSessionCount={showSessionCount}
                            onToggleExpand={toggleExpand}
                            onContextMenu={handleContextMenu}
                            onSessionContextMenu={handleSessionContextMenu}
                            onBranchClick={handleBranchClick}
                            onSelect={onSelect}
                            onRemoveSession={onRemoveSession}
                            onRemoveWorkspace={onRemoveWorkspace}
                            onOpenInEditor={onOpenInEditor}
                            onRenameSession={handleRenameSubmit}
                            onRenameCancel={() => setRenamingSessionId(null)}
                            onReorderSessions={onReorderSessions}
                            splitLayout={splitLayout}
                            onDragStartSession={onDragStartSession}
                            onDragEndSession={onDragEndSession}
                        />
                    )}

                    {/* Pinned workspaces - displayed at top, no drag reorder */}
                    {pinnedWorkspaces.length > 0 && (
                        <>
                            <div className="px-2 pt-1 pb-0.5">
                                <span className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider">Pinned</span>
                            </div>
                            {pinnedWorkspaces.map(workspace => {
                                const childWorktrees = showWorktrees
                                    ? listedWorkspaces.filter(w => w.parentWorkspaceId === workspace.id)
                                    : []
                                return (
                                    <WorkspaceItem
                                        key={workspace.id}
                                        workspace={workspace}
                                        childWorktrees={childWorktrees}
                                        expanded={expanded.has(workspace.id)}
                                        expandedSet={expanded}
                                        currentBranch={branchNames.get(workspace.id)}
                                        activeSessionId={activeSessionId}
                                        sessionStatuses={sessionStatuses}
                                        hooksSettings={hooksSettings}
                                        terminalPreview={terminalPreview}
                                        renamingSessionId={renamingSessionId}
                                        fontSize={fontSize}
                                        showSessionCount={showSessionCount}
                                        isPinned={true}
                                        onToggleExpand={toggleExpand}
                                        onContextMenu={handleContextMenu}
                                        onSessionContextMenu={handleSessionContextMenu}
                                        onBranchClick={handleBranchClick}
                                        onSelect={onSelect}
                                        onRemoveSession={onRemoveSession}
                                        onRemoveWorkspace={onRemoveWorkspace}
                                        onOpenInEditor={onOpenInEditor}
                                        onRenameSession={handleRenameSubmit}
                                        onRenameCancel={() => setRenamingSessionId(null)}
                                        onReorderSessions={onReorderSessions}
                                        splitLayout={splitLayout}
                                        onDragStartSession={onDragStartSession}
                                        onDragEndSession={onDragEndSession}
                                    />
                                )
                            })}
                        </>
                    )}

                    {/* Folders - drag & drop reorder supported */}
                    <Reorder.Group
                        axis="y"
                        values={folders}
                        onReorder={onReorderFolders}
                        className="space-y-0.5"
                    >
                        {folders.map(folder => {
                            const folderWorkspaces = listedWorkspaces.filter(w =>
                                w.folderId === folder.id && !w.isPlayground && !w.parentWorkspaceId && !w.isHome && !w.isPinned && notBotHome(w)
                            )
                            return (
                                <ReorderableRow
                                    key={folder.id}
                                    value={folder}
                                    title="Drag to reorder folder"
                                    onDragStart={() => {
                                        isDraggingFolderRef.current = true
                                    }}
                                    onDragEnd={() => {
                                        // Delay reset so click event is ignored first
                                        setTimeout(() => {
                                            isDraggingFolderRef.current = false
                                        }, 0)
                                    }}
                                >
                                    <div
                                        data-testid={`folder-header-${folder.id}`}
                                        className="group/folder flex items-center justify-between py-1 px-2 rounded hover:bg-white/5 cursor-pointer transition-colors"
                                        onClick={() => {
                                            if (isDraggingFolderRef.current) return
                                            onToggleFolderExpanded(folder.id)
                                        }}
                                        onContextMenu={(e) => {
                                            e.preventDefault()
                                            e.stopPropagation()
                                            setFolderMenuOpen({ x: e.clientX, y: e.clientY, folderId: folder.id })
                                        }}
                                    >
                                        <div className="flex items-center gap-2 overflow-hidden min-w-0">
                                            {folder.isExpanded ? (
                                                <ChevronDown size={14} className="text-gray-400 shrink-0" />
                                            ) : (
                                                <ChevronRight size={14} className="text-gray-400 shrink-0" />
                                            )}
                                            <Folder size={14} className="text-amber-400/70 shrink-0" />
                                            {renamingFolderId === folder.id ? (
                                                <Input
                                                    autoFocus
                                                    aria-label="Folder name"
                                                    className="!h-auto !px-1"
                                                    defaultValue={folder.name}
                                                    style={{ fontSize: `${fontSize}px` }}
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'Enter') {
                                                            const value = (e.target as HTMLInputElement).value.trim()
                                                            if (value) {
                                                                onRenameFolder(folder.id, value)
                                                            }
                                                            setRenamingFolderId(null)
                                                        }
                                                        if (e.key === 'Escape') {
                                                            setRenamingFolderId(null)
                                                        }
                                                    }}
                                                    onBlur={(e) => {
                                                        const value = e.target.value.trim()
                                                        if (value) {
                                                            onRenameFolder(folder.id, value)
                                                        }
                                                        setRenamingFolderId(null)
                                                    }}
                                                    onClick={(e) => e.stopPropagation()}
                                                />
                                            ) : (
                                                <span className="text-amber-100/80 font-medium truncate" style={{ fontSize: `${fontSize}px` }}>
                                                    {folder.name}
                                                </span>
                                            )}
                                            {showSessionCount && folderWorkspaces.length > 0 && (
                                                <span className="text-[10px] text-gray-500 shrink-0">
                                                    ({folderWorkspaces.length})
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                    {folder.isExpanded && folderWorkspaces.length > 0 && (
                                        <div data-folder-body={folder.id} className="ml-3 pl-2 border-l border-white/5 space-y-0.5">
                                            {folderWorkspaces.map(workspace => {
                                                const childWorktrees = showWorktrees
                                                    ? listedWorkspaces.filter(w => w.parentWorkspaceId === workspace.id)
                                                    : []
                                                return (
                                                    <WorkspaceItem
                                                        key={workspace.id}
                                                        workspace={workspace}
                                                        childWorktrees={childWorktrees}
                                                        expanded={expanded.has(workspace.id)}
                                                        expandedSet={expanded}
                                                        currentBranch={branchNames.get(workspace.id)}
                                                        activeSessionId={activeSessionId}
                                                        sessionStatuses={sessionStatuses}
                                                        hooksSettings={hooksSettings}
                                                        terminalPreview={terminalPreview}
                                                        renamingSessionId={renamingSessionId}
                                                        fontSize={fontSize}
                                                        showSessionCount={showSessionCount}
                                                        isPinned={false}
                                                        onToggleExpand={toggleExpand}
                                                        onContextMenu={handleContextMenu}
                                                        onSessionContextMenu={handleSessionContextMenu}
                                                        onBranchClick={handleBranchClick}
                                                        onSelect={onSelect}
                                                        onRemoveSession={onRemoveSession}
                                                        onRemoveWorkspace={onRemoveWorkspace}
                                                        onOpenInEditor={onOpenInEditor}
                                                        onRenameSession={handleRenameSubmit}
                                                        onRenameCancel={() => setRenamingSessionId(null)}
                                                        onReorderSessions={onReorderSessions}
                                                        splitLayout={splitLayout}
                                                        onDragStartSession={onDragStartSession}
                                                        onDragEndSession={onDragEndSession}
                                                    />
                                                )
                                            })}
                                        </div>
                                    )}
                                </ReorderableRow>
                            )
                        })}
                    </Reorder.Group>

                    {/* Regular workspaces - drag & drop reorder supported */}
                    <Reorder.Group
                        axis="y"
                        values={regularWorkspaces}
                        onReorder={onReorderShownWorkspaces}
                        className="space-y-0.5"
                    >
                        {regularWorkspaces.map(workspace => {
                            const childWorktrees = showWorktrees
                                ? listedWorkspaces.filter(w => w.parentWorkspaceId === workspace.id)
                                : []
                            return (
                                <ReorderableRow
                                    key={workspace.id}
                                    value={workspace}
                                    title="Drag to reorder workspace"
                                    onDragStart={() => {
                                        isDraggingWorkspaceRef.current = true
                                    }}
                                    onDragEnd={() => {
                                        // Delay reset so click event is ignored first
                                        setTimeout(() => {
                                            isDraggingWorkspaceRef.current = false
                                        }, 0)
                                    }}
                                >
                                    <WorkspaceItem
                                        workspace={workspace}
                                        childWorktrees={childWorktrees}
                                        expanded={expanded.has(workspace.id)}
                                        expandedSet={expanded}
                                        currentBranch={branchNames.get(workspace.id)}
                                        activeSessionId={activeSessionId}
                                        sessionStatuses={sessionStatuses}
                                        hooksSettings={hooksSettings}
                                        terminalPreview={terminalPreview}
                                        renamingSessionId={renamingSessionId}
                                        fontSize={fontSize}
                                        showSessionCount={showSessionCount}
                                        isPinned={false}
                                        onToggleExpand={toggleExpand}
                                        onContextMenu={handleContextMenu}
                                        onSessionContextMenu={handleSessionContextMenu}
                                        onBranchClick={handleBranchClick}
                                        onSelect={onSelect}
                                        onRemoveSession={onRemoveSession}
                                        onRemoveWorkspace={onRemoveWorkspace}
                                        onOpenInEditor={onOpenInEditor}
                                        onRenameSession={handleRenameSubmit}
                                        onRenameCancel={() => setRenamingSessionId(null)}
                                        onReorderSessions={onReorderSessions}
                                        splitLayout={splitLayout}
                                        onDragStartSession={onDragStartSession}
                                        onDragEndSession={onDragEndSession}
                                    />
                                </ReorderableRow>
                            )
                        })}
                    </Reorder.Group>
                    <SidebarHostCatalog hosts={otherHosts} fontSize={fontSize} />
                    {hiddenSessionsLine}
                    <SidebarClosedHere onShow={onShowClosedHere} />
                </div>
                )}

                {botsSectionOn && onHideBots && (
                    <SidebarBots
                        leads={leads}
                        onSessionContextMenu={handleSessionContextMenu}
                        bots={bots}
                        root={botsRoot}
                        remoteHosts={remoteBotHosts}
                        workspaces={listedWorkspaces}
                        allWorkspaces={workspaces}
                        hiddenBots={hiddenBots}
                        showAsleepBots={showAsleepBots}
                        onHideBots={onHideBots}
                        openRequest={botOpenRequest}
                        onOpenRequestDone={clearBotOpenRequest}
                        showWorktrees={showWorktrees}
                        onReload={reloadBots}
                        onSelect={onSelect}
                        onRemoveSession={(workspaceId, sessionId) => removeFromList(workspaceId, sessionId)}
                        onScreenSessionIds={onScreenIds}
                        fontSize={fontSize}
                    />
                )}

                {/* Playground Section with Resizable Height */}
                {showPlayground && !isAllSessionsView && (
                <div
                    className="border-t border-white/10 relative flex flex-col flex-shrink-0"
                    style={{ height: playgroundHeight, minHeight: 100 }}
                >
                    {/* Vertical Resize Handle */}
                    <div
                        className="absolute top-0 left-0 right-0 h-1 cursor-row-resize hover:bg-blue-500/50 transition-colors z-50"
                        onMouseDown={startResizingVertical}
                    />

                    <div className="p-4 flex-1 overflow-hidden flex flex-col">
                        <div className="text-xs font-semibold text-gray-500 mb-2">PLAYGROUND</div>

                        {/* Playground list */}
                        <div className="space-y-0.5 mb-3 flex-1 overflow-y-auto">
                            {playgroundWorkspaces.map(workspace => (
                                <WorkspaceItem
                                    key={workspace.id}
                                    workspace={workspace}
                                    childWorktrees={[]}
                                    expanded={expanded.has(workspace.id)}
                                    expandedSet={expanded}
                                    currentBranch={branchNames.get(workspace.id)}
                                    activeSessionId={activeSessionId}
                                    sessionStatuses={sessionStatuses}
                                    hooksSettings={hooksSettings}
                                    terminalPreview={terminalPreview}
                                    renamingSessionId={renamingSessionId}
                                    fontSize={fontSize}
                                    showSessionCount={showSessionCount}
                                    onToggleExpand={toggleExpand}
                                    onContextMenu={handleContextMenu}
                                    onSessionContextMenu={handleSessionContextMenu}
                                    onBranchClick={handleBranchClick}
                                    onSelect={onSelect}
                                    onRemoveSession={onRemoveSession}
                                    onRemoveWorkspace={onRemoveWorkspace}
                                    onOpenInEditor={onOpenInEditor}
                                    onRenameSession={handleRenameSubmit}
                                    onRenameCancel={() => setRenamingSessionId(null)}
                                    onReorderSessions={onReorderSessions}
                                    splitLayout={splitLayout}
                                    onDragStartSession={onDragStartSession}
                                    onDragEndSession={onDragEndSession}
                                />
                            ))}
                        </div>

                        <button
                            onClick={onCreatePlayground}
                            className="w-full flex items-center gap-2 p-2 rounded hover:bg-white/5 text-sm transition-colors flex-shrink-0"
                        >
                            <Plus size={16} />
                            <span>New Playground</span>
                        </button>
                    </div>
                </div>
                )}

                {footerSlot}

                <CopyNotice notice={copyNotice} />
                <DropNotice text={dropNotice} />

                {/* Resize Handle */}
                <div
                    className="absolute top-0 right-0 w-1 h-full cursor-col-resize hover:bg-blue-500/50 transition-colors z-50"
                    onMouseDown={startResizing}
                />
            </div>
        </SessionDropContext.Provider>
    )
}
