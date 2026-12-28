import { useEffect, useCallback, useRef } from 'react'
import {
    Workspace,
    TerminalSession,
    UserSettings,
    SplitTerminalLayout,
    KeyBinding,
    KeyboardShortcutMap,
    ShortcutAction,
    MemoShortcutAction,
    TabShortcutAction,
    ViewShortcutAction,
    VIEW_SHORTCUT_ACTIONS,
    DEFAULT_SHORTCUTS,
    effectiveShortcuts,
    TerminalTemplate,
} from '../../../shared/types'
import { sendChatCommand, type ChatCommandName } from '../components/ChatView/chatContext'
import { isMac } from '../utils/platform'
import { CHORD_TIMEOUT_MS, keyFromCode, shortcutMatches } from '../../../shared/shortcutKeys'
import { holdOrderFor, openThreadRow, selectedThreadRow, stepInOrder, visibleAllSessionsOrder } from '../utils/allSessionsNav'
import { dialogInFront, inputOf, onScreen, PAGE_AREA } from '../utils/sessionInputFocus'

interface UseKeyboardShortcutsConfig {
    settings: UserSettings
    activeWorkspace: Workspace | null
    activeSession: TerminalSession | null
    /** Every workspace, top to bottom as the sidebar draws it. */
    workspacesInSidebarOrder: Workspace[]
    /** The workspace a session lives in, drawn in the folders or not (a hidden bot's home is listed in All sessions only). */
    ownerOf?: (sessionId: string) => Workspace | undefined
    /** The list ⌘[ ] walks a session in when the sidebar draws it outside its workspace's own list — a bot's row. */
    sessionRowOf?: (sessionId: string) => Array<{ workspace: Workspace; session: TerminalSession }> | null
    splitLayout: SplitTerminalLayout | null
    activeSplitIndex: number
    settingsOpen: boolean
    fileSearchOpen: boolean
    /** A page tab (Map, Board, a plugin) covers the session area: the Chat behind it does not take Chat keys. */
    pageTabInFront?: boolean
    /** Sends the page tab in front back behind the sessions. */
    onHidePageTab?: () => void
    templates: TerminalTemplate[]  // Custom templates for chord shortcuts
    onSelectSession: (workspace: Workspace, session: TerminalSession) => void
    /** ⌘> / ⌘<: the next or previous tab in the tab row at the top (wraps round). */
    onStepTab: (direction: 1 | -1) => void
    /** The tab menu by keyboard (⌘⇧P keep / unpin, ⌘⇧W close the tab, close others / to the right / all) on the tab on screen. */
    onTabAction: (action: TabShortcutAction) => void
    onSetActiveSplitIndex: (index: number) => void
    onSetFileSearchOpen: (open: boolean) => void
    onSetFileSearchMode: (mode: 'files' | 'content') => void
    onToggleSidebar: () => void
    /** ⌘⇧S: the sidebar's search box (opens the sidebar when it is closed). */
    onSearchSessions: () => void
    onToggleSettings: () => void
    onToggleRelated: () => void
    /** The Checklists tab — not tied to a session. */
    onToggleChecklists: () => void
    onAddSession: (workspaceId: string, template?: TerminalTemplate) => void
    onCloseSession: (workspaceId: string, sessionId: string) => void
    onClearSession: (sessionId: string) => void
    onRenameSession: (sessionId: string, fromSidebarRow: boolean) => void
    onToggleMemo: (peekId?: string) => void
    /** A memo header button by keyboard, on the active session's memo. */
    onMemoAction: (action: MemoShortcutAction, peekId?: string) => void
    /** The selected path in that session's terminal, or its folder, in Finder or the editor. */
    onOpenSessionPath: (sessionId: string, target: 'finder' | 'editor') => void
    /** Chat view: Terminal ⇄ Chat on the session in view (agent sessions only). */
    onToggleChatView: (sessionId: string) => void
    /** Chat view: the message box (or the terminal in Terminal view). */
    onFocusChatInput: (sessionId: string) => void
    /** One page of the chat, or of the terminal's scrollback. */
    onScrollPane: (sessionId: string, direction: 1 | -1) => void
    /** Chat view: the mic in the message box (macOS) — starts or stops dictation. */
    onToggleDictation: (sessionId: string) => void
    /** Chat view: the find bar over the chat (fb-1201 69b80649). */
    onFindInChat: (sessionId: string) => void
    /** Chat view: the status row's Mine or Agents chip, as a click on it (653d44b2). */
    onChatChip: (sessionId: string, chip: 'onlyMine' | 'hideAgents') => void
    /** The header's ‹ ›: back or forward through the sessions shown (d91de9f3). */
    onSessionHistory: (direction: -1 | 1) => void
    /** ⌘1–⌘5: a sidebar view (Folders · List · Tree) or the Board · Map tab (fb-1205 f23569f9). */
    onViewShortcut: (action: ViewShortcutAction) => void
}

function getShortcuts(settings: UserSettings): KeyboardShortcutMap {
    return effectiveShortcuts(settings.keyboard?.shortcuts)
}

const MEMO_ACTIONS: MemoShortcutAction[] = ['memoNewPage', 'memoPrevPage', 'memoNextPage', 'memoDeletePage', 'memoCopyPage']
/** ⌥⌘ keys (fb-1205b) that AltGr would fire off macOS (it reports Ctrl+Alt and types `[` `]` `µ`): left to type, as the memo's. */
const ALT_GRAPH_LEFT_ALONE = new Set<ShortcutAction>(['sessionHistoryBack', 'sessionHistoryForward', 'chatOnlyMine', 'chatHideAgents'])
const TAB_ACTIONS: TabShortcutAction[] = ['toggleTabPin', 'closeTab', 'closeOtherTabs', 'closeTabsToRight', 'closeAllTabs']

export { keyFromCode }

export function matchShortcut(e: KeyboardEvent, binding: KeyBinding): boolean {
    return shortcutMatches(e, binding, isMac)
}

/**
 * Centralized keyboard shortcut handler for the application.
 * Uses capture phase to intercept events before xterm.js consumes them.
 */
/**
 * Keys a text box answers to with ⌘ (select all, copy, paste, cut, undo, the caret's line/word moves,
 * send). A binding on one of these stays the box's while the chat's message box has the caret.
 * K too: ⌘K clears the terminal's history, which the person in Chat would not see go.
 */
const TEXT_EDIT_KEYS = new Set(['a', 'c', 'v', 'x', 'z', 'y', 'k', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Backspace', 'Delete', 'Home', 'End', 'Enter'])

export function editsText(e: Pick<KeyboardEvent, 'key' | 'code'>): boolean {
    return TEXT_EDIT_KEYS.has(e.key.length === 1 ? e.key.toLowerCase() : e.key) || TEXT_EDIT_KEYS.has(keyFromCode(e.code) ?? '')
}
const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Shift', 'Alt'])

/**
 * ⌘F opens the Chat's find bar only from the chat or the terminal (fb-1201 r3): not while another text field has the
 * caret (a rename, the memo, a checklist, the sidebar's search), nor under a dialog (a file preview, any aria-modal).
 * There the key is left alone.
 */
function findInChatBlocked(): boolean {
    const el = document.activeElement as HTMLElement | null
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable) && !el.closest('.xterm, .chat-view')) return true
    return dialogInFront()
}

/** Windows over the app: a file preview, anything aria-modal, or a layer over the whole window (Role and tags, the diff). */
const WINDOWS_OVER_THE_APP = '[data-file-preview], [aria-modal="true"], .fixed.inset-0'
/** The narrow Loop tab's list, marked aria-modal for Esc: a part of its page, not a window over it. */
const PAGE_DRAWERS = '[data-loop-list-drawer], [data-autocron-list-drawer]'

/**
 * A window drawn inside one Chat (Reply in thread) covers that session alone; any other covers them all. With a page tab
 * in front (`sessionId` null) the sessions, and such a window with them, are under the page: only one in the page counts.
 * A window that holds the keyboard counts whatever pane is marked active — a Chat that takes the keyboard by itself does not mark its pane.
 */
function covers(element: HTMLElement, sessionId: string | null): boolean {
    const sessions: Array<string | undefined> = []
    for (let at: HTMLElement | null = element; at; at = at.parentElement) {
        if (getComputedStyle(at).position === 'fixed') return true
        if (at.dataset.sessionId) sessions.push(at.dataset.sessionId)
    }
    if (sessions.length === 0) return true
    if (sessionId === null) return element.closest(PAGE_AREA) !== null
    return element.contains(document.activeElement) || sessions.includes(sessionId)
}

/** The session a shortcut acts on (null: a page tab is in front) is out of sight behind a window that is on screen. */
function sessionCovered(sessionId: string | null): boolean {
    return Array.from(document.querySelectorAll(WINDOWS_OVER_THE_APP)).filter((element) => !element.matches(PAGE_DRAWERS)).filter(onScreen).some((element) => covers(element, sessionId))
}

/** A real text field has the caret — not xterm's hidden textarea, nor the chat's message box for a key it does not edit with. */
function typingInField(e: KeyboardEvent): boolean {
    const el = document.activeElement as HTMLElement | null
    if (!el) return false
    const tag = el.tagName.toLowerCase()
    if (tag === 'input') return true
    return tag === 'textarea' && !el.closest('.xterm') && !(el.dataset.appShortcuts === 'true' && !editsText(e))
}

export function useKeyboardShortcuts(config: UseKeyboardShortcutsConfig): void {
    const {
        settings,
        activeWorkspace,
        activeSession,
        workspacesInSidebarOrder,
        ownerOf,
        sessionRowOf,
        splitLayout,
        activeSplitIndex,
        settingsOpen,
        fileSearchOpen,
        pageTabInFront = false,
        onHidePageTab,
        templates,
        onSelectSession,
        onStepTab,
        onTabAction,
        onSetActiveSplitIndex,
        onSetFileSearchOpen,
        onSetFileSearchMode,
        onToggleSidebar,
        onSearchSessions,
        onToggleSettings,
        onToggleRelated,
        onToggleChecklists,
        onAddSession,
        onCloseSession,
        onClearSession,
        onRenameSession,
        onToggleMemo,
        onMemoAction,
        onOpenSessionPath,
        onToggleChatView,
        onFocusChatInput,
        onScrollPane,
        onToggleDictation,
        onFindInChat,
        onChatChip,
        onSessionHistory,
        onViewShortcut,
    } = config

    // Chord mode state (for Cmd+T → number sequences)
    const chordModeRef = useRef<{
        active: boolean
        workspaceId: string | null
        timer: NodeJS.Timeout | null
    }>({ active: false, workspaceId: null, timer: null })

    const navigateSplitPane = useCallback((direction: 1 | -1) => {
        if (!splitLayout || splitLayout.sessionIds.length === 0) return
        const count = splitLayout.sessionIds.length
        const nextIndex = (activeSplitIndex + direction + count) % count
        console.log(`[Shortcuts] navigateSplitPane: ${activeSplitIndex} → ${nextIndex}`)
        onSetActiveSplitIndex(nextIndex)
        // The highlight alone would leave the caret in the old pane, so the next
        // keystrokes would go to a terminal the user just moved away from.
        const target = splitLayout.sessionIds[nextIndex]
        const textarea = inputOf(target)
            // a document pane (`doc:`): its page, or the pane itself while the page loads
            ?? document.querySelector<HTMLElement>(`[data-doc-pane="${target}"] iframe, [data-doc-pane="${target}"]`)
        if (textarea) textarea.focus()
        // nothing to type into there (a Chat whose shell ended): not into the pane just left either
        else if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    }, [splitLayout, activeSplitIndex, onSetActiveSplitIndex])

    const navigateSession = useCallback((direction: 1 | -1) => {
        // In split view, delegate to split pane navigation — under a page tab the page goes back first, then the panes
        // step as usual once they are on screen (the layout stays)
        if (splitLayout && splitLayout.sessionIds.length > 0) {
            if (pageTabInFront) {
                onHidePageTab?.()
                requestAnimationFrame(() => requestAnimationFrame(() => navigateSplitPane(direction)))
                return
            }
            navigateSplitPane(direction)
            return
        }
        const currentSessionId = activeSession?.id ?? splitLayout?.sessionIds[activeSplitIndex] ?? null

        // Sidebar in All sessions: the row above or below on screen, not the workspace's own
        // order (dc11b60f). Off that view (folders, search results) the list is not registered.
        const visibleOrder = visibleAllSessionsOrder()
        if (visibleOrder) {
            // the Threads list (fb-1204 2a9e1ae0): a parent on screen with a thread beside it steps from that thread's row
            const currentId = currentSessionId && visibleOrder.includes(currentSessionId) ? currentSessionId : selectedThreadRow() ?? currentSessionId
            const targetId = stepInOrder(visibleOrder, currentId, direction)
            // a thread row opens as its click does — the sessions passed in leave threads out
            if (targetId && openThreadRow(targetId)) return
            const owner = targetId ? workspacesInSidebarOrder.find(w => w.sessions.some(s => s.id === targetId)) ?? ownerOf?.(targetId) : undefined
            const target = owner?.sessions.find(s => s.id === targetId)
            if (owner && target) {
                holdOrderFor(target.id)
                onSelectSession(owner, target)
                return
            }
        }

        // a bot's row (decision 0027): its own sessions first, then its home's — the order the row is drawn in
        const row = currentSessionId ? sessionRowOf?.(currentSessionId) : null
        if (row && row.length > 0) {
            const targetId = stepInOrder(row.map(entry => entry.session.id), currentSessionId, direction)
            const entry = row.find(candidate => candidate.session.id === targetId)
            if (entry) {
                onSelectSession(entry.workspace, entry.session)
                return
            }
        }

        if (!activeWorkspace || activeWorkspace.sessions.length === 0) {
            console.log('[Shortcuts] navigateTab: no active workspace or no sessions')
            return
        }

        const sessions = activeWorkspace.sessions
        const currentIndex = currentSessionId
            ? sessions.findIndex(s => s.id === currentSessionId)
            : -1
        const nextIndex = currentIndex < 0
            ? 0
            : (currentIndex + direction + sessions.length) % sessions.length
        console.log(`[Shortcuts] navigateTab: ${currentIndex} → ${nextIndex} (${sessions[nextIndex]?.name})`)
        onSelectSession(activeWorkspace, sessions[nextIndex])
    }, [activeWorkspace, activeSession, splitLayout, activeSplitIndex, pageTabInFront, onHidePageTab, workspacesInSidebarOrder, ownerOf, sessionRowOf, onSelectSession, navigateSplitPane])

    const navigateWorkspace = useCallback((direction: 1 | -1) => {
        const workspacesWithSessions = workspacesInSidebarOrder.filter(w => w.sessions.length > 0)
        if (workspacesWithSessions.length === 0) {
            console.log('[Shortcuts] navigateWorkspace: no workspaces with sessions')
            return
        }

        const currentIndex = activeWorkspace
            ? workspacesWithSessions.findIndex(w => w.id === activeWorkspace.id)
            : -1
        const nextIndex = currentIndex < 0
            ? 0
            : (currentIndex + direction + workspacesWithSessions.length) % workspacesWithSessions.length
        const targetWorkspace = workspacesWithSessions[nextIndex]
        console.log(`[Shortcuts] navigateWorkspace: ${currentIndex} → ${nextIndex} (${targetWorkspace.name})`)
        onSelectSession(targetWorkspace, targetWorkspace.sessions[0])
    }, [workspacesInSidebarOrder, activeWorkspace, onSelectSession])

    // Helper to cancel chord mode
    const cancelChordMode = useCallback(() => {
        if (chordModeRef.current.timer) {
            clearTimeout(chordModeRef.current.timer)
        }
        chordModeRef.current = { active: false, workspaceId: null, timer: null }
    }, [])

    const addSession = useRef(onAddSession)
    addSession.current = onAddSession
    useEffect(() => cancelChordMode, [cancelChordMode])

    // Helper to create session with template by index
    const createSessionWithTemplateIndex = useCallback((workspaceId: string, index: number) => {
        if (index === 0) {
            // 0 = Plain Terminal
            onAddSession(workspaceId, undefined)
        } else if (index <= templates.length) {
            // 1~9 = Template by index (1-based)
            const template = templates[index - 1]
            onAddSession(workspaceId, template)
        } else {
            // No template at this index, create plain terminal
            onAddSession(workspaceId, undefined)
        }
    }, [templates, onAddSession])

    useEffect(() => {
        const shortcuts = getShortcuts(settings)
        console.log('[Shortcuts] Effect mounted, registering capture listener')

        // Close the currently active session and go to previous.
        // Split view has no active session — the active pane is the target.
        const closeActiveSession = () => {
            // a page tab in front (Board, Map, Loop…): ⌘W closes it — App's handler takes the page first, and it must
            // run even with no session on screen behind it (fb-1204: the Loop tab opened before any session was shown)
            if (pageTabInFront) {
                onCloseSession(activeWorkspace?.id ?? '', activeSession?.id ?? '')
                return
            }
            if (splitLayout && splitLayout.sessionIds.length > 0) {
                const sessionId = splitLayout.sessionIds[activeSplitIndex]
                const owner = workspacesInSidebarOrder.find(w => w.sessions.some(s => s.id === sessionId)) ?? (sessionId ? ownerOf?.(sessionId) : undefined)
                if (owner && sessionId) {
                    onCloseSession(owner.id, sessionId)
                }
            } else if (activeWorkspace && activeSession) {
                onCloseSession(activeWorkspace.id, activeSession.id)
            }
        }

        // The session the user is looking at: the active pane in split view.
        const activeSessionId = (): string | null => {
            if (pageTabInFront) return null
            if (splitLayout && splitLayout.sessionIds.length > 0) {
                return splitLayout.sessionIds[activeSplitIndex] ?? null
            }
            return activeSession?.id ?? null
        }
        /** Asked by the keys that end a session or a tab, or clear a terminal; the others work behind a window. */
        const behindWindow = (): boolean => sessionCovered(activeSessionId())

        const handleKeyDown = (e: KeyboardEvent) => {
            // Handle chord mode: waiting for number key after Cmd+T
            if (chordModeRef.current.active) {
                const workspaceId = chordModeRef.current.workspaceId
                if (!workspaceId) {
                    cancelChordMode()
                    return
                }

                // Pressing Cmd again on its way to the digit is not a choice yet.
                if (MODIFIER_KEYS.has(e.key)) return
                if (e.repeat && matchShortcut(e, shortcuts.newSession)) {
                    e.preventDefault()
                    e.stopPropagation()
                    return
                }

                // Check if it's a number key (0-9)
                const numMatch = e.key.match(/^[0-9]$/)
                if (numMatch) {
                    e.preventDefault()
                    e.stopPropagation()
                    const index = parseInt(e.key, 10)
                    console.log(`[Shortcuts] Chord: Cmd+T → ${index} (template index)`)
                    cancelChordMode()
                    createSessionWithTemplateIndex(workspaceId, index)
                    return
                }

                // Any other key cancels chord mode and creates plain terminal,
                // then is handled like any other key — returning here would let
                // a quick Cmd+T → Cmd+W through to the menu's Close Window.
                console.log(`[Shortcuts] Chord cancelled by key: ${e.key}`)
                cancelChordMode()
                onAddSession(workspaceId, undefined)
            }

            // Only process events with at least one modifier (when not in chord mode)
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) return

            // Allow toggleSettings even when modals are open
            if (matchShortcut(e, shortcuts.toggleSettings)) {
                console.log('[Shortcuts] matched: toggleSettings')
                e.preventDefault()
                e.stopPropagation()
                onToggleSettings()
                return
            }

            const panel = pageTabInFront ? document.activeElement?.closest<HTMLElement>('[data-session-peek]') : null
            const peek = panel?.dataset.sessionPeek && onScreen(panel) && !fileSearchOpen && !behindWindow() ? panel : null

            // Allow toggleMemo even when typing in textarea (memo itself) — not behind Settings: the memo would open out of
            // sight and take the keyboard from it (101a2274)
            if (matchShortcut(e, shortcuts.toggleMemo)) {
                e.preventDefault()
                e.stopPropagation()
                if (settingsOpen) return
                console.log('[Shortcuts] matched: toggleMemo')
                if (!pageTabInFront || peek) onToggleMemo(peek?.dataset.sessionPeek)
                return
            }

            // Same for the Checklists tab: its fields are inputs, and the key should send it back from there too
            if (matchShortcut(e, shortcuts.toggleChecklists)) {
                e.preventDefault()
                e.stopPropagation()
                if (settingsOpen) return
                console.log('[Shortcuts] matched: toggleChecklists')
                onToggleChecklists()
                return
            }

            // Chat view, also from its message box (a textarea): ⌘⇧ never types a character there. Not while a page
            // tab (Map, Board, a plugin) covers the session: its Chat is out of sight, and a find bar opening behind
            // the tab would take the person's typing.
            if (!settingsOpen && !fileSearchOpen && (!pageTabInFront || peek)) {
                const chatActions: [ShortcutAction, (sessionId: string) => void, ChatCommandName?][] = [
                    ['toggleChatView', onToggleChatView],
                    ['focusChatInput', onFocusChatInput, 'focus'],
                    ['scrollPaneUp', (sessionId) => onScrollPane(sessionId, -1), 'pageUp'],
                    ['scrollPaneDown', (sessionId) => onScrollPane(sessionId, 1), 'pageDown'],
                    ['toggleDictation', onToggleDictation, 'dictation'],
                    ['findInChat', onFindInChat, 'find'],
                    ['chatOnlyMine', (sessionId) => onChatChip(sessionId, 'onlyMine'), 'onlyMine'],
                    ['chatHideAgents', (sessionId) => onChatChip(sessionId, 'hideAgents'), 'hideAgents'],
                ]
                for (const [action, run, command] of chatActions) {
                    if (!matchShortcut(e, shortcuts[action])) continue
                    if (ALT_GRAPH_LEFT_ALONE.has(action) && e.getModifierState?.('AltGraph')) continue
                    // as ⌘F: from the chat or the terminal only — in the memo, a checklist or a search box the key is
                    // that field's (rebound to a plain key it would type there and flip the Chat behind)
                    if ((action === 'findInChat' || action === 'chatOnlyMine' || action === 'chatHideAgents') && findInChatBlocked()) return
                    const sessionId = activeSessionId()
                    if (!sessionId && !(peek && command)) return
                    e.preventDefault()
                    e.stopPropagation()
                    // a held chip key's repeats are not presses: they would flicker the chat between filtered and not;
                    // behind a dialog (New session, a confirm) the chat would change out of sight (as the view keys, #294)
                    if ((action === 'chatOnlyMine' || action === 'chatHideAgents') && (e.repeat || dialogInFront())) return
                    console.log(`[Shortcuts] matched: ${action}`)
                    if (peek && command) sendChatCommand(peek, command)
                    else if (sessionId) run(sessionId)
                    return
                }
            }

            // Memo pages, also while typing in the memo: ⌥⌘ never types a character there. AltGr reports
            // Ctrl+Alt off macOS and types characters, so it is left alone. A held key's repeats are not
            // presses: a held delete would confirm its own first press.
            if (!settingsOpen && !fileSearchOpen && !e.getModifierState?.('AltGraph')) {
                for (const action of MEMO_ACTIONS) {
                    if (!matchShortcut(e, shortcuts[action])) continue
                    e.preventDefault()
                    e.stopPropagation()
                    if (e.repeat) return
                    console.log(`[Shortcuts] matched: ${action}`)
                    if (!pageTabInFront || peek) onMemoAction(action, peek?.dataset.sessionPeek)
                    return
                }
            }

            // Cmd+W is claimed before the input/modal checks below. Anything this
            // handler lets through reaches the app menu, whose Close Window owns
            // the same key — so pressing it in the rename field or the memo closed
            // the whole window instead of the tab.
            if (matchShortcut(e, shortcuts.closeSession)) {
                e.preventDefault()
                e.stopPropagation()
                // A modal is in front: the tab behind it is not what the user is looking at.
                if (settingsOpen || fileSearchOpen || behindWindow()) return
                // A held ⌘W does one press, never its repeats (fb-1204b 63e93f3f · PR #291 review 2): the first ends a
                // page panel's session or closes the page tab, and the repeats — read with this render's state — would go
                // on to close the tab and end the session under it, or end session after session in a row.
                if (e.repeat) return
                console.log('[Shortcuts] matched: closeSession')
                closeActiveSession()
                return
            }

            // The tab menu's actions (fb-1201 r2), claimed here like ⌘W: Close Tab's default is a W key, and a W key
            // let through can reach the app menu's Close Window. A held key's repeats are not presses — a held ⌘⇧W
            // would close tab after tab, a held ⌘⇧P flicker the tab between kept and preview.
            for (const action of TAB_ACTIONS) {
                if (!matchShortcut(e, shortcuts[action])) continue
                e.preventDefault()
                e.stopPropagation()
                if (e.repeat || settingsOpen || fileSearchOpen || (action !== 'toggleTabPin' && behindWindow())) return
                // Close Tab works from a text field as ⌘W does; the others are left to the field
                if (action !== 'closeTab' && typingInField(e)) return
                console.log(`[Shortcuts] matched: ${action}`)
                onTabAction(action)
                return
            }

            // Skip when typing in real input fields, but NOT xterm's hidden textarea, nor the chat's
            // message box for keys the box does not edit with (800cf922: ⌘[ ⌘R ⌘B did nothing from Chat)
            const toMemosFromMemo = matchShortcut(e, shortcuts.openMemos) && Boolean(document.activeElement?.closest('[data-session-memo-panel]'))
            if (!toMemosFromMemo && typingInField(e)) return

            // Skip when modals are open (except toggleSettings handled above)
            if (settingsOpen || fileSearchOpen) return

            // Special handling for newSession: enter chord mode instead of immediate action
            if (matchShortcut(e, shortcuts.newSession)) {
                if (activeWorkspace) {
                    e.preventDefault()
                    e.stopPropagation()
                    if (e.repeat) return
                    console.log('[Shortcuts] Cmd+T pressed, entering chord mode')

                    // Enter chord mode
                    chordModeRef.current = {
                        active: true,
                        workspaceId: activeWorkspace.id,
                        timer: setTimeout(() => {
                            // Timeout: create plain terminal
                            console.log('[Shortcuts] Chord timeout, creating plain terminal')
                            const wsId = chordModeRef.current.workspaceId
                            cancelChordMode()
                            if (wsId) {
                                addSession.current(wsId, undefined)
                            }
                        }, CHORD_TIMEOUT_MS)
                    }
                }
                return
            }

            const actionHandlers: Partial<Record<ShortcutAction, () => void>> = {
                nextSession: () => navigateSession(1),
                prevSession: () => navigateSession(-1),
                // a held key steps once — a repeat would run back through the whole history unseen
                sessionHistoryBack: () => { if (!e.repeat && !dialogInFront()) onSessionHistory(-1) },
                sessionHistoryForward: () => { if (!e.repeat && !dialogInFront()) onSessionHistory(1) },
                nextTab: () => onStepTab(1),
                prevTab: () => onStepTab(-1),
                nextWorkspace: () => navigateWorkspace(1),
                prevWorkspace: () => navigateWorkspace(-1),
                nextSplitPane: () => navigateSplitPane(1),
                prevSplitPane: () => navigateSplitPane(-1),
                toggleSidebar: () => onToggleSidebar(),
                searchSessions: () => onSearchSessions(),
                toggleRelated: () => onToggleRelated(),
                fileSearch: () => {
                    if (activeWorkspace) {
                        onSetFileSearchMode('files')
                        onSetFileSearchOpen(true)
                    }
                },
                contentSearch: () => {
                    if (activeWorkspace) {
                        onSetFileSearchMode('content')
                        onSetFileSearchOpen(true)
                    }
                },
                clearSession: () => {
                    const sessionId = activeSessionId()
                    if (sessionId && !behindWindow()) onClearSession(sessionId)
                },
                renameSession: () => {
                    if (e.repeat || e.isComposing || pageTabInFront) return
                    const sessionId = activeSessionId()
                    const fromSidebarRow = e.target instanceof Element && Boolean(e.target.closest('[data-session-item], [data-thread-nav]'))
                    if (sessionId) onRenameSession(sessionId, fromSidebarRow)
                },
                revealInFinder: () => {
                    const sessionId = activeSessionId()
                    if (sessionId) onOpenSessionPath(sessionId, 'finder')
                },
                openInEditor: () => {
                    const sessionId = activeSessionId()
                    if (sessionId) onOpenSessionPath(sessionId, 'editor')
                },
            }

            // the views (fb-1205 f23569f9): a held key's repeats are not presses — they would re-open the page each time.
            // Nothing behind a dialog (New session, a confirm, a file preview): the view would change out of sight.
            for (const action of VIEW_SHORTCUT_ACTIONS) {
                if (!matchShortcut(e, shortcuts[action])) continue
                e.preventDefault()
                e.stopPropagation()
                if (e.repeat || dialogInFront()) return
                console.log(`[Shortcuts] matched: ${action}`)
                onViewShortcut(action)
                return
            }

            for (const [action, handler] of Object.entries(actionHandlers)) {
                const binding = shortcuts[action as ShortcutAction]
                if (binding && matchShortcut(e, binding)) {
                    if (ALT_GRAPH_LEFT_ALONE.has(action as ShortcutAction) && e.getModifierState?.('AltGraph')) return
                    console.log(`[Shortcuts] matched: ${action} (key=${e.key}, meta=${e.metaKey}, ctrl=${e.ctrlKey}, shift=${e.shiftKey})`)
                    e.preventDefault()
                    e.stopPropagation()
                    handler()
                    return
                }
            }
        }

        // Use capture phase so we intercept before xterm.js handles the event
        window.addEventListener('keydown', handleKeyDown, true)
        const stopFrameShortcuts = window.api.onPluginFrameShortcut((press) => {
            handleKeyDown(new KeyboardEvent('keydown', { ...press, cancelable: true }))
        })
        return () => {
            window.removeEventListener('keydown', handleKeyDown, true)
            stopFrameShortcuts()
        }
    }, [
        settings,
        settingsOpen,
        fileSearchOpen,
        pageTabInFront,
        activeWorkspace,
        activeSession,
        splitLayout,
        activeSplitIndex,
        workspacesInSidebarOrder,
        ownerOf,
        templates,
        navigateSession,
        navigateWorkspace,
        navigateSplitPane,
        onStepTab,
        onTabAction,
        onToggleSidebar,
        onSearchSessions,
        onToggleSettings,
        onToggleRelated,
        onToggleChecklists,
        onSetFileSearchOpen,
        onSetFileSearchMode,
        onAddSession,
        onCloseSession,
        onClearSession,
        onRenameSession,
        onToggleMemo,
        onMemoAction,
        onOpenSessionPath,
        onToggleChatView,
        onFocusChatInput,
        onScrollPane,
        onToggleDictation,
        onFindInChat,
        onChatChip,
        onSessionHistory,
        onViewShortcut,
        cancelChordMode,
        createSessionWithTemplateIndex,
    ])
}
