import { cleanQuickReplies, DEFAULT_QUICK_REPLIES, keepQuickReplyColors, mergeEditedList, type ChatPreferences } from './conversation'
import { mergeVisibility, preserveVisibility } from './chatVisibility'
import type { HostMemo } from './hostMemo'
import type { MemoStars } from './memoStars'
import { sameChord } from './shortcutKeys'
import type { MacMentionSetting } from './macMention'
import type { SessionWorkRole } from './sessionLabels'
import { remoteHostLabel, type RemoteTarget } from './remoteSession'
import type { CopyDamage } from './terminalCopy'
export type NotificationStatus = 'none' | 'info' | 'error' | 'success' | 'warning'

// Session status for Claude Code monitoring (claude-squad 방식)
// idle: No activity detected / Claude Code not running
// running: Output being generated (화면이 변경됨)
// ready: Waiting for user input (출력이 멈춤)
// error: Error occurred
export type SessionStatus = 'idle' | 'running' | 'ready' | 'error'

export type EditorType = 'vscode' | 'cursor' | 'antigravity' | 'custom'

export type ErrorType =
    | 'GIT_NOT_FOUND'
    | 'NOT_A_REPO'
    | 'BRANCH_EXISTS'
    | 'INVALID_BRANCH_NAME'
    | 'WORKTREE_EXISTS'
    | 'GH_CLI_NOT_FOUND'
    | 'GH_NOT_AUTHENTICATED'
    | 'NETWORK_ERROR'
    | 'UNKNOWN_ERROR'

export interface IPCResult<T> {
    success: boolean
    data?: T
    error?: string
    errorType?: ErrorType
}

export type ClosedHereResult = boolean | 'waiting' | 'unavailable' | 'duplicate'

export interface SessionLinkTargets {
    ids: string[]
    waiting: string[]
    incomplete?: boolean
}

export interface ClosedHereSession {
    mac: string
    id: string
    name: string
    host: string
}

export interface TerminalSession {
    id: string
    createdAt?: number
    terminalStarted?: boolean
    name: string
    cwd: string
    type: 'regular' | 'worktree'
    notificationStatus?: NotificationStatus
    initialCommand?: string
    cliSessionId?: string
    /** When the person linked that conversation themselves; unset when the app found it. */
    cliSessionPinnedAt?: number
    cliToolName?: string
    /**
     * The command that started this CLI session, as written (`cldy`, not
     * `claude`). Resuming repeats it so an alias keeps whatever it carried.
     */
    cliCommand?: string
    /**
     * The Claude configuration folder (`CLAUDE_CONFIG_DIR`) that conversation is kept in — an account of agent-swap has its
     * own. Unset: the one this app runs with.
     */
    claudeConfigDir?: string
    /** The Claude there (`pid:startedAt`) that `cliCommand` was read from: seen again, it needs no second look. */
    claudeProcess?: string
    memo?: string  // Quick notepad text per session — page 1 of the memo
    /**
     * Memo pages after the first. Page 1 stays in `memo`, the only field an app
     * before 1.20 reads, so opening this config in an older build keeps that page.
     */
    memoPages?: string[]
    memoStars?: MemoStars
    /** When the memo's words last changed. Unset: not known — it was written before this was kept, or another Mac did not say. */
    memoEditedAt?: number
    /** Kept at the top of the sidebar's "All sessions" list, above the recently viewed ones. */
    isPinned?: boolean
    /**
     * The session folder it sits in, in the sidebar's "All sessions" view — on top
     * of its workspace, not instead of it. Unset (or naming a deleted folder): no folder.
     */
    sessionFolderId?: string
    /**
     * The template it was opened from (its `TerminalTemplate.id`). Only sessions opened after
     * template logos existed carry it; older ones keep their plain icon. A template deleted
     * later leaves a dangling id, which simply draws the plain icon.
     */
    templateId?: string
    /**
     * Opened in the background by Autocron (CronService «new» runs): the sidebar's lists, ⌘[ ] and the
     * phone's list leave it out — as reply threads (1b965ad1) — and search still finds it. A person
     * brings it into the lists by opening it: the Loop tab's «Open session», or by viewing it in the
     * main window any other way (search, an inbox request, a session link). Cleared then, for good.
     */
    hidden?: boolean
    /**
     * A person hid it (session menu › Hide, 6781dcc3), with the sessions that were under it in the Tree: the id of the
     * session it was hidden with (its own for that one), so Show again brings the group back. Left out of the lists as
     * `hidden` is, but nothing ends it, Autocron does not read it, and looking at it does not clear it — only Show again.
     */
    putAway?: string
    /**
     * Set when the session was created from a template that opens in Chat (`TerminalTemplate.openIn`).
     * The renderer switches such a session to Chat once, the first time it sees it (fbe10f54); after
     * that the person's own Terminal / Chat choice rules, so the flag is only a hint.
     */
    openInChat?: boolean
    remoteChatDefault?: NewSessionView
    /**
     * What the session is for — one of a fixed list (decision 0015). Unset: none. Drives the
     * sidebar row's icon and the All sessions filter; set from the session menu or the Control API.
     */
    role?: SessionWorkRole
    /** Free words beside the name (a batch, a project). Normalized by `normalizeTags`; unset when empty. */
    tags?: string[]
    /**
     * Set when the terminal runs on another machine over ssh, kept alive there by tmux (decision 0018).
     * The session stays in the same lists and shows the host as a mark. The launch script is rebuilt
     * from this each time the terminal starts (`src/shared/remoteSession.ts`); `initialCommand` is unset.
     */
    remote?: RemoteTarget
    /**
     * Another Mac opened this session in this Mac's terminal daemon (decision 0024): this app shows it, under the same
     * id, from its own daemon. Closing it here only lets go of it — the other Mac's session keeps running.
     */
    fromOtherMac?: { from: string; openedBy?: { id: string; name?: string } }
    /**
     * Set while an external AI works in this session through the Control API:
     * when the API opens it, or the first time the API reads, types into, waits
     * on or focuses it. A visible mark, not a permission — the API reaches every
     * session while it is switched on. `release` clears it and interrupts a
     * wait in flight (the sidebar's Disconnect AI item was removed 2026-11-28).
     */
    aiControl?: AiControlInfo
    hostAiControl?: AiControlInfo
    /** `hidden` on the Mac this session belongs to, as it last said: its Autocron runs it in the background there. */
    hostHidden?: true
    /** For a session that runs on another Mac: how the memo here stands to that Mac's (decision 0029). */
    hostMemo?: HostMemo
    /**
     * The bot this session is (a folder name under the bots folder — src/shared/bots.ts). The bot's home is the
     * source of truth; the app keeps only which session is the bot's. At most one stored session per bot.
     */
    bot?: string
    /**
     * A bot session opened on a new conversation by its row (BotService.open, nothing typed): the first message
     * the Chat sends goes with the bot preamble in front, then this is deleted. Kept here so a restart still knows.
     */
    botPreamble?: boolean
}

export interface TerminalTemplate {
    id: string
    name: string
    icon: string
    description: string
    command: string
    cwd?: string
    /**
     * Small logo the user picked (PNG or SVG), already shrunk to a 32×32 PNG data URL so it
     * draws sharp in the 14px sidebar slot on a 2x screen. Kept in the store itself: no path
     * to the original file, which may move or vanish. Unset: the `icon` glyph.
     */
    logo?: string
    /**
     * How a session opened from this template first shows. Unset: as Settings › Chat «Open new sessions in» says
     * (Chat unless the person changed it) — templates stored before 2026-12-16 with no value follow it too.
     * Applies to sessions created afterwards only, and only when the command starts Claude Code or Codex.
     */
    openIn?: NewSessionView
}

export interface WorktreeChanges {
    added: Workspace[]
    removed: string[]
    updated: { id: string; branchName: string }[]
}

export interface Workspace {
    id: string
    name: string
    path: string
    sessions: TerminalSession[]
    createdAt: number
    isPlayground?: boolean
    isHome?: boolean  // Home directory workspace (cannot be deleted)
    pendingHomePath?: string  // get-workspaces only: keep the row, defer starting its terminals
    isPinned?: boolean  // Pin workspace to top of sidebar
    folderId?: string  // Folder this workspace belongs to
    worktreeFileId?: string | null
    parentWorkspaceId?: string  // Worktree인 경우 부모 workspace ID
    branchName?: string  // Worktree의 브랜치명
    baseBranch?: string  // Worktree 생성 시 분기한 브랜치 (merge 대상)
    /**
     * Set when the AI Control API registered this folder. Missing means the
     * user added it — workspaces stored before this field existed included.
     * Only AI-registered workspaces can be unregistered through the API.
     */
    aiRegistration?: AiRegistrationInfo
}

export interface AiRegistrationInfo {
    /** Client that registered it ('api', 'mcp' or a client-supplied name). */
    client: string
    since: number
    /** Unregister automatically when its last session closes. */
    ephemeral?: boolean
}

export interface WorkspaceFolder {
    id: string
    name: string
    isExpanded?: boolean  // Collapse/expand state in sidebar
    createdAt: number
}

/** A folder of sessions in the sidebar's "All sessions" view (see TerminalSession.sessionFolderId). */
export interface SessionFolder {
    id: string
    name: string
    isExpanded?: boolean
    createdAt: number
}

export interface AppConfig {
    workspaces: Workspace[]
    folders?: WorkspaceFolder[]
    sessionFolders?: SessionFolder[]   // "All sessions" view folders (see SessionFolder)
    playgroundPath: string
    settings?: UserSettings
    customTemplates?: TerminalTemplate[]
    loopProjects?: LoopProject[]   // Loop Dashboard: projects promoted from workspaces
    loopSessions?: LoopSession[]   // Loop Dashboard: persisted loop sessions
    sessionRelations?: SessionRelation[]   // Related sessions — the Map tab's Around · List (see SessionRelation)
    inbox?: InboxRequest[]   // Requests sessions sent for the user's hands (see InboxRequest)
    checklists?: Checklist[]   // Header checklists, apart from sessions (see Checklist)
    gettingStarted?: unknown   // First-run "Getting started" card (see shared/gettingStarted.ts); read through readGettingStartedState
}

/** The view a new agent session starts on (Settings › Chat «Open new sessions in», a template's «Open in»). */
export type NewSessionView = 'terminal' | 'chat'

/** Settings › Chat «Open new sessions in» when nothing is saved. */
export const DEFAULT_NEW_SESSION_VIEW: NewSessionView = 'chat'

export interface UserSettings {
    optionalUpdates?: boolean
    theme: 'dark' | 'light'
    fontSize: number  // UI 요소(사이드바 파일/폴더명 등)에만 적용
    fontFamily?: string  // deprecated - 사용 안 함
    terminalFontFamily?: string  // Terminal font (e.g., 'MesloLGS NF', 'FiraCode Nerd Font')
    defaultShell: string
    defaultEditor: EditorType
    customEditorPath?: string  // Custom editor command or path
    /**
     * Turn file paths in terminal output into ⌘-clickable links (default: true).
     * Off unregisters the link provider entirely, so no click can hand focus to
     * the editor.
     */
    terminalFileLinks?: boolean
    /**
     * App link schemes (`obsidian`, `things`, …) a click in the terminal may hand
     * to the OS, on top of the built-in http/https/file/editor schemes. Bare
     * lowercase names. Terminal output is untrusted, so the list starts empty
     * (see utils/terminalLinks.ts).
     */
    terminalLinkSchemes?: string[]
    /**
     * Settings › Terminal «Keep Sessions Across Restarts» (Preview, decision 0023, default off): new ptys are spawned
     * by the terminal daemon instead of the app, so updating the app or «Quit, Keep N Sessions Running» does not end them.
     */
    keepSessionsAcrossRestarts?: boolean
    /**
     * Settings › Chat «Open new sessions in» (2026-12-16): the view a new Claude Code or Codex session starts on.
     * Unset: Chat. A template’s own «Open in» wins on this Mac and on other Macs.
     */
    newSessionView?: NewSessionView
    /** Settings › General «Memo paper»: the colour of a memo, in the Memos tab and in a session. Unset: yellow. */
    memoPaper?: MemoPaper
    /**
     * Settings › Chat «Show progress reports» (f2a0aafe, default off): what an agent says between its steps — Codex's
     * commentary — is drawn as words between the work blocks instead of inside them. On the phone too.
     */
    showProgressReports?: boolean
    /** Settings › Chat «Send to a Mac» (63b0b7c9): `&Mini fix it` starts a session on that remote host. Default on, `&`. */
    macMention?: MacMentionSetting
    /**
     * Settings › Chat «Show documents in the chat» (65d6475e, Preview, default off): an HTML document an answer names is
     * drawn under that answer, folded, in the same sandboxed frame as the preview (decision 0013). The Mac only.
     */
    showDocumentsInChat?: boolean
    /**
     * Command the System Monitor runs when it opens, to show the machine's work queues and locks
     * (Status panel). It must print a StatusReport (version 1) as JSON; a non-zero exit is fine if
     * the JSON is there (`queues status --json` exits 3 when something is blocked). Empty or unset
     * hides the section. Runs in the user's login shell, read from the store in main — the renderer
     * never passes a command (see main/statusCommand.ts).
     */
    statusCommand?: string
    /**
     * Command the app runs to act on one queue row (`queues act`), with `<source> <item> <action>` appended
     * as three separate arguments — never spliced into the command text. Only actions the status report
     * offers for that row right now are run. Empty or unset: every row is read-only (decision 0014).
     */
    statusActionCommand?: string
    /** Settings › General «Keep a resource history» (decision 0038): what the System Monitor's past is drawn from. Default on. */
    resourceHistory?: boolean
    portFilter?: {
        enabled: boolean
        minPort: number
        maxPort: number
    }
    /**
     * Poll for listening ports. Off means no `lsof` subprocesses at all — the
     * single most expensive recurring task in the app. Manual refresh still
     * works from the status bar.
     */
    portMonitorEnabled?: boolean
    github?: {
        username: string
        email: string
        isAuthenticated: boolean
    }
    notifications?: {
        enabled: boolean
        tools: {
            cc: boolean
            codex: boolean
            gemini: boolean
            generic: boolean
        }
    }
    ignoredPorts?: number[]
    ignoredProcesses?: string[]
    portActionLogs?: PortActionLog[]
    // Git Worktree 설정
    worktreePath?: string  // 커스텀 worktree 저장 경로 (없으면 기본 경로 사용)
    /** The folder bots live in, one home folder each (src/shared/bots.ts). Unset: `$CLIMANAGER_HOME/bots`, else `~/.climanager/bots`. */
    botsFolder?: string
    /**
     * Show worktree workspaces in the sidebar (default: true). Off also skips the
     * startup check of saved worktrees and
     * hides the worktree context menu entries. Existing worktree sessions keep
     * running; they just have no entry point until this is turned back on.
     */
    showWorktrees?: boolean
    /**
     * Show the Playground section at the bottom of the sidebar — unset reads as off since 2026-12-18 (playgroundShown).
     * Off only hides it; running sessions are left alone.
     */
    showPlayground?: boolean
    /** Type one line into the session that gave the work when a session is done (decision 0037) — unset reads as off. */
    tellParentWhenDone?: boolean
    /** Say in the Inbox when CLI Manager on another Mac stopped without being quit — unset reads as on. */
    tellWhenMacStops?: boolean
    /** Show the sidebar's Bots section, above the Playground (decision 0027) — unset reads as on (botsShown). */
    showBots?: boolean
    showAsleepBots?: boolean
    /** Bots taken off the sidebar (Remove from Sidebar): their row only — the home folder and sessions stay. */
    hiddenBots?: string[]
    /**
     * Show the Source Control (Git panel) button in the main header and in split-pane headers
     * (default: true). Off only hides the buttons; nothing about git changes (fb-1117 0e6c4a0a).
     */
    showSourceControl?: boolean
    /**
     * Main-header buttons the person turned off (d5efaf86) — ids from HEADER_BUTTONS. Absent (an older store):
     * every button shows. Source Control and the AI mark are not here: each keeps its own flag (`showSourceControl`, `showAiBadge`). A hidden button's
     * shortcut still works.
     */
    hiddenHeaderButtons?: string[]
    /**
     * The green robot left of Terminal / Chat in the main header (fb-1129 ba3e72b1) — default: false. It only says
     * «an AI drives this session»; the sidebar row carries the same mark, and the mark is not a control. Opt-in, so
     * existing stores lose it too; the split panes' own mark and the sidebar's are not affected.
     */
    showAiBadge?: boolean
    /** Offer the Tree layout (sessions under the session that opened them) in the sidebar's All sessions view (default: true). Off shows the list only. */
    showSessionTree?: boolean
    /**
     * The tab row at the top of the main area (default: true): the sessions the person opened, apart from
     * the sidebar. Closing a tab keeps the session; ⌘W still ends it. Off hides the row and stops recording tabs.
     */
    showSessionTabs?: boolean
    /**
     * New tabs open as preview tabs (default: true): the next session shown takes a preview tab's place,
     * so walking through sessions (sidebar, ⌘[ ⌘], links) leaves one tab instead of one each. Typing in it,
     * dragging it, renaming it or right-click › Keep Open keeps it. Off: every session shown keeps a tab.
     */
    previewSessionTabs?: boolean
    /** Ending a session waits 15 seconds with an Undo at the bottom of the window (default: false, decision 0036). */
    undoSessionEnd?: boolean
    /**
     * Status dots on sidebar session rows, read from each screen in main — unset reads as on (sessionStatusShown).
     * Off stops the reader entirely — no timer, no IPC.
     * Independent of Settings > Agents > Session Monitoring (the renderer heuristic) and of agent hooks.
     */
    showSessionStatus?: boolean
    /** Under Show Session Status (agent visualisation ②, default on): the green "Finished — not viewed yet" dot. */
    markUnseenDone?: boolean
    /** Under Show Session Status (default on): waiting · error · done counts above All sessions — click one to filter. */
    statusSummary?: boolean
    /** Under Show Session Status (default on): a folded Tree row says what is inside, `+4 · 1 waiting`. */
    summarizeCollapsedBranches?: boolean
    hasCompletedOnboarding?: boolean
    // Home Workspace 설정
    showHomeWorkspace?: boolean  // 홈 워크스페이스 표시 여부 (기본값: true)
    homeWorkspacePath?: string   // 커스텀 홈 워크스페이스 경로 (없으면 시스템 홈 디렉토리)
    // Keyboard 설정
    keyboard?: {
        scrollShortcuts: boolean    // ⌘↑/⌘↓ 스크롤 단축키 활성화 (기본값: true)
        showScrollButtons: boolean  // 플로팅 스크롤 버튼 표시 (기본값: true)
        shortcuts?: KeyboardShortcutMap  // Configurable keyboard shortcuts (falls back to DEFAULT_SHORTCUTS)
    }
    // Session Count 설정 (워크스페이스 이름 옆에 세션 수 표시)
    showSessionCount?: boolean  // 기본값: false
    // Terminal Preview 설정 (hover 시 마지막 N줄 미리보기)
    terminalPreview?: {
        enabled: boolean            // 미리보기 활성화 (기본값: false)
        lineCount: number           // 표시할 줄 수 (기본값: 5, 최대 10)
    }
    // Hooks 설정 (Claude Code 세션 모니터링)
    hooks?: HooksSettings
    // Official CLI hook integration (Claude Code hooks / statusLine, Codex notify)
    agentHooks?: HookIntegrationSettings
    // Usage threshold alerts for Claude Code / Codex rate limits
    usageAlerts?: UsageAlertSettings
    // Feedback email for issue reporting
    feedbackEmail?: string
    /** The app's own log in userData/app-log — default on; it stays on this Mac (decision 0039). */
    appLog?: boolean
    // Loop Dashboard: loop-count detection tuning
    loopDetection?: LoopDetectionConfig
    // Local HTTP/MCP API that lets an AI open and drive terminal sessions
    controlApi?: ControlApiSettings
    // Chat view (Settings › Chat): Enter behavior, quick replies
    chat?: ChatPreferences
    // Phone connection (Settings › Phone): a small server on 127.0.0.1 for `tailscale serve`
    phone?: PhoneSettings
}

/** Main → windows when the Control API changed settings (`PATCH /v1/settings`): the keys changed and the settings as saved. */
export const SETTINGS_CHANGED_CHANNEL = 'settings-changed'
export interface SettingsChangedEvent {
    changed: (keyof UserSettings)[]
    settings: UserSettings
    /** The changed keys before the change, object settings with their defaults filled in. */
    previous?: Partial<UserSettings>
}

/**
 * Applied by main the moment they are switched, each through a call of its own: a save of the whole settings never
 * changes them. A window's copy of them can be older.
 */
export const LIVE_SETTINGS = ['phone', 'controlApi', 'agentHooks', 'usageAlerts'] as const satisfies readonly (keyof UserSettings)[]

/** What a window's save of the whole settings writes over `saved`. */
export function withLiveSettingsKept(settings: UserSettings, saved: UserSettings | undefined): UserSettings {
    if (!saved) return settings
    const next = withChangedSettings(settings, saved, LIVE_SETTINGS.filter((key) => saved[key] !== undefined))
    if (saved.chat?.messageVisibility || saved.chat?.hideRules) next.chat = preserveVisibility(next.chat, saved.chat)
    return next
}

/**
 * A window's copy of the settings with the keys the API changed taken from what was saved; its other keys stay. Given
 * the values before the change (`baseline`), an object setting is merged field by field: a field the API changed comes
 * from what was saved, a field it left alone keeps the window's unsaved edit.
 */
export function withChangedSettings(copy: UserSettings, saved: UserSettings, changed: readonly (keyof UserSettings)[], baseline?: Partial<UserSettings>): UserSettings {
    const next = { ...copy } as unknown as Record<string, unknown>
    const source = (saved ?? {}) as unknown as Record<string, unknown>
    const loaded = (baseline ?? {}) as unknown as Record<string, unknown>
    for (const key of changed) {
        const value = source[key]
        if (value === undefined) delete next[key]
        else if (baseline && isPlainObject(value) && isPlainObject(next[key])) next[key] = mergeObjectSetting(key, next[key] as Record<string, unknown>, value, loaded[key])
        else next[key] = value
    }
    return next as unknown as UserSettings
}

function mergeObjectSetting(key: keyof UserSettings, edited: Record<string, unknown>, saved: Record<string, unknown>, loaded: unknown): Record<string, unknown> {
    const merged = mergeChangedFields(edited, saved, loaded)
    const before = isPlainObject(loaded) ? loaded : {}
    if (key === 'chat') return { ...merged, ...mergeQuickReplies(edited, saved, before), ...mergeVisibility(edited, saved, before) }
    if (key === 'keyboard' && isPlainObject(edited.shortcuts)) return { ...merged, shortcuts: mergeShortcuts(edited.shortcuts, saved.shortcuts, before.shortcuts) }
    return merged
}

/** Reply by reply and colour by colour: a reply typed in the window and one added elsewhere both stay. */
function mergeQuickReplies(edited: ChatPreferences, saved: ChatPreferences, before: ChatPreferences): Pick<ChatPreferences, 'quickReplies' | 'quickReplyColors'> {
    const replies = (chat: ChatPreferences): string[] => chat.quickReplies ?? DEFAULT_QUICK_REPLIES
    const quickReplies = cleanQuickReplies(mergeEditedList(replies(edited), replies(saved), replies(before)))
    const colors = mergeChangedFields(edited.quickReplyColors ?? {}, saved.quickReplyColors ?? {}, before.quickReplyColors)
    const stillDefault = saved.quickReplies === undefined && JSON.stringify(quickReplies) === JSON.stringify(DEFAULT_QUICK_REPLIES)
    return { quickReplies: stillDefault ? undefined : quickReplies, quickReplyColors: keepQuickReplyColors(colors, quickReplies) }
}

/** Action by action. An unsaved key that was given to another action elsewhere meanwhile goes back to what is saved. */
function mergeShortcuts(edited: Partial<KeyboardShortcutMap>, savedMap: unknown, beforeMap: unknown): Partial<KeyboardShortcutMap> {
    const saved: Partial<KeyboardShortcutMap> = isPlainObject(savedMap) ? savedMap : {}
    const before: Partial<KeyboardShortcutMap> = isPlainObject(beforeMap) ? beforeMap : {}
    const merged = mergeChangedFields(edited, saved, before)
    const actions = Object.keys({ ...merged, ...saved }) as ShortcutAction[]
    const changed = actions.filter((action) => saved[action]?.code && JSON.stringify(saved[action]) !== JSON.stringify(before[action]))
    for (const action of actions) {
        const binding = merged[action]
        if (!binding || changed.includes(action) || !changed.some((other) => sameChord(saved[other]!, binding))) continue
        if (saved[action]) merged[action] = saved[action]
        else delete merged[action]
    }
    return merged
}

/** `edited` with the fields where `saved` differs from what was loaded taken from `saved`. */
export function mergeChangedFields<T extends object>(edited: T, saved: T, loaded: unknown): T {
    const before = isPlainObject(loaded) ? loaded : {}
    const out = { ...edited } as Record<string, unknown>
    const after = saved as unknown as Record<string, unknown>
    for (const field of new Set([...Object.keys(after), ...Object.keys(before)])) {
        if (JSON.stringify(after[field]) === JSON.stringify(before[field])) continue
        if (after[field] === undefined) delete out[field]
        else out[field] = after[field]
    }
    return out as T
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

// Hooks settings for AI tool session monitoring
// claude-squad 방식: 화면 변경 = Running, 변경 없음 = Ready
export interface HooksSettings {
    enabled: boolean                    // Master switch for hooks
    claudeCode: {
        enabled: boolean                // Enable Claude Code monitoring
        detectRunning: boolean          // Detect "Running" state (output being generated)
        detectReady: boolean            // Detect "Ready" state (output stopped)
        detectError: boolean            // Detect errors
        showInSidebar: boolean          // Show status indicator in sidebar
        autoDismissSeconds: number      // Auto-dismiss notification time (default: 5)
    }
    // Future: codex, gemini, etc.
}

export interface PortActionLog {
    timestamp: number
    action: 'kill' | 'ignore-port' | 'ignore-process'
    target: string
    port?: number  // 관련 포트 번호
    details?: string
}

export interface PortInfo {
    port: number
    pid: number
    command: string
    cwd?: string
}

// ============================================
// System Monitor Types
// ============================================

/** One row's verdict in a StatusReport — worse ones win when a row has several. */
export type StatusState = 'ok' | 'busy' | 'attention' | 'blocked' | 'error'

export interface StatusItem {
    /** Stable id the row's actions are addressed by. Absent → the row cannot be acted on. */
    id?: string
    text: string
    state?: StatusState
    /** Action ids this row offers right now (a subset of its source's `actions`). Empty → read only. */
    actions: string[]
}

/** Something a queue lets you do to one of its rows, named by the command (the app knows no queue). */
export interface StatusAction {
    id: string
    label: string
}

/** One queue or lock the status command looked at. */
export interface StatusSource {
    id: string
    name: string
    what?: string
    state: StatusState
    summary: string
    /** What this queue can do to its rows. Empty → the queue is read only. */
    actions: StatusAction[]
    items: StatusItem[]
    /** The command a person runs to see more, shown as-is. */
    see?: string
}

/** What `statusCommand` prints (contract version 1). The app knows this shape, never the queue names. */
export interface StatusReport {
    version: 1
    generatedAt: string
    counts: Record<StatusState, number>
    sources: StatusSource[]
}

export type StatusCommandResult =
    | { configured: false }
    /** `actionsEnabled` is false while Settings has no action command — then every row is read only. */
    | { configured: true; ok: true; report: StatusReport; durationMs: number; actionsEnabled: boolean }
    | { configured: true; ok: false; error: string; durationMs: number }

/** Outcome of one queue action (`POST /v1/queues/:source/:item/:action`). */
export type QueueActionResult =
    | { ok: true; source: string; item: string; action: string; output: string; durationMs: number }
    | { ok: false; status: number; code: string; message: string }


export interface SystemInfo {
    cpu: {
        model: string
        count: number
        usage: {
            user: number
            sys: number
            idle: number
            total: number
        }
        /** Each core's busy percentage over the same window, in `os.cpus()` order (fb-1129 2eef9f1a) */
        perCore?: number[]
        /** «10 cores (4 P + 6 E)» on Apple Silicon, «8 cores» elsewhere */
        coreSummary?: string
    }
    memory: {
        totalGB: string
        usedGB: string
        freeGB: string
        usagePercent: number
    }
    disk: {
        total: string
        used: string
        available: string
        usagePercent: string
    }
    battery: {
        percent: number
        status: 'charging' | 'discharging' | 'charged' | 'unknown'
        powerSource: 'AC' | 'Battery'
    } | null
    uptime: {
        formatted: string
        seconds: number
    }
    terminal: {
        activeSessionCount: number
        workspaceCount: number
        /** Sessions mid-turn right now (the sidebar's blue dot rule), counted when the popover opens */
        workingCount: number
        /** Sessions waiting on the person right now (the amber dot rule) */
        waitingCount: number
    }
}

// ============================================
// Split Terminal View Types
// ============================================

// Layout for split terminal view (max 4 terminals)
export interface SplitTerminalLayout {
    sessionIds: string[]    // Session IDs to display in split view (max 4)
    sizes?: number[]        // Optional custom sizes as percentages (e.g., [50, 50])
}

// Layout for fullscreen terminal window (max 6 terminals)
export interface FullscreenTerminalLayout {
    sessionIds: string[]    // Session IDs to display (max 6)
}

// ============================================
// Keyboard Shortcut Types
// ============================================

/** The sidebar's views and the Board · Map · Memos tabs, one key each (fb-1205 f23569f9) — View ▾ shows them at the right. */
export type ViewShortcutAction = 'viewFolders' | 'viewList' | 'viewTree' | 'openBoard' | 'openMap' | 'openMemos'

export const VIEW_SHORTCUT_ACTIONS: ViewShortcutAction[] = ['viewFolders', 'viewList', 'viewTree', 'openBoard', 'openMap', 'openMemos']

export type ShortcutAction =
    | 'nextSession' | 'prevSession'
    | 'sessionHistoryBack' | 'sessionHistoryForward'
    | 'nextTab' | 'prevTab'
    | 'toggleTabPin' | 'closeTab' | 'closeOtherTabs' | 'closeTabsToRight' | 'closeAllTabs'
    | 'nextWorkspace' | 'prevWorkspace'
    | 'nextSplitPane' | 'prevSplitPane'
    | 'toggleSidebar' | 'toggleSettings'
    | 'fileSearch' | 'contentSearch' | 'searchSessions'
    | 'newSession' | 'closeSession' | 'clearSession' | 'renameSession'
    | 'toggleMemo' | 'toggleRelated' | 'toggleChecklists'
    | 'revealInFinder' | 'openInEditor'
    | 'memoNewPage' | 'memoPrevPage' | 'memoNextPage' | 'memoDeletePage' | 'memoCopyPage'
    | 'toggleChatView' | 'focusChatInput' | 'scrollPaneUp' | 'scrollPaneDown' | 'toggleDictation' | 'findInChat'
    | 'chatOnlyMine' | 'chatHideAgents'
    | ViewShortcutAction

/** The tab menu's actions a shortcut runs on the tab on screen (the focused pane in split view) — fb-1201 r2. */
export type TabShortcutAction = Extract<ShortcutAction, 'toggleTabPin' | 'closeTab' | 'closeOtherTabs' | 'closeTabsToRight' | 'closeAllTabs'>

/** The memo actions a shortcut runs on the active session's memo (its header buttons). */
export type MemoShortcutAction = Extract<ShortcutAction, `memo${string}`>

export type MemoPaper = 'yellow' | 'dark'
export const MEMO_PAPERS: readonly MemoPaper[] = ['yellow', 'dark']
export const DEFAULT_MEMO_PAPER: MemoPaper = 'yellow'

export interface KeyBinding {
    key: string                          // Display key label (e.g., ']', '[', '`')
    modifiers: ('mod' | 'shift' | 'alt')[]  // 'mod' = Cmd on Mac, Ctrl elsewhere
    code: string                         // KeyboardEvent.key value to match
}

export type KeyboardShortcutMap = Record<ShortcutAction, KeyBinding>

export const DEFAULT_SHORTCUTS: KeyboardShortcutMap = {
    nextSession:     { key: ']', modifiers: ['mod'], code: ']' },
    prevSession:     { key: '[', modifiers: ['mod'], code: '[' },
    // The header's ‹ › (sessions shown, like a browser's history — d91de9f3). A browser's ⌘[ ⌘] are Previous / Next
    // Session here, so the same keys with ⌥: free in the app, its menu and macOS, never typed in the chat's box, and ⌥⌘
    // never reaches the terminal. Matched on the physical key (⌥[ types “).
    sessionHistoryBack:    { key: '[', modifiers: ['mod', 'alt'], code: '[' },
    sessionHistoryForward: { key: ']', modifiers: ['mod', 'alt'], code: ']' },
    // ⌘> / ⌘<: Shift+. and Shift+, — matched on the unshifted key (`keyFromCode`), so any layout works.
    nextTab:         { key: '>', modifiers: ['mod', 'shift'], code: '.' },
    prevTab:         { key: '<', modifiers: ['mod', 'shift'], code: ',' },
    // The tab menu by keyboard (fb-1201 r2). ⌘⇧P (P for pin) and ⌘⇧W (W for close, ⇧ = the lighter one: ⌘W ends the
    // session, this closes only its tab) are free in the app, its menu (Close Window is ⌘W exactly) and macOS, and are
    // not keys the chat's message box edits with. ⌘⇧ chords never reach the terminal. The rarer three start unbound.
    toggleTabPin:    { key: 'P', modifiers: ['mod', 'shift'], code: 'p' },
    closeTab:        { key: 'W', modifiers: ['mod', 'shift'], code: 'w' },
    closeOtherTabs:  { key: '', modifiers: [], code: '' },
    closeTabsToRight: { key: '', modifiers: [], code: '' },
    closeAllTabs:    { key: '', modifiers: [], code: '' },
    nextWorkspace:   { key: ']', modifiers: ['mod', 'shift'], code: ']' },
    prevWorkspace:   { key: '[', modifiers: ['mod', 'shift'], code: '[' },
    nextSplitPane:   { key: '`', modifiers: ['mod'], code: '`' },
    prevSplitPane:   { key: '`', modifiers: ['mod', 'shift'], code: '`' },
    toggleSidebar:   { key: 'B', modifiers: ['mod'], code: 'b' },
    toggleSettings:  { key: ',', modifiers: ['mod'], code: ',' },
    fileSearch:      { key: 'P', modifiers: ['mod'], code: 'p' },
    contentSearch:   { key: 'F', modifiers: ['mod', 'shift'], code: 'f' },
    // S for sessions: opens (or refocuses) the sidebar's «Search projects and sessions» box. Free in the app and macOS; ⌘⇧ chords never reach the terminal.
    searchSessions:  { key: 'S', modifiers: ['mod', 'shift'], code: 's' },
    newSession:      { key: 'T', modifiers: ['mod'], code: 't' },
    closeSession:    { key: 'W', modifiers: ['mod'], code: 'w' },
    clearSession:    { key: 'K', modifiers: ['mod'], code: 'k' },
    renameSession:   { key: 'R', modifiers: ['mod'], code: 'r' },
    toggleMemo:      { key: 'J', modifiers: ['mod'], code: 'j' },
    toggleRelated:   { key: 'L', modifiers: ['mod', 'shift'], code: 'l' },
    toggleChecklists: { key: 'J', modifiers: ['mod', 'shift'], code: 'j' },
    revealInFinder:  { key: 'O', modifiers: ['mod', 'shift'], code: 'o' },
    openInEditor:    { key: 'E', modifiers: ['mod', 'shift'], code: 'e' },
    // Memo pages share ⌥⌘: free in the app, its menu and macOS, and typing in the memo never uses it. (⌥⌘[ ⌥⌘] and ⌥⌘M ⌥⌘G are
    // the history's and the chat chips' — above and below.)
    memoNewPage:     { key: 'N', modifiers: ['mod', 'alt'], code: 'n' },
    memoPrevPage:    { key: 'ArrowLeft', modifiers: ['mod', 'alt'], code: 'ArrowLeft' },
    memoNextPage:    { key: 'ArrowRight', modifiers: ['mod', 'alt'], code: 'ArrowRight' },
    memoDeletePage:  { key: 'Backspace', modifiers: ['mod', 'alt'], code: 'Backspace' },
    memoCopyPage:    { key: 'C', modifiers: ['mod', 'alt'], code: 'c' },
    // Chat view. ovis uses Mod+Shift+J (Checklists here) and Mod+Shift+E (Open in Editor here), so:
    // M for messages, I for input. Mod+Shift chords never reach the terminal.
    toggleChatView:  { key: 'M', modifiers: ['mod', 'shift'], code: 'm' },
    focusChatInput:  { key: 'I', modifiers: ['mod', 'shift'], code: 'i' },
    scrollPaneUp:    { key: 'PageUp', modifiers: ['mod', 'shift'], code: 'PageUp' },
    scrollPaneDown:  { key: 'PageDown', modifiers: ['mod', 'shift'], code: 'PageDown' },
    // D for dictate. Chat view on macOS only (the mic button); elsewhere the key does nothing.
    toggleDictation: { key: 'D', modifiers: ['mod', 'shift'], code: 'd' },
    // F for find, as in every app: the Chat view's find bar (fb-1201 69b80649). Settings keeps its own ⌘F while open.
    findInChat:      { key: 'F', modifiers: ['mod'], code: 'f' },
    // The chat's status-row chips Mine and Agents (653d44b2): M for mine, G for aGents — A would be ⌥⌘A, whose A is a key
    // the message box edits with (`editsText`). ⌥⌘ like the memo's keys: never typed in the box, never the terminal's.
    chatOnlyMine:    { key: 'M', modifiers: ['mod', 'alt'], code: 'm' },
    chatHideAgents:  { key: 'G', modifiers: ['mod', 'alt'], code: 'g' },
    // ⌘1–⌘5: the sidebar's views, then the Board and the Map tabs, in View ▾'s order (fb-1205 f23569f9) — Finder's View
    // menu does the same (⌘1 icons · ⌘2 list · ⌘3 columns). No other default sits on ⌘ + a digit; ⌘0 is main's zoom
    // reset, ⌘⇧3/4/5 are macOS screenshots, ⌥⌘ is the memo's. ⌘ never reaches the terminal, and a digit is not a key the
    // chat's message box edits with. Pressed within ⌘T's half second, a digit still picks ⌘T's template first.
    viewFolders:     { key: '1', modifiers: ['mod'], code: '1' },
    viewList:        { key: '2', modifiers: ['mod'], code: '2' },
    viewTree:        { key: '3', modifiers: ['mod'], code: '3' },
    openBoard:       { key: '4', modifiers: ['mod'], code: '4' },
    openMap:         { key: '5', modifiers: ['mod'], code: '5' },
    openMemos:       { key: '6', modifiers: ['mod'], code: '6' },
}

/**
 * The bindings in effect: the stored ones over the defaults. A default whose chord the person
 * already gave another action (a default added in a later version — ⌘⇧M for Terminal / Chat, say,
 * after ⌘⇧M was recorded for a memo page) gives way: theirs wins, and that default is left unbound
 * (`code: ''`, matches no key) until they pick one in Settings › Keyboard.
 */
export function effectiveShortcuts(overrides?: Partial<KeyboardShortcutMap>): KeyboardShortcutMap {
    const stored = overrides ?? {}
    const taken = Object.values(stored).filter((binding): binding is KeyBinding => Boolean(binding && binding.code))
    const result = { ...DEFAULT_SHORTCUTS, ...stored } as KeyboardShortcutMap
    for (const action of Object.keys(DEFAULT_SHORTCUTS) as ShortcutAction[]) {
        if (stored[action]) continue
        if (taken.some((binding) => sameChord(binding, DEFAULT_SHORTCUTS[action]))) result[action] = { key: '', modifiers: [], code: '' }
    }
    return result
}

export type ShortcutGroup = 'navigation' | 'tabs' | 'splitView' | 'search' | 'ui' | 'actions' | 'memo' | 'chat' | 'views'

export interface ShortcutInfo {
    label: string
    description: string
    group: ShortcutGroup
}

export const SHORTCUT_LABELS: Record<ShortcutAction, ShortcutInfo> = {
    nextSession:     { label: 'Next Session',        description: 'Switch to the next session in sidebar order', group: 'navigation' },
    prevSession:     { label: 'Previous Session',    description: 'Switch to the previous session in sidebar order', group: 'navigation' },
    sessionHistoryBack:    { label: 'Session History Back', description: 'Go back to the session shown before, like a browser (the header\'s ‹)', group: 'navigation' },
    sessionHistoryForward: { label: 'Session History Forward', description: 'Go forward again through the sessions shown (the header\'s ›)', group: 'navigation' },
    nextTab:         { label: 'Next Tab',            description: 'Switch to the next tab in the tab row',    group: 'tabs' },
    prevTab:         { label: 'Previous Tab',        description: 'Switch to the previous tab in the tab row', group: 'tabs' },
    toggleTabPin:    { label: 'Keep Tab Open / Unpin', description: 'Keep the preview tab on screen, or make a kept one a preview again', group: 'tabs' },
    closeTab:        { label: 'Close Tab',           description: 'Close the tab on screen — its session keeps running', group: 'tabs' },
    closeOtherTabs:  { label: 'Close Other Tabs',    description: 'Close every tab but the one on screen',    group: 'tabs' },
    closeTabsToRight: { label: 'Close Tabs to the Right', description: 'Close the tabs right of the one on screen', group: 'tabs' },
    closeAllTabs:    { label: 'Close All Tabs',      description: 'Close every tab — the sessions keep running', group: 'tabs' },
    nextWorkspace:   { label: 'Next Workspace',      description: 'Switch to the next workspace',             group: 'navigation' },
    prevWorkspace:   { label: 'Previous Workspace',  description: 'Switch to the previous workspace',         group: 'navigation' },
    nextSplitPane:   { label: 'Next Split Pane',     description: 'Focus next pane in split view',            group: 'splitView' },
    prevSplitPane:   { label: 'Previous Split Pane', description: 'Focus previous pane in split view',        group: 'splitView' },
    toggleSidebar:   { label: 'Toggle Sidebar',      description: 'Show or hide the sidebar',                 group: 'ui' },
    toggleSettings:  { label: 'Toggle Settings',     description: 'Open or close settings',                   group: 'ui' },
    fileSearch:      { label: 'File Search',         description: 'Search files by name',                     group: 'search' },
    contentSearch:   { label: 'Content Search',      description: 'Search inside file contents',              group: 'search' },
    searchSessions:  { label: 'Search Sessions',     description: 'Search projects and sessions in the sidebar', group: 'search' },
    newSession:      { label: 'New Tab',             description: 'Create a new terminal tab',                group: 'actions' },
    closeSession:    { label: 'Close Session',       description: 'End the current session and go to the tab beside it', group: 'actions' },
    clearSession:    { label: 'Clear Terminal',      description: 'Clear terminal scrollback buffer',         group: 'actions' },
    renameSession:   { label: 'Rename Tab',          description: 'Rename the current tab',                   group: 'actions' },
    toggleMemo:      { label: 'Toggle Memo',         description: 'Open or close session memo',               group: 'memo' },
    toggleRelated:   { label: 'Map — Around This Session', description: 'Open the Map tab around this session (its related sessions), or go back to the session', group: 'actions' },
    toggleChecklists: { label: 'Checklists',         description: 'Open the Checklists tab, or send it back when it is in front', group: 'actions' },
    revealInFinder:  { label: 'Reveal in Finder',    description: 'Show the selected path in Finder, or the session folder', group: 'actions' },
    openInEditor:    { label: 'Open in Editor',      description: 'Open the selected path in the editor, or the session folder', group: 'actions' },
    memoNewPage:     { label: 'New Memo Page',       description: 'Add a page to the memo (opens it if closed)', group: 'memo' },
    memoPrevPage:    { label: 'Previous Memo Page',  description: 'Show the previous memo page',              group: 'memo' },
    memoNextPage:    { label: 'Next Memo Page',      description: 'Show the next memo page',                  group: 'memo' },
    memoDeletePage:  { label: 'Delete Memo Page',    description: 'Delete the page shown — press twice when it has text', group: 'memo' },
    memoCopyPage:    { label: 'Copy Memo Page',      description: 'Copy the page shown to the clipboard',     group: 'memo' },
    toggleChatView:  { label: 'Terminal / Chat',     description: 'Switch the session between its terminal and its chat', group: 'chat' },
    focusChatInput:  { label: 'Focus Message Box',   description: "Put the cursor in the chat's message box (the terminal in Terminal view)", group: 'chat' },
    scrollPaneUp:    { label: 'Scroll Up a Page',    description: 'Scroll the chat (or the terminal) up a page, keeping one line', group: 'chat' },
    scrollPaneDown:  { label: 'Scroll Down a Page',  description: 'Scroll the chat (or the terminal) down a page, keeping one line', group: 'chat' },
    toggleDictation: { label: 'Dictate',             description: "Start or stop speech to text in the chat's message box (macOS). It types; you send", group: 'chat' },
    findInChat:      { label: 'Find in Chat',        description: 'Find words in the chat on screen — Enter for the next match, Esc to close', group: 'chat' },
    chatOnlyMine:    { label: 'Only My Messages',    description: 'Show only what you sent in the chat on screen, or the whole chat again (the Mine chip)', group: 'chat' },
    chatHideAgents:  { label: 'Hide Agents\' Messages', description: 'Hide or show what other sessions sent, in every chat (the Agents chip)', group: 'chat' },
    viewFolders:     { label: 'Folders View',        description: 'Show sessions under their workspace folders in the sidebar (opens the sidebar)', group: 'views' },
    viewList:        { label: 'List View',           description: 'Show every session as a list in the sidebar (opens the sidebar)', group: 'views' },
    viewTree:        { label: 'Tree View',           description: 'Show each session under the session that opened it (needs Show Session Tree)', group: 'views' },
    openBoard:       { label: 'Work Tab',            description: 'Open the Work tab, or bring it to the front', group: 'views' },
    openMap:         { label: 'Map Tab',             description: 'Open the Map tab on all sessions, or bring it to the front', group: 'views' },
    openMemos:       { label: 'Memos Tab',           description: 'Open every session\'s memo in a tab, or bring it to the front', group: 'views' },
}

export const SHORTCUT_GROUP_NAMES: Record<ShortcutGroup, string> = {
    navigation: 'Navigation',
    tabs: 'Tabs',
    splitView: 'Split View',
    search: 'Search',
    ui: 'UI',
    actions: 'Actions',
    memo: 'Memo',
    chat: 'Chat View',
    views: 'Views',
}

// ============================================
// Loop Dashboard Types
// ============================================

// Loop execution status for a Claude Code /loop session.
// running: claude is actively generating output
// ready:   output settled, waiting between iterations
// stopped: the loop/terminal is no longer alive (manual restart needed)
export type LoopStatus = 'running' | 'ready' | 'stopped'

// How a loop iteration is counted from terminal status transitions.
// settle: count when running -> ready (an iteration completed) [default]
// start:  count when ready -> running (an iteration started)
export type LoopCountMode = 'settle' | 'start'

// A project promoted from a main-window workspace into the Loop Dashboard.
export interface LoopProject {
    id: string
    name: string
    path: string                  // working directory (cwd)
    sourceWorkspaceId: string     // workspace this was promoted from
    createdAt: number
}

// A terminal session running Claude Code /loop inside a LoopProject.
export interface LoopSession {
    id: string
    loopProjectId: string
    terminalId: string            // node-pty terminal id
    cliToolName: string           // e.g. 'claude'
    cliSessionId?: string         // claude --session-id (enables --resume on restart)
    status: LoopStatus
    loopCount: number             // number of detected loop iterations
    lastLoopAt: number | null     // timestamp of the most recent iteration
    startedAt: number
    statusSince?: number          // timestamp the current status began (for status-duration stats)
    recentLoops?: Array<{ index: number; at: number }>  // recent iteration timeline (capped), newest last
}

// A single detected loop iteration ("when it looped").
export interface LoopIterationEvent {
    loopSessionId: string
    index: number                 // 1-based iteration number
    at: number                    // timestamp
}

// Tuning for loop-count detection.
export interface LoopDetectionConfig {
    countMode: LoopCountMode      // default 'settle'
    debounceMs: number            // absorb sub-debounce ready flicker (default 3000)
    customPattern?: string        // optional regex; if set, count matching output lines
    stoppedIdleMs?: number        // total silence (ms) before marking 'stopped' (default 120000)
}

export const DEFAULT_LOOP_DETECTION: LoopDetectionConfig = {
    countMode: 'settle',
    debounceMs: 3000,
    stoppedIdleMs: 120000,
}

// ============================================
// Loop Dashboard IPC Contract
// (imported by both main and preload to keep channel names in sync)
// ============================================

export const LOOP_CHANNELS = {
    promote: 'loop-promote',           // invoke: promote a workspace to a LoopProject
    list: 'loop-list',                 // invoke: get current LoopState snapshot
    pageActive: 'loop-page-active',    // send: renderer -> main, the main window's Loop tab came to the front / went behind (fb-1204 6a5d4ff2)
    showPage: 'loop-show-page',        // send: main -> renderer, open the Loop tab on a loop terminal (an attach run's «Open session»)
    openTerminal: 'loop-open-terminal',// invoke: create a new loop terminal session
    restart: 'loop-restart',           // invoke: restart a stopped loop session
    remove: 'loop-remove',             // invoke: remove a LoopProject from the dashboard
    getConfig: 'loop-get-config',      // invoke: read LoopDetectionConfig
    setConfig: 'loop-set-config',      // invoke: write LoopDetectionConfig
    update: 'loop-update'              // send/on: main -> renderer state broadcast
} as const

// Snapshot of all loop state delivered to the Loop tab.
export interface LoopState {
    projects: LoopProject[]
    sessions: LoopSession[]
}

// loop-update broadcast payload.
export interface LoopUpdatePayload {
    state: LoopState
}

export interface PromoteToLoopRequest {
    workspaceId: string
}

export interface OpenLoopTerminalRequest {
    loopProjectId: string
}

export interface RestartLoopRequest {
    loopSessionId: string
}

export interface RemoveLoopProjectRequest {
    loopProjectId: string
}

// ============================================
// Agent Hook Integration Types
// ============================================
//
// Official-first status detection (the approach Orca uses):
//   1. Official CLI lifecycle hooks  -> exact, event driven  (source: 'hook')
//   2. Terminal OSC title sequences  -> good, no setup       (source: 'osc')
//   3. Screen-hash heuristic         -> legacy fallback      (source: 'heuristic')
//
// Hooks write their payload to a spool directory as plain files instead of
// calling the app over HTTP. A spool write always succeeds in a few
// milliseconds even when CLI Manager is closed, so the CLI is never blocked
// or slowed down by our integration.

export type AgentToolName = 'claude' | 'codex'

// Where a status value came from. Used to decide precedence: a hook event
// always wins over the heuristic, because the heuristic guesses.
export type AgentStatusSource = 'hook' | 'osc' | 'heuristic'

// Normalized lifecycle event, translated from each CLI's own vocabulary.
export type AgentEventKind =
    | 'session-start'
    | 'turn-start'    // Claude UserPromptSubmit
    | 'turn-end'      // Claude Stop / Codex agent-turn-complete
    | 'permission'    // Claude PermissionRequest — the agent is blocked on you
    | 'notification'  // Claude Notification (idle nudge, approval prompt)
    | 'session-end'

export interface AgentEvent {
    tool: AgentToolName
    kind: AgentEventKind
    /** Claude `session_id` / Codex `thread-id`. Primary key for terminal matching. */
    cliSessionId?: string
    /** Working directory reported by the hook. Fallback key when no session id. */
    cwd?: string
    at: number
    /** Extra context, e.g. the tool name a permission request is waiting on. */
    detail?: string
}

// Status resolved for one terminal, broadcast to the renderer.
export interface AgentStatusUpdate {
    terminalId: string
    status: SessionStatus
    source: AgentStatusSource
    detail?: string
    /**
     * The agent is blocked on a human — a permission prompt or an idle nudge.
     * Distinct from `ready` (finished and quiet) so the sidebar can call it out,
     * which is the single most useful signal when several agents run at once.
     */
    awaitingInput?: boolean
    at: number
}

/**
 * The sidebar status dot, judged in main from each session's screen mirror —
 * no hooks, no files. `working` = an agent turn is in progress ("esc to
 * interrupt" on screen, or a hook says running); `waiting` = a question only a
 * human can answer is on screen. Plain shell output (a dev server's logs) is
 * neither, so a busy shell does not light up.
 */
/** `error`: the agent's last turn ended on an API error (a dropped connection — fb-1123 3239a243) and no turn came since. */
/** `done`: the turn ended while the person was not looking at the session, and they have not looked since (main `UnseenDone`). */
export type SessionScreenState = 'working' | 'waiting' | 'error' | 'done' | 'idle'

export interface SessionScreenStatus {
    sessionId: string
    state: SessionScreenState
    /** The question line from the screen, when waiting. */
    question?: string
    /** The error's words as the agent printed them (`API Error: Connection dropped (ECONNRESET). …`), when error. */
    error?: string
    /** Working, but retrying an API request it cannot get through (`Retrying 6/10 — Can't reach the API server …`). */
    retry?: string
    /** When the unseen turn ended (ms since epoch), when done. */
    unseenSince?: number
    /** Suppress completion alerts only for a confirmed silent session notice. */
    noReply?: true
}

/** For drawing and its counts only: turn ends, «Your turn» and alerts go by the state itself. */
export function drawnState<State extends string>(state: State, agentsRun: boolean | undefined): State | 'working' {
    return agentsRun && (state === 'idle' || state === 'done') ? 'working' : state
}

/** One message on SESSION_SCREEN_STATUS_CHANNEL. `reset` replaces everything the renderer holds. */
export interface SessionScreenStatusMessage {
    /** The sidebar shows the dots (Settings › Sidebar 「Show Session Status」); false = rows keep their old badges. */
    enabled: boolean
    /**
     * The poller is judging at all — also while only the Board or Map tab needs it (agent visualisation ③ ④). Missing from
     * an older sender: read as `enabled`.
     */
    running?: boolean
    reset: boolean
    changes: SessionScreenStatus[]
    /** Every session whose subagents run; missing when that did not change (none after a reset). */
    agentsRun?: string[]
}

/**
 * The app page tabs (main tab row) that draw session states, so main's status poller runs while one is open in the
 * main window: the Board (agent visualisation ③), the Map (④) and Memos. Sent on APP_PAGE_TAB_OPEN_CHANNEL.
 */
export type AppPageTabWithStatus = 'board' | 'map' | 'memos'
export const APP_PAGE_TABS_WITH_STATUS: readonly AppPageTabWithStatus[] = ['board', 'map', 'memos']
export const APP_PAGE_TAB_OPEN_CHANNEL = 'app-page-tab-open'

export const SESSION_SCREEN_STATUS_CHANNEL = 'session-screen-status'

// ============================================
// Usage / Rate Limit Types
// ============================================

// One rate-limit window as reported by the provider itself (not estimated).
export interface UsageWindow {
    usedPercent: number
    /** Unix epoch seconds when the window resets. null when unknown. */
    resetsAt: number | null
    windowMinutes: number
    /** Short human label, e.g. '5h' or '7d'. */
    label: string
}

export interface ClaudeUsage {
    fiveHour?: UsageWindow
    sevenDay?: UsageWindow
    /** Context window consumption of the most recent session, 0-100. */
    contextPercent?: number
    updatedAt: number
}

export interface CodexUsage {
    /** Codex is tracked on its weekly window. */
    weekly?: UsageWindow
    planType?: string
    updatedAt: number
}

export interface UsageSnapshot {
    claude?: ClaudeUsage
    codex?: CodexUsage
}

// Threshold alerts. 0 disables an individual tool without disabling the rest.
export interface UsageAlertSettings {
    enabled: boolean
    claudeThresholdPercent: number
    codexThresholdPercent: number
}

export const DEFAULT_USAGE_ALERTS: UsageAlertSettings = {
    enabled: true,
    claudeThresholdPercent: 80,
    codexThresholdPercent: 80,
}

// Which official integrations to install. Each is independent so a failure or
// an opt-out in one place never disables the others.
export interface HookIntegrationSettings {
    enabled: boolean          // master switch
    claudeHooks: boolean      // ~/.claude/settings.json  -> lifecycle events
    claudeStatusLine: boolean // ~/.claude/settings.json  -> official rate_limits
    codexNotify: boolean      // ~/.codex/config.toml     -> agent-turn-complete
}

export const DEFAULT_HOOK_INTEGRATION: HookIntegrationSettings = {
    enabled: false,
    claudeHooks: true,
    claudeStatusLine: true,
    codexNotify: true,
}

// Result of the last install attempt, surfaced in Settings so a silent
// failure can never masquerade as a working integration.
export interface HookTargetState {
    installed: boolean
    /** Command we are chaining to, when we wrapped a pre-existing entry. */
    wrapped?: string
    /**
     * Nothing was installed and nothing is wrong — the target does not apply to
     * this machine. Kept distinct from `error` so a user who simply does not
     * have Codex is not shown a warning about it.
     */
    skipped?: boolean
    /** Why the target was skipped, shown as neutral text rather than a fault. */
    skipReason?: string
    error?: string
}

export interface HookInstallState {
    claudeHooks: HookTargetState
    claudeStatusLine: HookTargetState
    codexNotify: HookTargetState
}

// ============================================
// Diff Review Types
// ============================================

// What the working tree is compared against.
//   'base-branch' — worktree branch vs the branch it forked from (agent review)
//   'head'        — uncommitted changes vs HEAD (classic git diff)
export type DiffBase = 'base-branch' | 'head'

export type DiffFileStatus = 'modified' | 'added' | 'deleted' | 'renamed'

export interface DiffFileSummary {
    path: string
    oldPath?: string
    status: DiffFileStatus
    additions: number
    deletions: number
    binary: boolean
}

export type DiffLineType = 'context' | 'add' | 'del'

export interface DiffLine {
    type: DiffLineType
    oldNumber: number | null
    newNumber: number | null
    content: string
}

export interface DiffHunk {
    header: string
    lines: DiffLine[]
}

export interface FileDiff {
    path: string
    oldPath?: string
    status: DiffFileStatus
    hunks: DiffHunk[]
    binary: boolean
    /** Set when the diff was truncated because the file changed too much. */
    truncated: boolean
}

export interface DiffSummary {
    base: DiffBase
    /** Human label of the comparison, e.g. 'main...feat/login'. */
    baseLabel: string
    files: DiffFileSummary[]
    /** null when Git could not count changes outside this folder. */
    outsideCount?: number | null
    totalAdditions: number
    totalDeletions: number
}

// ============================================
// AI Control API Types
// ============================================
//
// A local HTTP server (127.0.0.1 only, bearer token) that lets an AI agent open
// sessions in CLI Manager, type into them and read what they print — so the
// work happens in a terminal the user can watch and step into, instead of in
// a headless `claude -p` run nobody sees.

export function visibleAiControl(session: TerminalSession): AiControlInfo | undefined {
    return session.aiControl ?? (session.remote?.hostOwned ? session.hostAiControl : undefined)
}

export function aiControlTitle(session: TerminalSession): string | undefined {
    const host = session.remote?.hostOwned && session.hostAiControl
    if (host && session.remote) {
        const local = session.aiControl ? ` and ${session.aiControl.client} here` : ''
        return `AI connected — driven by ${host.client} on ${remoteHostLabel(session.remote.host)}${local}.`
    }
    if (session.aiControl) return `AI connected — driven by ${session.aiControl.client}. Turn the AI Control API off in Settings to end its access.`
    return undefined
}

export interface AiControlInfo {
    /** Who is driving the session, e.g. 'mcp' or a client-supplied name. */
    client: string
    since: number
}

export interface ControlApiSettings {
    enabled: boolean
    /** 0 picks a free port on every start — useful for tests, awkward for MCP config. */
    port: number
    /**
     * Sidebar folder that folders newly registered by the API go into, created
     * on first use. Empty puts them at the top level of the sidebar.
     */
    aiFolderName: string
}

export const DEFAULT_CONTROL_API: ControlApiSettings = {
    enabled: true,
    port: 47821,
    aiFolderName: 'AI Work',
}

/** What Settings shows: the server as it actually is, not as configured. */
export interface ControlApiState {
    running: boolean
    port: number | null
    url: string | null
    mcpUrl: string | null
    token: string
    /** File other tools read to discover url + token without copy-paste. */
    discoveryPath: string
    error?: string
}

/** Main -> renderer: the API changed the session list, a session's flags, or the workspace list. */
export type ControlApiSessionEvent = ControlApiSessionChange | ControlApiWorkspaceRemoved

/** A registration was removed — by the API, or because an ephemeral workspace lost its last session. */
export interface ControlApiWorkspaceRemoved {
    type: 'workspaceRemoved'
    workspaceId: string
}

export interface ControlApiSessionChange {
    type: 'opened' | 'closed' | 'updated' | 'focus'
    workspaceId: string
    sessionId: string
    /** Present on 'opened' / 'updated'. */
    session?: TerminalSession
    /** Present on 'opened' when the API registered a folder that was not a workspace yet. */
    workspace?: Workspace
    /** Present on 'opened' when the API created the sidebar folder the new workspace went into. */
    folder?: WorkspaceFolder
    /** 'opened': also select the new session in the main window. */
    focus?: boolean
    /** 'focus', or 'opened' with `focus`: the person asked for it (an alert, the Loop tab): it gets the keyboard. Else an AI did. */
    byPerson?: true
    /** 'focus': also switch the session to its terminal (the Loop tab's Autocron Chat sent a terminal-only command). */
    terminal?: { command?: string }
    /**
     * 'updated': the memo was written from outside the Mac's memo pad (the phone, decision 0009 amendment
     * 2026-12-02). The pad on screen takes `session`'s pages even when the window's copy looked the same.
     */
    memoWritten?: boolean
}

/** Environment variable every terminal gets, holding its own session id. */
export const SESSION_ID_ENV = 'CLIMANAGER_SESSION_ID'
/** Request header a session sets to the value of SESSION_ID_ENV, to say who is calling. */
export const CALLER_SESSION_HEADER = 'x-caller-session'

/**
 * Main -> renderer: answer to `terminal-create`. A terminal view draws
 * `snapshot` before any live output, then sends `terminal-attached` with
 * `attachToken`; output printed in between is held back until then.
 */
export interface TerminalAttachResult {
    /** The pty was already running: a new window on a live session. Never type its start command again. */
    existed: boolean
    /** Escape sequences that redraw the terminal's history and screen, or null when there is none. */
    snapshot: string | null
    /**
     * The size the snapshot was taken at. Resize the view to it before writing:
     * at another row count, history lands on screen where the next agent repaint erases it.
     */
    snapshotSize: { cols: number; rows: number } | null
    /** The snapshot may differ from the program's screen (terminalCopy); absent when it does not. */
    damage?: CopyDamage
    /** The size another Mac gave this session: the view draws it instead of its box's (decision 0024). */
    hostSize?: HostSize
    attachToken: number
}

export interface GridSize {
    cols: number
    rows: number
}

/** `lentTo`: a session of this Mac at the size of that Mac; absent for a session that runs on another Mac. */
export interface HostSize extends GridSize {
    lentTo?: string
}

export type FitHereReason = 'shown' | 'box' | 'focus' | 'asked'

export interface FitHereResult {
    fitted: boolean
    why?: 'nobody-here' | 'no-answer' | 'older-app' | 'refused' | 'bad-size'
}

/**
 * Origin the feedback relay presents to the Lasso Run ingest, and the host of the page URL a
 * report carries. The packaged renderer runs on file:// (Origin "null"), which the ingest rejects,
 * so reports leave through main with this fixed origin. It must equal the source's host_patterns —
 * it is a label for this app, not a site that resolves.
 */
export const FEEDBACK_RELAY_ORIGIN = 'https://desktop.climanager.solhun.com'

/** Renderer -> main: one HTTP request of the feedback widget, sent on its behalf (see FeedbackRelay). */
export interface FeedbackRelayRequest {
    url: string
    method: string
    headers: Record<string, string>
    body?: string
}

/** Main -> renderer: the ingest's answer, or `error` when the request never reached it. */
export interface FeedbackRelayResponse {
    status: number
    headers: Record<string, string>
    body: string
    error?: string
}

/**
 * Something that happened to a terminal, or to the window that shows terminals, kept so a
 * feedback report can say what led up to it ("the conversation vanished" after a renderer
 * crash, a program erasing the scrollback, a shell that exited with an error…).
 */
export type TerminalEventKind =
    /** A pty started. */
    | 'started'
    /** History saved by a previous run was laid down before the pty started. */
    | 'restored'
    /** A view attached to a pty that was already running: a renderer reload, a reopened window, a remount. */
    | 'reattached'
    /** The app took over a pty the terminal daemon kept running while the app was away (decision 0023). */
    | 'adopted'
    /** A view never confirmed it had drawn its snapshot; output was released without it. */
    | 'attach-timeout'
    /** The user cleared the terminal (Cmd+K). */
    | 'cleared'
    /**
     * The pty changed size, as `80x30→111x43`, with mirror buffer length / baseY deltas
     * (`len 2043→1987 baseY 2000→1944`) and, when non-zero, the pre-resize 60s CSI erase
     * stats folded onto the end (` · 60s cuu=… cudMax=… EL=… ED=…`). A run of them
     * (a window drag) collapses into one record from its first size/length/stats to its
     * last size/length. Rows that grow pull scrollback lines onto the screen, where a
     * TUI's next repaint erases them.
     */
    | 'resized'
    /** The program sent CSI 3 J, which deletes the scrollback — earlier conversation is gone. */
    | 'scrollback-erased'
    /**
     * The program wiped the whole screen row by row (Claude's `/compact` repaint) and the app moved the screen
     * into the scrollback first, with an ED2 of its own (rendering invariant 8) — that ED2 is in the erase stats.
     */
    | 'screen-saved'
    /**
     * The app fell behind on a daemon pty's output for the stall time, and the daemon dropped the oldest of what it
     * owed and kept a tail (keep-tail): this many bytes never reached the app's mirror or the view.
     */
    | 'output-gap'
    /** The program in the pty exited by itself. */
    | 'exited'
    /** The app closed the pty (session deleted or restarted). */
    | 'closed'
    /** Typed or sent from the phone page (Settings › Phone) — the detail says what, never the text. */
    | 'phone-input'
    /** A file opened from the phone page, or refused to it — its kind and size, never its path. */
    | 'phone-file'
    /** The renderer process died. Window-wide, not per terminal. */
    | 'renderer-gone'
    /** The renderer was reloaded after dying. */
    | 'renderer-reloaded'
    /** The renderer kept dying, so it was left down. */
    | 'renderer-reload-stopped'

export interface TerminalEventRecord {
    kind: TerminalEventKind
    /** ISO 8601. For a collapsed run, when it last happened. */
    at: string
    detail?: string
    /** The same event repeated within a few seconds, collapsed into one record. */
    count?: number
}

/** One terminal as the feedback widget reports it. */
export interface FeedbackTerminalState {
    sessionId: string
    /** A pty is running for it right now. */
    running: boolean
    size: { cols: number; rows: number } | null
    /** Lines in history plus screen. */
    historyLines: number
    lastOutputAt: string | null
    /** Read from the screen, so it works for sessions without agent hooks. */
    screen: 'busy' | 'awaiting-input' | 'idle'
    /** From agent hooks / heuristics, when the session runs an agent. */
    agentStatus: SessionStatus | null
    events: TerminalEventRecord[]
    /** The last lines of history and screen, with secrets and the home folder masked. */
    recentLines: string[]
    /** How many secrets were masked in `recentLines`. */
    maskedCount: number
    /** Recent 60s cursor-move and erase CSI counts (numbers only, no terminal text). */
    eraseStats?: string
}

/** Main -> renderer: what a feedback report carries about terminals. */
export interface FeedbackTerminalContext {
    appEvents: TerminalEventRecord[]
    /** Null when no terminal was identified, or its id is unknown to main. */
    terminal: FeedbackTerminalState | null
}

/**
 * How two sessions came to be related.
 * - opened: `from` opened `to` through the Control API, saying who it was (X-Caller-Session).
 * - connected: `from` first typed into `to` through the API (input, a conversation connect, a fork), saying who it was. Reads, waits and focus do not relate.
 * - manual: the user added it in the Related sessions dialog of `from`.
 * Terminal output never creates one: it is untrusted text.
 */
export type SessionRelationKind = 'opened' | 'connected' | 'manual'

/** The parent reply a fork was opened from; older relations have no anchor. */
export interface SessionRelationAnchor {
    turnTs: string | null
    turnIndex?: number
}

/**
 * Two sessions shown in each other's Related sessions dialog. At most one per
 * pair of sessions, whichever direction. Persisted, and dropped as soon as either session closes.
 */
export interface SessionRelation {
    from: string
    to: string
    kind: SessionRelationKind
    /** Epoch ms it was recorded. */
    at: number
    /** Present on a conversation fork: the reply in `from` that opened `to`. */
    anchor?: SessionRelationAnchor
    /**
     * `'api'`: a `manual` pair the relation edit API added (decision 0020). Tells it apart from a pair the
     * person dragged in, which is stored the same way — the API may take apart only what the API made.
     * `'other-mac'`: an `opened` pair read from another Mac's pty (`meta.openedBy`, decision 0024). Taken apart
     * through the API it stays, `dismissed`, so the next look does not bring it back; the API may add it again.
     */
    source?: 'api' | 'other-mac'
    /**
     * Moved up from a reply thread's pair when the session between them closed: the anchor is gone, but the API still
     * may not take it apart (`409 reply_thread`) — it did not make it.
     */
    fromReplyThread?: true
    /** Made by the app while a session between the two is away with its Mac; it goes when that session is back. */
    standIn?: true
    /**
     * The user removed it from the list. Kept so the next API call from the
     * same agent does not put it straight back; adding it by hand clears it.
     */
    dismissed?: boolean
}

/** Main -> renderer: what the Related sessions dialog shows about a session, read from main's screen copy. */
export interface SessionPeek {
    sessionId: string
    /** 'busy': output or a turn in progress. 'starting': no terminal yet, or a session on another machine that is not connected or still waits for its agent. 'exited': the shell ended. */
    state: 'busy' | 'idle' | 'starting' | 'exited'
    /** A question or permission prompt is waiting for someone. */
    awaitingInput: boolean
    agentsRun?: true
    /**
     * One line about the session, or '' when there is none. With an agent input box on screen it is
     * the agent's recap (`※ recap: …`) or nothing; otherwise the last row worth reading.
     */
    lastLine: string
    /** `lastLine` is the agent's recap — a sentence, not a raw row such as a prompt with a path. */
    lastLineIsRecap: boolean
    /** When the session last printed anything (ms since epoch, 0 = never) — the Board card's time. */
    lastOutputAt?: number
}

/**
 * What a session asks the user for, through the Control API's inbox.
 * - login: sign in somewhere (a browser login the agent cannot do itself)
 * - review: look at something the agent made (a page, a diff, a report)
 * - question: answer a question the agent is waiting on
 * - other: anything else that needs the user
 */
export type InboxKind = 'login' | 'review' | 'question' | 'other'

export const INBOX_KINDS: readonly InboxKind[] = ['login', 'review', 'question', 'other']

/**
 * One request in the inbox: a session that needs the user's hands. Kept by main
 * (InboxStore) in electron-store, so unread requests survive a restart. Deleted
 * when the session closes — a request with no session to go to is only noise.
 */
export interface InboxRequest {
    id: string
    /** The session that asked. Opening the request shows this session. `about-mac_…`: the app says it of a Mac (`macName`). */
    sessionId: string
    macName?: string
    kind: InboxKind
    /** One line, at most 200 characters, newlines folded into spaces. */
    text: string
    /** Page to open (login page, review page). Checked against the terminal link rules when clicked. */
    url?: string
    /** Epoch ms of the last time it was sent (a repeat of an unread request moves this forward). */
    at: number
    /** Epoch ms it was first sent. */
    createdAt: number
    /** Epoch ms it was read, or absent while unread. */
    readAt?: number
    /** X-Client-Name of the sender. */
    client: string
}

/**
 * Who a session notice goes to (decision 0025). Every list given is matched; a session in any of them is a target.
 * `all` reaches every session. Shell sessions (no agent in front) are never typed into, whatever the target says.
 */
export interface NoticeTarget {
    all?: true
    sessionIds?: string[]
    folderIds?: string[]
    tags?: string[]
    roles?: SessionWorkRole[]
}

/** Why a notice is not in a session yet; the delivery tries again on its next tick. */
export type NoticeWaitReason =
    | 'working'
    | 'awaiting_input'
    | 'input_busy'
    | 'starting'
    | 'no_agent'
    | 'not_running'
    | 'exited'
    | 'remote_disconnected'
    /** the app's copy of its screen has not caught up with the terminal */
    | 'screen_behind'
    | 'failed'

/** One push of a notice (or of its release line) into one session. */
export interface NoticePush {
    /** Epoch ms the line was submitted. Never typed again after this. */
    sentAt?: number
    /** Epoch ms a typed line remained in the box or could not be verified. Older apps use this to prevent duplicates. */
    leftAt?: number
    /** With leftAt, the app could establish neither submission nor that the line stayed in the box. */
    unconfirmed?: true
    /** Not typed yet, and why. Cleared once it goes. */
    pending?: { reason: NoticeWaitReason; since: number }
}

export interface NoticeSessionRecord extends NoticePush {
    /** Epoch ms the delivery first saw this session while the notice was in effect: an ended notice lists only these. */
    seenAt?: number
    /** First time the session read its notices through the Control API (GET /v1/notices?mine=1). */
    readAt?: number
    /** The release line, for a session the person chose when releasing. */
    release?: NoticePush
}

/** A notice typed once into each target session while it lasts (decision 0025). Kept by main (NoticeStore). */
export interface Notice {
    id: string
    /** What the person wrote, as written (one or more lines). */
    text: string
    requestReply?: boolean
    target: NoticeTarget
    /** Last day it is pushed, YYYY-MM-DD in this Mac's time zone (inclusive); null: until released. */
    until: string | null
    createdAt: number
    updatedAt: number
    /** X-Client-Name of the API caller, or "app". */
    client: string
    /** The API caller's session (X-Caller-Session), when one called. */
    createdBy?: string
    windowVersion?: number
    releasedAt?: number
    /** What the release line says after its prefix; absent: the notice's own text. */
    releaseText?: string
    /** Sessions the person chose to get the release line. */
    releaseTo?: string[]
    /** Per target session: pushed, waiting, read. A closed session's record goes with it. */
    sessions: Record<string, NoticeSessionRecord>
    /** Which Macs it is for (decision 0034): every one listed, this one, or these by id. Absent: made before that. */
    macs?: NoticeMacs
    /** Somebody chose `macs`; otherwise it follows the target when that is changed. */
    macsChosen?: true
    /** On a copy: the Mac it was made on has it no more, or not for this Mac. Kept unseen: sent again, it knows whom it reached. */
    droppedAt?: number
    /** Sessions the line went into whose record is not here any more, or that another Mac typed it into. */
    reached?: string[]
    /** Made on another Mac, which holds the original and is asked for every change. */
    origin?: { id: string; name: string }
    /** On a copy: ended on this Mac alone, when the Mac it was made on cannot be asked. */
    stoppedHere?: number
    /** On the original, by Mac id: which version that Mac took, and its sessions as it last said. */
    delivered?: Record<string, NoticeDelivered>
}

export type NoticeMacs = 'all' | 'this' | string[]

export interface NoticeDelivered {
    name: string
    /** The notice's `updatedAt` that Mac has. */
    version: number
    rows: NoticeSessionView[]
}

/** Another Mac a notice goes to, as its list shows it. */
export interface NoticeMacView {
    name: string
    /**
     * sent: it has the notice · waiting: it gets it when it answers · older: its app
     * cannot take one, this Mac types there · api_off_*: nothing goes there while that Control API is off.
     */
    state: 'sent' | 'waiting' | 'older' | 'needs_update' | 'api_off_here' | 'api_off_there'
}

/** What a notice's list shows for one session. */
export type NoticeSessionState = 'read' | 'sent' | 'left' | 'unknown' | 'pending' | 'skipped'

export interface NoticeSessionView {
    sessionId: string
    name: string
    workspaceName: string
    state: NoticeSessionState
    /** sent / left / unknown / read: when; pending: since when */
    at?: number
    sentAt?: number
    readAt?: number
    /** pending: why; skipped: why it is not typed there (a shell) */
    /** shell: never typed into · other_mac: the Mac it runs on types it · not_shown_there: that Mac does not list it. */
    reason?: NoticeWaitReason | 'shell' | 'other_mac' | 'not_shown_there'
    release?: { state: 'sent' | 'left' | 'unknown' | 'pending'; at: number; reason?: NoticeWaitReason }
    /** The other Mac it runs on, which typed it there. */
    mac?: string
}

/** The terminal daemon now running: `version` is the app that started it, null when that app was too old to note it. */
export interface PtyDaemonRunning {
    version: string | null
    startedAtMs: number
}

/** A notice as the Notices tab and the Control API read it: its status and every target session's state. */
export interface NoticeView {
    id: string
    text: string
    requestReply?: boolean
    target: NoticeTarget
    /** One line naming the target: "All sessions", "2 sessions · tag batch-1". */
    targetLabel: string
    until: string | null
    /** The prefix typed before the text: "[Notice · until 12-18]". */
    prefix: string
    status: 'active' | 'expired' | 'released'
    createdAt: number
    updatedAt: number
    client: string
    createdBy: string | null
    createdByName: string | null
    releasedAt: number | null
    releaseText: string | null
    sessions: NoticeSessionView[]
    /** The Mac it was made on, when that is another one. */
    from: string | null
    macs: NoticeMacView[]
}

/** What a Notices tab edit answers: done, or the same message the Control API would refuse with. */
export type NoticeCallResult = { ok: true } | { ok: false; message: string }

/** What the Notices tab sends to create or edit a notice. `until`: a date, or null for until released. */
export interface NoticeDraft {
    text: string
    requestReply?: boolean
    target: NoticeTarget
    macs?: NoticeMacs
    until: string | null
}

/**
 * A titled list of items with an optional deadline, usually for one project — shown in
 * the main header and paged with ‹ ›. It belongs to no session: a lead (or the user) makes
 * it, hands the work to sessions directly, and whoever finishes an item checks it, from
 * the header panel or the Control API. Closing a session leaves it alone. Kept by main
 * (ChecklistStore).
 */
export interface Checklist {
    id: string
    starred?: boolean
    tags?: string[]
    /** One line, at most 200 characters. */
    title: string
    /** The workspace (project) it is for. Absent when it is for none, or that workspace was removed. */
    workspaceId?: string
    /** Deadline of the whole checklist, a local calendar date YYYY-MM-DD. */
    due?: string
    /** In the order they were added; checking one does not move it. */
    items: ChecklistItem[]
    createdAt: number
    updatedAt: number
    /** Who made it: "app" from the header panel, else the Control API caller's X-Client-Name. */
    client: string
    /** The session that made it through the API (X-Caller-Session). */
    createdBy?: string
}

export interface ChecklistItem {
    id: string
    /** One line, at most 200 characters. */
    text: string
    /** Epoch ms it was checked, absent while unchecked. Checked is the "done" state. */
    doneAt?: number
    createdAt: number
    /** Who does it: a bot by name, or a session. A closed session's id stays (shown as closed). */
    assignee?: ChecklistAssignee
    /**
     * Work state while unchecked. Absent: planned. Never set together with doneAt —
     * done is doneAt (see src/shared/bots.ts itemState).
     */
    status?: 'working' | 'waiting' | 'needs_you' | 'canceled'
    /** What "done" means for this item. Several lines, at most 2,000 characters. */
    doneMeans?: string
    /** While waiting: what it waits on. One line, at most 200 characters. */
    wait?: string
    /** Local `YYYY-MM-DD` or `YYYY-MM-DD HH:MM` (src/shared/itemDue.ts). */
    due?: string
    /** The question set with needs_you. Kept after it is answered, so the answer reads against it. */
    ask?: ChecklistItemAsk
    /** The answer to `ask`; answering moves the item back to working. */
    /** `id` tells one answer from the next (two can share a millisecond); answers saved before it have none. */
    answer?: { id?: string; text: string; at: number; client: string; recordedInSession?: true; wake?: ChecklistAnswerWake }
    /** Epoch ms of the last work-state change (assignee, status, ask, answer, doneMeans, due). */
    updatedAt?: number
}

export type ChecklistAssignee = { kind: 'bot'; name: string } | { kind: 'session'; id: string }

/**
 * What became of telling the assignee about an answer: still under way (`pending`), the bot was woken (typed
 * into its session, or a session opened or resumed for it), the line was typed into the assignee session, or
 * it failed (`note`).
 */
export interface ChecklistAnswerWake {
    status: 'pending' | 'typed' | 'opened' | 'resumed' | 'failed'
    sessionId?: string
    note?: string
    at: number
    /** Failed before anything was typed: the same answer may be sent again. */
    resend?: true
}

export interface ChecklistItemAsk {
    /** Tells one question from the next, so an answer goes to the question it was written for. Asks saved before it have none. */
    id?: string
    text: string
    /** Quick replies, one line each, at most 5. */
    replies: string[]
    at: number
    /** The session that asked (X-Caller-Session). */
    by?: string
    /**
     * When the person marked it read: it no longer counts as waiting for a look, and can still be answered. A new question
     * starts unread. Null: unread, as another Mac says it; absent there, its app does not know of it.
     */
    readAt?: number | null
}

// ---------------------------------------------------------------------------
// Phone connection (Settings › Phone). The wire protocol the phone page speaks is
// in shared/phone.ts; these are the Electron side's settings and Settings view.
// ---------------------------------------------------------------------------

export interface PhoneMacOrderEntry {
    url: string
    name: string
    enabled: boolean
}

export interface PhoneMacItem extends PhoneMacOrderEntry {
    self: boolean
    fromTailscale: boolean
    online?: boolean
}

export interface PhoneSettings {
    enabled: boolean
    /** 127.0.0.1 port; `tailscale serve` forwards to it. 0 picks a free port (tests). */
    port: number
    macOrder?: PhoneMacOrderEntry[]
}

export const DEFAULT_PHONE: PhoneSettings = {
    enabled: false,
    port: 47830
}

export interface PhoneDeviceInfo {
    id: string
    label: string
    role: 'drive' | 'watch'
    createdAt: string
    lastSeenAt: string | null
}

export interface PhonePairingCode {
    code: string
    role: 'drive' | 'watch'
    expiresAt: string
}

/** What a phone's requests say about it (phone/phoneConnections.ts). */
export interface PhoneConnectionVisit {
    /** this Mac's Tailscale login for the owner, the paired name for a device */
    label: string
    kind: 'owner' | 'device'
    /** 'tailscale': through `tailscale serve`; 'local': straight to 127.0.0.1 — a USB cable (adb reverse) or this Mac */
    route: 'tailscale' | 'local'
    /** «Chrome · Android»; null when the User-Agent says nothing recognisable */
    browser: string | null
    role: 'drive' | 'watch'
}

/** A phone with the page open now. */
export interface PhoneConnection extends PhoneConnectionVisit {
    key: string
    /** when it connected (this time) */
    since: string
    lastSeen: string
    /** a socket (terminal or chat) is open now */
    live: boolean
}

/** What Settings › Phone and the sidebar badge show: the server as it is. */
export interface PhoneState {
    running: boolean
    port: number | null
    /** http://127.0.0.1:<port>/ — the page on this Mac */
    localUrl: string | null
    error?: string
    tailscale: {
        /** the CLI was found and answered */
        found: boolean
        /** this Mac's Tailscale login: a phone signed in to it gets in without a code */
        owner: string | null
        /** MagicDNS name, e.g. mac.tailnet.ts.net */
        dnsName: string | null
        /** installed and signed in but switched off: no phone reaches this Mac until it is turned on */
        stopped: boolean
    }
    /** https://<dnsName>/ once serve forwards to the port; null without a MagicDNS name */
    phoneUrl: string | null
    /** for the person to run — the app never runs it */
    serveCommand: string
    /** undoes `serveCommand` */
    serveOffCommand: string
    devices: PhoneDeviceInfo[]
    pairing: PhonePairingCode | null
    /** phones with a page open right now (an open socket or a request in the last minute) */
    connected: number
    /** those phones, oldest first — the owner's own phone over Tailscale too, which is never paired */
    connections: PhoneConnection[]
    /** devices that turned alerts on */
    pushDevices: number
    /** the alert key file is there but malformed: no alert goes out until it is restored or deleted */
    pushError?: string
    macs: PhoneMacItem[]
}

/** The Playground section when nothing was saved (2026-12-18: off — a person turns it on in Settings › Sidebar). */
export const SHOW_PLAYGROUND_DEFAULT = false
/** The Bots section when nothing was saved. */
export const SHOW_BOTS_DEFAULT = true

export function homeWorkspaceShown(settings: Pick<UserSettings, 'showHomeWorkspace'> | null | undefined, home?: Workspace): boolean {
    return settings?.showHomeWorkspace !== false || !!home?.sessions?.length
}

export function playgroundShown(settings: Pick<UserSettings, 'showPlayground'> | null | undefined): boolean {
    return settings?.showPlayground ?? SHOW_PLAYGROUND_DEFAULT
}

export function sessionStatusShown(settings: Pick<UserSettings, 'showSessionStatus'> | null | undefined): boolean {
    return settings?.showSessionStatus ?? true
}

export const TELL_PARENT_WHEN_DONE_DEFAULT = false

export function tellsParentWhenDone(settings: Pick<UserSettings, 'tellParentWhenDone'> | null | undefined): boolean {
    return settings?.tellParentWhenDone ?? TELL_PARENT_WHEN_DONE_DEFAULT
}

export function tellsWhenMacStops(settings: Pick<UserSettings, 'tellWhenMacStops'> | null | undefined): boolean {
    return settings?.tellWhenMacStops ?? true
}

export function botsShown(settings: Pick<UserSettings, 'showBots'> | null | undefined): boolean {
    return settings?.showBots ?? SHOW_BOTS_DEFAULT
}

export function asleepBotsShown(settings: Pick<UserSettings, 'showAsleepBots'> | null | undefined): boolean {
    return settings?.showAsleepBots ?? false
}

/** The bots taken off the sidebar — a saved value that is not a list of names reads as none. */
export function hiddenBotNames(settings: Pick<UserSettings, 'hiddenBots'> | null | undefined): string[] {
    const saved = settings?.hiddenBots
    return Array.isArray(saved) ? saved.filter((name): name is string => typeof name === 'string') : []
}

/**
 * The main header's buttons a person may hide (Settings › Sidebar › Header buttons, d5efaf86), left to right.
 * Settings is not one: it is the way back to this list. `sourceControl` reads `showSourceControl`, the switch
 * it had before (it also hides the split panes' Git button).
 */
export const HEADER_BUTTONS = [
    { id: 'aiBadge', label: 'AI mark' },
    { id: 'viewToggle', label: 'Terminal / Chat' },
    { id: 'checklists', label: 'Checklists' },
    { id: 'parentSession', label: 'Parent session' },
    { id: 'related', label: 'Related' },
    { id: 'searchFiles', label: 'Search Files' },
    { id: 'sourceControl', label: 'Source Control' },
    { id: 'reviewDiff', label: 'Review Diff' },
    { id: 'loop', label: 'Loop Dashboard' },
    { id: 'browser', label: 'Browser' },
    { id: 'plugins', label: 'Plugin panels' },
    { id: 'systemMonitor', label: 'System Monitor' },
    { id: 'notices', label: 'Notices' }
] as const
export type HeaderButtonId = (typeof HEADER_BUTTONS)[number]['id']

export function headerButtonShown(settings: Pick<UserSettings, 'hiddenHeaderButtons' | 'showSourceControl' | 'showAiBadge'>, id: HeaderButtonId): boolean {
    if (id === 'sourceControl') return settings.showSourceControl ?? true
    // the one button that starts hidden: an indicator, not a control (fb-1129 ba3e72b1)
    if (id === 'aiBadge') return settings.showAiBadge === true
    return !(Array.isArray(settings.hiddenHeaderButtons) && settings.hiddenHeaderButtons.includes(id))
}

/**
 * A plugin's own header button (review 11-30: the header's buttons are the person's to pick, and a plugin's page is one
 * of them). Each plugin with a page gets one, kept with the built-ins' switches as `plugin:<id>` — shown unless turned off.
 */
export const pluginHeaderButtonKey = (pluginId: string): string => `plugin:${pluginId}`

export function pluginHeaderButtonShown(settings: Pick<UserSettings, 'hiddenHeaderButtons'>, pluginId: string): boolean {
    return !(Array.isArray(settings.hiddenHeaderButtons) && settings.hiddenHeaderButtons.includes(pluginHeaderButtonKey(pluginId)))
}

export function withPluginHeaderButton<T extends Pick<UserSettings, 'hiddenHeaderButtons'>>(settings: T, pluginId: string, shown: boolean): T {
    const key = pluginHeaderButtonKey(pluginId)
    const hidden = (Array.isArray(settings.hiddenHeaderButtons) ? settings.hiddenHeaderButtons : []).filter((item) => item !== key)
    return { ...settings, hiddenHeaderButtons: shown ? hidden : [...hidden, key] }
}

/** The settings with `id` shown or hidden. */
export function withHeaderButton<T extends Pick<UserSettings, 'hiddenHeaderButtons' | 'showSourceControl' | 'showAiBadge'>>(settings: T, id: HeaderButtonId, shown: boolean): T {
    if (id === 'sourceControl') return { ...settings, showSourceControl: shown }
    if (id === 'aiBadge') return { ...settings, showAiBadge: shown }
    const hidden = (Array.isArray(settings.hiddenHeaderButtons) ? settings.hiddenHeaderButtons : []).filter((item) => item !== id)
    return { ...settings, hiddenHeaderButtons: shown ? hidden : [...hidden, id] }
}
