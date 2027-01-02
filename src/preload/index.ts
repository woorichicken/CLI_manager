import type { UsageList } from '../shared/usageList'
import type { ResourceAnswer, ResourceHistoryView, ResourceRange, ResourcesAtView, ResourcesNow } from '../shared/resources'
import type { OwnerAnswer, OwnerCronAction, OwnerCronChoices, OwnerCronDetail, OwnerMac, SharedWorkState } from '../shared/sharedCrons'
import type { SharedKind } from '../shared/sharedWork'
import { QUICK_REPLY_SOURCE_CHANNEL, type QuickReplySourceView } from '../shared/quickReplySource'
import { TEXT_HOOKS_CHANNEL, type OtherMacTextHooksAnswer, type TextHookInput, type TextHookResult, type TextHooksState } from '../shared/textHooks'
import type { ChecklistEdit, ChecklistSaved, WholeChecklist } from '../shared/sharedChecklists'
import type { InboxRow } from '../shared/sharedInbox'
import type { NewLoop, OwnerLoopAction } from '../shared/sharedLoops'
import type { WorktreeChanges, FitHereReason, FitHereResult, HostSize } from '../shared/types'
import type { BotMemoryView } from '../shared/botMemoryTidy'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { LocalClaudeAccountView } from '../shared/localClaudeAccount'
import type { NewRemoteSessionRequest, RemoteCodePreview, RemoteConnectionInfo, RemoteConversationChange } from '../shared/remoteSession'
import type { HostCatalogState } from '../shared/hostCatalog'
import { HOST_LOGIN_CHANNEL, type HostLoginEnded } from '../shared/terminalHostLogin'
import type { RemoteHost, RemoteHostCheckResult, RemoteHostInput, RemoteHostSaveResult } from '../shared/remoteHosts'
import type { GroupAddStep, GroupRemovePlan, MacGroupView, GroupShown } from '../shared/macGroup'
import { electronAPI } from '@electron-toolkit/preload'
import type { BrowserWindowState, BrowserWindowApi, BrowserZoomKey } from '../shared/browser'
import { Workspace, TerminalSession, UserSettings, IPCResult, SystemInfo, StatusCommandResult, LOOP_CHANNELS, LoopState, LoopSession, LoopDetectionConfig, LoopUpdatePayload, UsageSnapshot, AgentStatusUpdate, HookInstallState, HookIntegrationSettings, UsageAlertSettings, DiffBase, DiffSummary, FileDiff, SessionStatus, AgentStatusSource, ControlApiSettings, ControlApiState, ControlApiSessionEvent, SessionRelation, SessionFolder, SessionPeek, InboxRequest, NoticeView, NoticeDraft, NoticeCallResult, Checklist, TerminalAttachResult, FeedbackRelayRequest, FeedbackRelayResponse, FeedbackTerminalContext, SessionScreenStatusMessage, SESSION_SCREEN_STATUS_CHANNEL, AppPageTabWithStatus, APP_PAGE_TAB_OPEN_CHANNEL, SETTINGS_CHANGED_CHANNEL, type SettingsChangedEvent } from '../shared/types'
import { CRON_CHANNELS, CronInput, CronOpenTerminal, CronRun, CronSaveResult, CronState, CronView } from '../shared/autocron'
import type { StarMoveResult, StarReach, StarredMessage, StarReopenResult, StarResult, StarTurnRef } from '../shared/stars'
import { YOUR_TURN_CHANNEL, type EndedTurn, type TurnsChecked, type YourTurnMarks } from '../shared/yourTurn'
import type { ClosedMemo } from '../shared/closedMemos'
import type { MemoStars } from '../shared/memoStars'
import type { AgentConversationList, AgentConversationConnectInput, AgentConversationConnectResult, AgentConversationFailure, AttachResult, BackgroundTaskList, ChatCommand, ChatForkRequest, ChatForkResult, ChatThread, ChatThreadEntry, ChatSendOptions, ChatSendResult, DraftFromTerminalResult, DraftToTerminalResult, LocalPreview, RemoteFileResult, ConversationReadOptions, ConversationSnapshot, InterruptResult, PromptAnswer, PromptAnswerResult } from '../shared/conversation'
import type { PhoneMacOrderEntry, PhoneState, PtyDaemonRunning } from '../shared/types'
import { ENDED_SESSIONS_CHANNEL, SESSION_RESTORED_CHANNEL, type EndedSessionRow, type RestoredSession } from '../shared/endedSessions'
import { PHONE_ENDED_SESSION_CHANNEL, type PhoneEndedSession, type PhoneTestPushResult } from '../shared/phone'
import type { DocPreviewOpenResult } from '../shared/docPreview'
import type { KeyPress } from '../shared/shortcutKeys'
import type { ShellLineRequest, ShellLineResult } from '../shared/shellLine'
import type { ChatMac, OpenOnMacResult } from '../shared/macMention'
import type { ShellPeek } from '../shared/terminalStyle'
import type { BotDetails, BotProfileChange, BotSaveResult, BotTextName, BotView } from '../shared/bots'
import type { RemoteBotActionResult, RemoteBotDetails, RemoteBotHost, RemoteBotOpenResult } from '../shared/remoteBots'
import type { RemoteBotAnswerResult, RemoteBotItems } from '../shared/botItems'
import type { PluginApprovalResult, PluginInstallProgress, PluginInstallMac, PluginInstallChoice, PluginInstallOutcome, PluginActionResult, PluginBrowseResult, PluginBrowseSort, PluginCallResult, PluginFeedbackList, PluginFeedbackResult, PluginFeedbackSaveInput, PluginInstallPreview, PluginMentionGroup, PluginPanelOpenResult, PluginPreviewResult, PluginsOverview } from '../shared/plugins'
import type { SessionTabsState } from '../shared/sessionTabs'
import type { AgentCli, AgentCliStatuses, GettingStartedState } from '../shared/gettingStarted'
import type { OnboardingFinish, OnboardingState, SkillInstallResult } from '../shared/onboarding'
import type { DictationCancelReason, DictationEvent, DictationLocalesResult, DictationOutcome, DictationStartContext, DictationStartResult, DictationStatus } from '../shared/dictation'

// Custom APIs for renderer
const browser: BrowserWindowApi = {
    shown: (id) => ipcRenderer.invoke('browser-shown', id),
    extensions: (action, id, anchor) => ipcRenderer.invoke('browser-extensions', action, id, anchor),
    onExtensionToolbarChanged: (listener) => {
        const wrapped = () => listener()
        ipcRenderer.on('browser-extension-toolbar-changed', wrapped)
        return () => ipcRenderer.removeListener('browser-extension-toolbar-changed', wrapped)
    },
    state: () => ipcRenderer.invoke('browser-state'),
    onState: (listener) => {
        const wrapped = (_event: Electron.IpcRendererEvent, state: BrowserWindowState): void => listener(state)
        ipcRenderer.on('browser-state', wrapped)
        return () => ipcRenderer.removeListener('browser-state', wrapped)
    },
    open: (url) => ipcRenderer.invoke('browser-open', url),
    close: (id) => ipcRenderer.invoke('browser-close', id),
    select: (id) => ipcRenderer.invoke('browser-select', id),
    navigate: (id, url) => ipcRenderer.invoke('browser-navigate', id, url),
    history: (id, direction) => ipcRenderer.invoke('browser-history', id, direction),
    assign: (id, sessionId) => ipcRenderer.invoke('browser-assign', id, sessionId),
    release: (id) => ipcRenderer.invoke('browser-release', id),
    setTags: (id, tags) => ipcRenderer.invoke('browser-tags', id, tags),
    rename: (id, name) => ipcRenderer.invoke('browser-rename', id, name),
    attach: (id, webContentsId) => ipcRenderer.invoke('browser-attach', id, webContentsId),
    pick: (id) => ipcRenderer.invoke('browser-pick', id),
    cancelPick: (id) => ipcRenderer.invoke('browser-cancel-pick', id),
    zoom: (id, factor) => ipcRenderer.invoke('browser-zoom', id, factor),
    onZoomKey: (listener) => {
        const wrapped = (_event: Electron.IpcRendererEvent, request: BrowserZoomKey): void => listener(request)
        ipcRenderer.on('browser-zoom-key', wrapped)
        return () => ipcRenderer.removeListener('browser-zoom-key', wrapped)
    },
    onEscape: (listener) => {
        const wrapped = (_event: Electron.IpcRendererEvent, id: string): void => listener(id)
        ipcRenderer.on('browser-escape', wrapped)
        return () => ipcRenderer.removeListener('browser-escape', wrapped)
    },
    cookieSources: (hostname) => ipcRenderer.invoke('browser-cookie-sources', hostname),
    importCookies: (sourceId, domains) => ipcRenderer.invoke('browser-import-cookies', sourceId, domains),
    clearCookies: () => ipcRenderer.invoke('browser-clear-cookies'),
    loginHint: (tabId) => ipcRenderer.invoke('browser-login-hint', tabId),
    loginHintSettings: () => ipcRenderer.invoke('browser-login-hint-settings'),
    setLoginHintEnabled: (enabled) => ipcRenderer.invoke('browser-login-hint-enabled', enabled),
    dismissLoginHint: (tabId, hintId) => ipcRenderer.invoke('browser-login-hint-dismiss', tabId, hintId),
    useLoginHint: (tabId, hintId, sourceId) => ipcRenderer.invoke('browser-login-hint-use', tabId, hintId, sourceId),
    suggest: (query) => ipcRenderer.invoke('browser-suggest', query),
    clearVisits: () => ipcRenderer.invoke('browser-clear-visits')
}

const api = {
    browser,
    getWorkspaces: (restoring?: boolean): Promise<Workspace[]> => ipcRenderer.invoke('get-workspaces', restoring),
    onWorktreesChanged: (callback: (changes: WorktreeChanges) => void) => {
        const listener = (_: unknown, changes: WorktreeChanges) => callback(changes)
        ipcRenderer.on('worktrees-changed', listener)
        return () => ipcRenderer.removeListener('worktrees-changed', listener)
    },
    onWorkspaceReadDelay: (callback: (data: { folder: string; retry: boolean; treesDone?: boolean }) => void) => {
        const listener = (_: unknown, data: { folder: string; retry: boolean; treesDone?: boolean }) => callback(data)
        ipcRenderer.on('workspace-read-delay', listener)
        return () => ipcRenderer.removeListener('workspace-read-delay', listener)
    },
    syncWorktreeWorkspaces: (onlyFolder?: string, mode: 'saved' | 'reload' = 'reload'): Promise<IPCResult<{ imported: number; removed: number; updated: number }>> =>
        ipcRenderer.invoke('sync-worktree-workspaces', onlyFolder, mode),
    addWorkspace: (): Promise<IPCResult<Workspace> | null> => ipcRenderer.invoke('add-workspace'),
    remoteCodePreview: (workspaceId: string): Promise<RemoteCodePreview | null> => ipcRenderer.invoke('remote-code-preview', workspaceId),
    cancelRemoteCode: (id: string): void => ipcRenderer.send('remote-code-cancel', id),
    addSession: (workspaceId: string, type: 'regular' | 'worktree', branchName?: string, initialCommand?: string, sessionName?: string, templateId?: string, remote?: NewRemoteSessionRequest): Promise<IPCResult<TerminalSession> | null> => ipcRenderer.invoke('add-session', workspaceId, type, branchName, initialCommand, sessionName, templateId, remote),
    // Remote sessions (decision 0018): the line that starts the terminal's ssh launcher, and the ssh config's hosts.
    getRemoteLaunchCommand: (sessionId: string): Promise<string | undefined> => ipcRenderer.invoke('get-remote-launch-command', sessionId),
    listSshHosts: (): Promise<string[]> => ipcRenderer.invoke('list-ssh-hosts'),
    // Settings › Remote hosts (decision 0021): the app's own list; saved through these calls, not Settings' Save.
    listRemoteHosts: (): Promise<RemoteHost[]> => ipcRenderer.invoke('remote-hosts-list'),
    getClosedHereSessions: (): Promise<import('../shared/types').ClosedHereSession[]> => ipcRenderer.invoke('closed-here-list'),
    restoreClosedHere: (id: string): Promise<import('../shared/types').ClosedHereResult> => ipcRenderer.invoke('closed-here-restore', id),
    getSessionLinkTargets: (): Promise<import('../shared/types').SessionLinkTargets> => ipcRenderer.invoke('session-link-targets'),
    onClosedHereChanged: (callback: () => void): (() => void) => {
        const handler = (): void => callback()
        ipcRenderer.on('closed-here-changed', handler)
        return () => ipcRenderer.removeListener('closed-here-changed', handler)
    },
    getSessionsFromOtherMacs: (): Promise<{ enabled: boolean; dismissed: string[] }> => ipcRenderer.invoke('sessions-from-other-macs-get'),
    setSessionsFromOtherMacs: (enabled: boolean): Promise<{ enabled: boolean; dismissed: string[] }> => ipcRenderer.invoke('sessions-from-other-macs-set', enabled),
    onSessionsFromOtherMacsChanged: (callback: (enabled: boolean) => void): (() => void) => {
        const handler = (_: unknown, enabled: boolean): void => callback(enabled === true)
        ipcRenderer.on('sessions-from-other-macs-changed', handler)
        return () => ipcRenderer.removeListener('sessions-from-other-macs-changed', handler)
    },
    getBotWebhooks: () => ipcRenderer.invoke('bot-webhooks-get'),
    changeBotWebhooks: (change: import('../shared/botWebhooks').BotWebhookChange) => ipcRenderer.invoke('bot-webhooks-change', change),
    onBotWebhooksChanged: (callback: () => void) => {
        const handler = () => callback()
        ipcRenderer.on('bot-webhooks-changed', handler)
        return () => ipcRenderer.removeListener('bot-webhooks-changed', handler)
    },
    // Settings › Agents «Claude account on this Mac» (decision 0021): a name only, saved through these calls.
    getLocalClaudeAccount: (): Promise<LocalClaudeAccountView> => ipcRenderer.invoke('local-claude-account-get'),
    setLocalClaudeAccount: (input: { mode: 'none' } | { mode: 'fixed'; name: string }): Promise<{ ok: true; view: LocalClaudeAccountView } | { ok: false }> =>
        ipcRenderer.invoke('local-claude-account-set', input),
    onLocalClaudeAccountChanged: (callback: (view: LocalClaudeAccountView) => void): (() => void) => {
        const handler = (_: unknown, view: LocalClaudeAccountView): void => callback(view)
        ipcRenderer.on('local-claude-account-changed', handler)
        return () => ipcRenderer.removeListener('local-claude-account-changed', handler)
    },
    addRemoteHost: (input: RemoteHostInput): Promise<RemoteHostSaveResult> => ipcRenderer.invoke('remote-hosts-add', input),
    updateRemoteHost: (id: string, input: RemoteHostInput): Promise<RemoteHostSaveResult> => ipcRenderer.invoke('remote-hosts-update', id, input),
    removeRemoteHost: (id: string): Promise<boolean> => ipcRenderer.invoke('remote-hosts-remove', id),
    getMacGroup: (): Promise<MacGroupView> => ipcRenderer.invoke('mac-group-get'),
    confirmMacGroup: (macIds: string[], shown: GroupShown): Promise<{ ok: true } | { ok: false; message: string }> => ipcRenderer.invoke('mac-group-confirm', macIds, shown),
    startAddMac: (address: string, newKey?: boolean): Promise<GroupAddStep> => ipcRenderer.invoke('mac-add-start', address, newKey),
    signInToMac: (cols: number, rows: number): Promise<boolean> => ipcRenderer.invoke('mac-add-sign-in', cols, rows),
    typeToMac: (data: string): void => ipcRenderer.send('mac-add-type', data),
    lookAtMac: (): Promise<GroupAddStep> => ipcRenderer.invoke('mac-add-look'),
    confirmAddMac: (): Promise<{ ok: true } | { ok: false; message: string; changed?: true }> => ipcRenderer.invoke('mac-add-confirm'),
    cancelAddMac: (): Promise<void> => ipcRenderer.invoke('mac-add-cancel'),
    onMacSignIn: (callback: (said: { data?: string; signedIn?: boolean }) => void): (() => void) => {
        const handler = (_: unknown, said: { data?: string; signedIn?: boolean }): void => callback(said)
        ipcRenderer.on('mac-sign-in', handler)
        return () => ipcRenderer.removeListener('mac-sign-in', handler)
    },
    planMacRemoval: (macId: string): Promise<GroupRemovePlan | null> => ipcRenderer.invoke('mac-group-remove-plan', macId),
    removeFromMacGroup: (macId: string, shown: GroupRemovePlan): Promise<{ ok: true } | { ok: false; message: string }> => ipcRenderer.invoke('mac-group-remove', macId, shown),
    stopWaitingForMac: (macId: string): Promise<void> => ipcRenderer.invoke('mac-group-stop-waiting', macId),
    makeMacLogins: (macId: string): Promise<{ ok: true } | { ok: false; message: string }> => ipcRenderer.invoke('mac-group-make-logins', macId),
    macGroupNotNow: (): Promise<void> => ipcRenderer.invoke('mac-group-not-now'),
    onMacGroupChanged: (callback: () => void): (() => void) => {
        const handler = (): void => callback()
        ipcRenderer.on('mac-group-changed', handler)
        return () => ipcRenderer.removeListener('mac-group-changed', handler)
    },
    listChatMacs: (): Promise<ChatMac[]> => ipcRenderer.invoke('chat-macs'),
    openChatOnMac: (sessionId: string, macId: string, task: string): Promise<OpenOnMacResult> => ipcRenderer.invoke('chat-open-on-mac', sessionId, macId, task),
    checkRemoteHost: (id: string): Promise<RemoteHostCheckResult> => ipcRenderer.invoke('remote-hosts-check', id),
    onRemoteHostsChanged: (callback: (hosts: RemoteHost[]) => void): (() => void) => {
        const handler = (_: unknown, hosts: RemoteHost[]): void => callback(hosts)
        ipcRenderer.on('remote-hosts-changed', handler)
        return () => ipcRenderer.removeListener('remote-hosts-changed', handler)
    },
    listRemoteTmuxSessions: (host: string): Promise<{ sessions: Array<{ socket: 'climanager' | 'default'; name: string; attached: number; created: number }>; error?: string }> =>
        ipcRenderer.invoke('list-remote-tmux-sessions', host),
    getRemoteSessionStates: (): Promise<Record<string, RemoteConnectionInfo>> => ipcRenderer.invoke('get-remote-session-states'),
    remoteRetryNow: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('remote-retry-now', sessionId),
    getSharedWork: <K extends SharedKind>(kind: K): Promise<SharedWorkState<K>> => ipcRenderer.invoke('shared-work-get', kind),
    onSharedWork: (callback: () => void) => {
        const handler = () => callback()
        ipcRenderer.on('shared-work-changed', handler)
        return () => ipcRenderer.removeListener('shared-work-changed', handler)
    },
    actOnOwnerLoop: (macId: string, loopId: string, action: OwnerLoopAction, rev?: string): Promise<OwnerAnswer<null>> => ipcRenderer.invoke('shared-loop-act', macId, loopId, action, rev),
    createOwnerLoop: (macId: string, loop: NewLoop): Promise<OwnerAnswer<null>> => ipcRenderer.invoke('shared-loop-create', macId, loop),
    getOwnerChecklist: (macId: string, id: string): Promise<OwnerAnswer<WholeChecklist>> => ipcRenderer.invoke('shared-checklist-whole', macId, id),
    editOwnerChecklist: (macId: string, id: string, edit: ChecklistEdit, rev?: string): Promise<OwnerAnswer<ChecklistSaved | null>> => ipcRenderer.invoke('shared-checklist-edit', macId, id, edit, rev),
    getOwnerCron: (macId: string, cronId: string): Promise<OwnerAnswer<OwnerCronDetail>> => ipcRenderer.invoke('shared-cron-detail', macId, cronId),
    actOnOwnerCron: (macId: string, cronId: string, action: OwnerCronAction, rev: string): Promise<OwnerAnswer<null>> => ipcRenderer.invoke('shared-cron-act', macId, cronId, action, rev),
    saveOwnerCron: (macId: string, cronId: string | null, input: CronInput, rev?: string): Promise<OwnerAnswer<OwnerCronDetail>> => ipcRenderer.invoke('shared-cron-save', macId, cronId, input, rev),
    getOwnerCronChoices: (macId: string): Promise<OwnerAnswer<OwnerCronChoices>> => ipcRenderer.invoke('shared-cron-choices', macId),
    openOwnerCronRun: (macId: string, cronId: string, runId: string): Promise<OwnerAnswer<string>> => ipcRenderer.invoke('shared-cron-open-run', macId, cronId, runId),
    getHostCatalog: (): Promise<HostCatalogState> => ipcRenderer.invoke('host-catalog-get'),
    retryHostCatalog: (): Promise<HostCatalogState> => ipcRenderer.invoke('host-catalog-retry'),
    onHostCatalog: (callback: (state: HostCatalogState) => void): (() => void) => {
        const handler = (_: unknown, state: HostCatalogState): void => callback(state)
        ipcRenderer.on('host-catalog-changed', handler)
        return () => ipcRenderer.removeListener('host-catalog-changed', handler)
    },
    remoteNetworkOnline: (): void => ipcRenderer.send('remote-network-online'),
    onRemoteConversation: (callback: (data: RemoteConversationChange[]) => void): (() => void) => {
        const handler = (_: unknown, data: RemoteConversationChange[]): void => callback(data)
        ipcRenderer.on('remote-conversation', handler)
        return () => ipcRenderer.removeListener('remote-conversation', handler)
    },
    onRemoteSessionState: (callback: (data: { sessionId: string; info: RemoteConnectionInfo | null }) => void): (() => void) => {
        const handler = (_: unknown, data: { sessionId: string; info: RemoteConnectionInfo | null }): void => callback(data)
        ipcRenderer.on('remote-session-state', handler)
        return () => ipcRenderer.removeListener('remote-session-state', handler)
    },
    addWorktreeWorkspace: (parentWorkspaceId: string, branchName: string): Promise<IPCResult<Workspace>> => ipcRenderer.invoke('add-worktree-workspace', parentWorkspaceId, branchName),
    removeWorkspace: (id: string, deleteBranch?: boolean): Promise<boolean | { notice: string } | { error: string }> => ipcRenderer.invoke('remove-workspace', id, deleteBranch ?? true),
    removeSession: (workspaceId: string, sessionId: string): Promise<boolean> => ipcRenderer.invoke('remove-session', workspaceId, sessionId),
    endSessionWithUndo: (workspaceId: string, sessionId: string): Promise<boolean> => ipcRenderer.invoke('end-session-with-undo', workspaceId, sessionId),
    openAppLogFolder: (): Promise<boolean> => ipcRenderer.invoke('app-log-open-folder'),
    undoSessionEnd: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('undo-session-end', sessionId),
    getTerminalHostLoginEnded: (): Promise<HostLoginEnded | null> => ipcRenderer.invoke('get-terminal-host-login-ended'),
    onTerminalHostLoginEnded: (callback: (ended: HostLoginEnded | null) => void) => {
        const listener = (_e: unknown, ended: HostLoginEnded | null) => callback(ended)
        ipcRenderer.on(HOST_LOGIN_CHANNEL, listener)
        return () => ipcRenderer.removeListener(HOST_LOGIN_CHANNEL, listener)
    },
    endAllAndReopen: (): Promise<void> => ipcRenderer.invoke('end-all-and-reopen'),
    getEndedSessions: (): Promise<EndedSessionRow[]> => ipcRenderer.invoke('get-ended-sessions'),
    onEndedSessionsChanged: (callback: (rows: EndedSessionRow[]) => void) => {
        const listener = (_e: unknown, rows: EndedSessionRow[]) => callback(rows)
        ipcRenderer.on(ENDED_SESSIONS_CHANNEL, listener)
        return () => ipcRenderer.removeListener(ENDED_SESSIONS_CHANNEL, listener)
    },
    onSessionRestored: (callback: (restored: RestoredSession) => void) => {
        const listener = (_e: unknown, restored: RestoredSession) => callback(restored)
        ipcRenderer.on(SESSION_RESTORED_CHANNEL, listener)
        return () => ipcRenderer.removeListener(SESSION_RESTORED_CHANNEL, listener)
    },
    renameSession: (workspaceId: string, sessionId: string, newName: string): Promise<true | { error: string }> => ipcRenderer.invoke('rename-session', workspaceId, sessionId, newName),
    reorderSessions: (workspaceId: string, sessionIds: string[]): Promise<boolean> => ipcRenderer.invoke('reorder-sessions', workspaceId, sessionIds),
    updateSessionMemo: (workspaceId: string, sessionId: string, memo: string, morePages?: string[], seen?: string[], from?: number[]): Promise<boolean> => ipcRenderer.invoke('update-session-memo', workspaceId, sessionId, memo, morePages, seen, from),
    starMemoPage: (sessionId: string, pages: string[], index: number, on: boolean): Promise<MemoStars | null> => ipcRenderer.invoke('star-memo-page', sessionId, pages, index, on),
    onMemoStarred: (callback: (starred: { sessionId: string; stars: MemoStars }) => void) => {
        const listener = (_event: unknown, starred: { sessionId: string; stars: MemoStars }) => callback(starred)
        ipcRenderer.on('memo-starred', listener)
        return () => ipcRenderer.removeListener('memo-starred', listener)
    },
    reorderWorkspaces: (workspaceIds: string[]): Promise<boolean> => ipcRenderer.invoke('reorder-workspaces', workspaceIds),
    togglePinWorkspace: (workspaceId: string): Promise<boolean> => ipcRenderer.invoke('toggle-pin-workspace', workspaceId),
    togglePinSession: (workspaceId: string, sessionId: string): Promise<boolean> => ipcRenderer.invoke('toggle-pin-session', workspaceId, sessionId),
    setSessionsPutAway: (sessionIds: string[], group: string | null): Promise<string[]> => ipcRenderer.invoke('set-sessions-put-away', sessionIds, group),
    /** Sets a session's role and/or tags (decision 0015). Omitted keys stay; `role: null` clears. Returns the reason when refused. */
    setSessionLabels: (sessionId: string, change: { role?: string | null; tags?: string[] }): Promise<{ role: string | null; tags: string[] } | { error: string }> =>
        ipcRenderer.invoke('set-session-labels', sessionId, change),
    getFolders: (): Promise<any[]> => ipcRenderer.invoke('get-folders'),
    createFolder: (name: string): Promise<any> => ipcRenderer.invoke('create-folder', name),
    renameFolder: (folderId: string, newName: string): Promise<boolean> => ipcRenderer.invoke('rename-folder', folderId, newName),
    removeFolder: (folderId: string): Promise<boolean> => ipcRenderer.invoke('remove-folder', folderId),
    toggleFolderExpanded: (folderId: string): Promise<boolean> => ipcRenderer.invoke('toggle-folder-expanded', folderId),
    setFoldersExpanded: (folderIds: string[], expanded: boolean): Promise<boolean> => ipcRenderer.invoke('set-folders-expanded', folderIds, expanded),
    moveWorkspaceToFolder: (workspaceId: string, folderId: string | null): Promise<boolean> => ipcRenderer.invoke('move-workspace-to-folder', workspaceId, folderId),
    reorderFolders: (folderIds: string[]): Promise<boolean> => ipcRenderer.invoke('reorder-folders', folderIds),
    createPlayground: (): Promise<Workspace | null> => ipcRenderer.invoke('create-playground'),

    // Settings
    getSettings: (): Promise<UserSettings> => ipcRenderer.invoke('get-settings'),
    addHideRule: (rule: import('../shared/chatVisibility').HideRule): Promise<boolean> => ipcRenderer.invoke('add-hide-rule', rule),
    saveSettings: (settings: UserSettings): Promise<boolean> => ipcRenderer.invoke('save-settings', settings),
    onSettingsChanged: (callback: (event: SettingsChangedEvent) => void): (() => void) => {
        const handler = (_: unknown, event: SettingsChangedEvent): void => callback(event)
        ipcRenderer.on(SETTINGS_CHANGED_CHANNEL, handler)
        return () => ipcRenderer.removeListener(SETTINGS_CHANGED_CHANNEL, handler)
    },
    ptyDaemonRunning: (): Promise<PtyDaemonRunning | null> => ipcRenderer.invoke('pty-daemon-running'),
    ptyDaemonKeptCount: (): Promise<number | null> => ipcRenderer.invoke('pty-daemon-kept-count'),
    onTerminalHostWaiting: (id: string, callback: (waiting: boolean) => void): (() => void) => {
        const channel = `terminal-host-waiting-${id}`
        const listener = (_e: unknown, waiting: boolean): void => callback(waiting)
        ipcRenderer.on(channel, listener)
        return () => ipcRenderer.removeListener(channel, listener)
    },
    startFreshTerminal: (id: string): Promise<void> => ipcRenderer.invoke('terminal-start-fresh', id),
    ptyDaemonEndKept: (): Promise<boolean> => ipcRenderer.invoke('pty-daemon-end-kept'),
    ptyDaemonLegacyCount: (): Promise<number> => ipcRenderer.invoke('pty-daemon-legacy-count'),
    ptyDaemonEndLegacy: (): Promise<boolean> => ipcRenderer.invoke('pty-daemon-end-legacy'),
    checkGitConfig: (): Promise<{ username: string; email: string } | null> => ipcRenderer.invoke('check-git-config'),
    checkTools: (): Promise<{ git: boolean; gh: boolean; brew: boolean }> => ipcRenderer.invoke('check-tools'),
    getAppVersion: (): Promise<string> => ipcRenderer.invoke('get-app-version'),
    feedbackRelay: (request: FeedbackRelayRequest): Promise<FeedbackRelayResponse> => ipcRenderer.invoke('feedback-relay', request),
    feedbackTerminalContext: (sessionId: string | null): Promise<FeedbackTerminalContext> => ipcRenderer.invoke('feedback-terminal-context', sessionId),
    shellPeek: (sessionId: string): Promise<ShellPeek> => ipcRenderer.invoke('shell-peek', sessionId),
    sendShellLine: (sessionId: string, request: ShellLineRequest): Promise<ShellLineResult> => ipcRenderer.invoke('shell-send-line', sessionId, request),
    interruptShell: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('shell-interrupt', sessionId),
    reportFeedbackMode: (on: boolean): void => ipcRenderer.send('feedback-mode', on),
    setHeaderCompact: (compact: boolean): void => ipcRenderer.send('window-header-compact', compact),

    // Templates
    getTemplates: (): Promise<any[]> => ipcRenderer.invoke('get-templates'),
    saveTemplates: (templates: any[]): Promise<boolean> => ipcRenderer.invoke('save-templates', templates),

    // Getting started card + built-in agent rows (fb-1120b)
    gettingStartedGet: (): Promise<GettingStartedState | null> => ipcRenderer.invoke('getting-started-get'),
    gettingStartedBegin: (): Promise<GettingStartedState | null> => ipcRenderer.invoke('getting-started-begin'),
    gettingStartedDismiss: (): Promise<GettingStartedState | null> => ipcRenderer.invoke('getting-started-dismiss'),
    gettingStartedCheck: (): Promise<GettingStartedState | null> => ipcRenderer.invoke('getting-started-check'),
    onboardingGet: (): Promise<OnboardingState> => ipcRenderer.invoke('onboarding-get'),
    onboardingFinish: (finish: OnboardingFinish): Promise<{ onboarding: OnboardingState; gettingStarted: GettingStartedState | null }> => ipcRenderer.invoke('onboarding-finish', finish),
    onboardingWhatsNewSeen: (ids: string[]): Promise<OnboardingState> => ipcRenderer.invoke('onboarding-whats-new-seen', ids),
    onboardingAiStatus: (agent: AgentCli): Promise<{ apiOn: boolean; skillPath: string | null }> => ipcRenderer.invoke('onboarding-ai-status', agent),
    onboardingInstallSkill: (agent: AgentCli): Promise<SkillInstallResult> => ipcRenderer.invoke('onboarding-install-skill', agent),
    onboardingPickFolder: (): Promise<string | null> => ipcRenderer.invoke('onboarding-pick-folder'),
    onboardingAddFolder: (path: string): Promise<IPCResult<{ workspace: Workspace; added: boolean }>> => ipcRenderer.invoke('onboarding-add-folder', path),
    agentCliStatus: (): Promise<AgentCliStatuses> => ipcRenderer.invoke('agent-cli-status'),

    // Split Terminal View
    openFullscreenTerminal: (sessionIds: string[]): Promise<boolean> => ipcRenderer.invoke('open-fullscreen-terminal', sessionIds),
    syncGridSessions: (sessionIds: string[]): Promise<boolean> => ipcRenderer.invoke('sync-grid-sessions', sessionIds),
    onGridSessionsUpdated: (callback: (sessionIds: string[]) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, sessionIds: string[]) => callback(sessionIds)
        ipcRenderer.on('grid-sessions-updated', handler)
        return () => ipcRenderer.removeListener('grid-sessions-updated', handler)
    },
    onGridViewStateChanged: (callback: (isOpen: boolean, sessionIds: string[]) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, isOpen: boolean, sessionIds: string[]) => callback(isOpen, sessionIds)
        ipcRenderer.on('grid-view-state-changed', handler)
        return () => ipcRenderer.removeListener('grid-view-state-changed', handler)
    },

    // Loop Dashboard
    promoteToLoop: (workspaceId: string): Promise<IPCResult<LoopState>> => ipcRenderer.invoke(LOOP_CHANNELS.promote, { workspaceId }),
    listLoops: (): Promise<IPCResult<LoopState>> => ipcRenderer.invoke(LOOP_CHANNELS.list),
    setLoopPageActive: (active: boolean): void => ipcRenderer.send(LOOP_CHANNELS.pageActive, active),
    onLoopShowPage: (callback: (terminalId: string) => void): (() => void) => {
        const handler = (_event: Electron.IpcRendererEvent, terminalId: string) => callback(terminalId)
        ipcRenderer.on(LOOP_CHANNELS.showPage, handler)
        return () => ipcRenderer.removeListener(LOOP_CHANNELS.showPage, handler)
    },
    openLoopTerminal: (loopProjectId: string): Promise<IPCResult<LoopSession>> => ipcRenderer.invoke(LOOP_CHANNELS.openTerminal, { loopProjectId }),
    restartLoop: (loopSessionId: string): Promise<IPCResult<LoopSession>> => ipcRenderer.invoke(LOOP_CHANNELS.restart, { loopSessionId }),
    removeLoopProject: (loopProjectId: string): Promise<IPCResult<LoopState>> => ipcRenderer.invoke(LOOP_CHANNELS.remove, { loopProjectId }),
    getLoopConfig: (): Promise<IPCResult<LoopDetectionConfig>> => ipcRenderer.invoke(LOOP_CHANNELS.getConfig),
    setLoopConfig: (config: LoopDetectionConfig): Promise<IPCResult<LoopDetectionConfig>> => ipcRenderer.invoke(LOOP_CHANNELS.setConfig, config),
    onLoopUpdate: (callback: (payload: LoopUpdatePayload) => void): (() => void) => {
        const handler = (_event: Electron.IpcRendererEvent, payload: LoopUpdatePayload) => callback(payload)
        ipcRenderer.on(LOOP_CHANNELS.update, handler)
        return () => ipcRenderer.removeListener(LOOP_CHANNELS.update, handler)
    },

    // Autocron (Loop tab › Autocron)
    listCrons: (): Promise<IPCResult<CronState>> => ipcRenderer.invoke(CRON_CHANNELS.list),
    createCron: (input: CronInput): Promise<IPCResult<CronView>> => ipcRenderer.invoke(CRON_CHANNELS.create, input),
    updateCron: (id: string, input: CronInput, seen?: CronView): Promise<CronSaveResult> => ipcRenderer.invoke(CRON_CHANNELS.update, { id, input, seen }),
    removeCron: (id: string): Promise<IPCResult<boolean>> => ipcRenderer.invoke(CRON_CHANNELS.remove, { id }),
    runCron: (id: string): Promise<IPCResult<CronRun>> => ipcRenderer.invoke(CRON_CHANNELS.run, { id }),
    openCronSession: (sessionId: string, terminal?: CronOpenTerminal): Promise<IPCResult<boolean>> => ipcRenderer.invoke(CRON_CHANNELS.openSession, { sessionId, terminal }),
    onCronState: (callback: (state: CronState) => void): (() => void) => {
        const handler = (_event: Electron.IpcRendererEvent, state: CronState) => callback(state)
        ipcRenderer.on(CRON_CHANNELS.update_broadcast, handler)
        return () => ipcRenderer.removeListener(CRON_CHANNELS.update_broadcast, handler)
    },

    // Git
    getGitStatus: (workspacePath: string): Promise<any> => ipcRenderer.invoke('get-git-status', workspacePath),
    gitStage: (workspacePath: string, file: string): Promise<boolean> => ipcRenderer.invoke('git-stage', workspacePath, file),
    gitStageFiles: (workspacePath: string, files: string[]): Promise<boolean> => ipcRenderer.invoke('git-stage-files', workspacePath, files),
    gitStageAll: (workspacePath: string): Promise<boolean> => ipcRenderer.invoke('git-stage-all', workspacePath),
    gitUnstage: (workspacePath: string, file: string): Promise<boolean> => ipcRenderer.invoke('git-unstage', workspacePath, file),
    gitUnstageAll: (workspacePath: string): Promise<boolean> => ipcRenderer.invoke('git-unstage-all', workspacePath),
    gitCommit: (workspacePath: string, message: string): Promise<boolean> => ipcRenderer.invoke('git-commit', workspacePath, message),
    gitPush: (workspacePath: string): Promise<boolean> => ipcRenderer.invoke('git-push', workspacePath),
    gitPull: (workspacePath: string): Promise<boolean> => ipcRenderer.invoke('git-pull', workspacePath),
    gitLog: (workspacePath: string, limit?: number): Promise<any[]> => ipcRenderer.invoke('git-log', workspacePath, limit),
    gitReset: (workspacePath: string, commitHash: string, hard?: boolean): Promise<boolean> => ipcRenderer.invoke('git-reset', workspacePath, commitHash, hard),
    gitCurrentBranches: (folders: string[]): Promise<(string | null | undefined)[]> => ipcRenderer.invoke('git-current-branches', folders),
    gitAskCurrentBranch: (folder: string): Promise<string | null> => ipcRenderer.invoke('git-ask-current-branch', folder),
    gitListBranches: (workspacePath: string): Promise<{ current: string; all: string[]; branches: any; worktreeBranches: string[] } | null> => ipcRenderer.invoke('git-list-branches', workspacePath),
    gitCheckout: (workspacePath: string, branchName: string): Promise<boolean> => ipcRenderer.invoke('git-checkout', workspacePath, branchName),
    gitMerge: (workspacePath: string, branchName: string): Promise<{ success: boolean; data?: { merged: boolean; conflicts?: string[] }; error?: string }> => ipcRenderer.invoke('git-merge', workspacePath, branchName),
    gitMergeAbort: (workspacePath: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('git-merge-abort', workspacePath),
    gitDeleteBranch: (workspacePath: string, branchName: string, force?: boolean): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('git-delete-branch', workspacePath, branchName, force),

    // GitHub CLI
    ghCheckAuth: (): Promise<{ authenticated: boolean; message: string }> => ipcRenderer.invoke('gh-check-auth'),
    ghAuthLogin: (): Promise<{ success: boolean; message: string }> => ipcRenderer.invoke('gh-auth-login'),
    ghCreatePR: (workspacePath: string, title: string, body: string): Promise<{ success: boolean; url: string }> => ipcRenderer.invoke('gh-create-pr', workspacePath, title, body),
    ghListPRs: (workspacePath: string): Promise<any[]> => ipcRenderer.invoke('gh-list-prs', workspacePath),
    ghRepoView: (workspacePath: string): Promise<any> => ipcRenderer.invoke('gh-repo-view', workspacePath),
    ghWorkflowStatus: (workspacePath: string): Promise<any[]> => ipcRenderer.invoke('gh-workflow-status', workspacePath),
    ghPushBranch: (workspacePath: string, branchName: string): Promise<{ success: boolean }> => ipcRenderer.invoke('gh-push-branch', workspacePath, branchName),
    ghMergePR: (workspacePath: string, prNumber: number): Promise<{ success: boolean; message: string }> => ipcRenderer.invoke('gh-merge-pr', workspacePath, prNumber),
    ghCreatePRFromWorktree: (workspacePath: string, branchName: string, title: string, body: string): Promise<{ success: boolean; url: string }> => ipcRenderer.invoke('gh-create-pr-from-worktree', workspacePath, branchName, title, body),

    // Editor
    openInEditor: (workspacePath: string, editorType?: string): Promise<{ success: boolean; editor?: string; error?: string }> => ipcRenderer.invoke('open-in-editor', workspacePath, editorType),
    openFileInEditor: (filePath: string, baseCwd: string, line?: number, column?: number): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('open-file-in-editor', filePath, baseCwd, line, column),
    openTerminalFileLink: (filePath: string, baseCwd: string, line?: number, column?: number): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('open-terminal-file-link', filePath, baseCwd, line, column),

    // Dialog
    selectDirectory: (): Promise<string | null> => ipcRenderer.invoke('select-directory'),
    revealInFinder: (filePath: string, baseCwd?: string): Promise<boolean> => ipcRenderer.invoke('reveal-in-finder', filePath, baseCwd),
    showMessageBox: (options: { type: 'info' | 'warning' | 'error' | 'question'; title: string; message: string; detail?: string; buttons: string[]; icon?: string; defaultId?: number; cancelId?: number }): Promise<{ response: number }> => ipcRenderer.invoke('show-message-box', options),
    openExternal: (url: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('open-external', url),

    // Terminal
    // Debug instrumentation flag for automated tests (CLIMANGER_TERM_DEBUG=1).
    // Renderer cannot read process.env directly, so preload exposes it once.
    termDebugEnabled: process.env.CLIMANGER_TERM_DEBUG === '1',
    createTerminal: (id: string, cwd: string, cols: number, rows: number, shell?: string): Promise<TerminalAttachResult> => ipcRenderer.invoke('terminal-create', id, cwd, cols, rows, shell),
    terminalAttached: (id: string, attachToken: number): void => ipcRenderer.send('terminal-attached', id, attachToken),
    resizeTerminal: (id: string, cols: number, rows: number): Promise<void> => ipcRenderer.invoke('terminal-resize', id, cols, rows),
    killTerminal: (id: string): Promise<void> => ipcRenderer.invoke('terminal-kill', id),
    hasRunningProcess: (id: string): Promise<boolean> => ipcRenderer.invoke('terminal-has-running-process', id),
    getTerminalPreview: (id: string, lineCount?: number): Promise<string[]> => ipcRenderer.invoke('terminal-get-preview', id, lineCount ?? 5),
    writeTerminal: (id: string, data: string, source?: 'startup'): void => ipcRenderer.send('terminal-input', id, data, source),
    onTerminalData: (id: string, callback: (data: string) => void): () => void => {
        const channel = `terminal-output-${id}`
        const listener = (_: any, data: string) => callback(data)
        ipcRenderer.on(channel, listener)
        return () => ipcRenderer.removeListener(channel, listener)
    },
    fitTerminalHere: (id: string, cols: number, rows: number, reason: FitHereReason): Promise<FitHereResult> => ipcRenderer.invoke('terminal-fit-here', id, cols, rows, reason),
    onTerminalHostSize: (id: string, callback: (size: HostSize | null) => void): () => void => {
        const channel = `terminal-host-size-${id}`
        const listener = (_: unknown, size: HostSize | null) => callback(size)
        ipcRenderer.on(channel, listener)
        return () => ipcRenderer.removeListener(channel, listener)
    },
    /** Main refilled this terminal's history (after the terminal daemon dropped output): attach again to draw it. */
    onTerminalRedraw: (id: string, callback: () => void): () => void => {
        const channel = `terminal-redraw-${id}`
        const listener = () => callback()
        ipcRenderer.on(channel, listener)
        return () => ipcRenderer.removeListener(channel, listener)
    },

    // CLI Session Tracking
    onCliSessionDetected: (callback: (data: { workspaceId: string; sessionId: string; cliSessionId?: string; cliToolName: string; cliCommand?: string }) => void): () => void => {
        const handler = (_event: Electron.IpcRendererEvent, data: any) => callback(data)
        ipcRenderer.on('cli-session-detected', handler)
        return () => ipcRenderer.removeListener('cli-session-detected', handler)
    },
    /** A Codex started and waits for its first message (`agent: 'codex'`), or no longer does (`null`). */
    onAgentPending: (callback: (data: { sessionId: string; agent: 'codex' | null }) => void): () => void => {
        const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; agent: 'codex' | null }) => callback(data)
        ipcRenderer.on('agent-pending', handler)
        return () => ipcRenderer.removeListener('agent-pending', handler)
    },
    updateSessionCliInfo: (workspaceId: string, sessionId: string, cliSessionId: string, cliToolName: string, cliCommand?: string): Promise<boolean> =>
        ipcRenderer.invoke('update-session-cli-info', workspaceId, sessionId, cliSessionId, cliToolName, cliCommand),
    clearSessionCliInfo: (workspaceId: string, sessionId: string): Promise<boolean> =>
        ipcRenderer.invoke('clear-session-cli-info', workspaceId, sessionId),
    listAgentConversations: (sessionId: string): Promise<AgentConversationList | AgentConversationFailure> =>
        ipcRenderer.invoke('agent-conversations-list', sessionId),
    connectAgentConversation: (sessionId: string, body: AgentConversationConnectInput): Promise<AgentConversationConnectResult | AgentConversationFailure> =>
        ipcRenderer.invoke('agent-conversation-connect', sessionId, body),
    writeRestoredTerminal: (sessionId: string, data: string): void => ipcRenderer.send('terminal-input', sessionId, data, true),
    onSessionRestoreBlocked: (callback: (data: { sessionId: string; message: string }) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, data: { sessionId: string; message: string }) => callback(data)
        ipcRenderer.on('session-restore-blocked', listener)
        return () => ipcRenderer.removeListener('session-restore-blocked', listener)
    },
    startupRepository: (sessionId: string): Promise<string[] | null> => ipcRenderer.invoke('startup-repository', sessionId),
    getSessionResumeCommand: (sessionId: string): Promise<string | undefined> => ipcRenderer.invoke('get-session-resume-command', sessionId),
    watchCodexSession: (sessionId: string, command: string): Promise<boolean> =>
        ipcRenderer.invoke('watch-codex-session', sessionId, command),
    takeFirstPrompt: (sessionId: string): Promise<string> => ipcRenderer.invoke('take-first-prompt', sessionId),
    rewriteCliCommand: (command: string): Promise<{ command: string; cliSessionId: string; cliToolName: string; baseCommand: string } | null> =>
        ipcRenderer.invoke('rewrite-cli-command', command),

    // System Monitor
    getSystemInfo: (): Promise<SystemInfo> => ipcRenderer.invoke('get-system-info'),
    getResourceMacs: (): Promise<{ here: string; others: OwnerMac[] }> => ipcRenderer.invoke('resources-macs'),
    /** `macId`: another Mac of the group, asked of that Mac; null is this one. */
    getResourcesNow: (macId: string | null): Promise<ResourceAnswer<ResourcesNow>> => ipcRenderer.invoke('resources-now', macId),
    /** The CLI Manager that runs on that Mac; null when it did not say. */
    getMacAppVersion: (macId: string | null): Promise<string | null> => ipcRenderer.invoke('resources-app-version', macId),
    getResourceHistory: (macId: string | null, asked: { range?: ResourceRange; from?: number; to?: number; points?: number }): Promise<ResourceAnswer<ResourceHistoryView>> =>
        ipcRenderer.invoke('resources-history', macId, asked),
    getResourcesAt: (macId: string | null, asked: { time?: number; limit?: number }): Promise<ResourceAnswer<ResourcesAtView>> => ipcRenderer.invoke('resources-at', macId, asked),
    getStatusReport: (): Promise<StatusCommandResult> => ipcRenderer.invoke('get-status-report'),

    // Ports
    onPortUpdate: (callback: (ports: any[]) => void): () => void => {
        const listener = (_: any, ports: any[]) => callback(ports)
        ipcRenderer.on('port-update', listener)
        ipcRenderer.send('ports-ready')
        return () => ipcRenderer.removeListener('port-update', listener)
    },
    killProcess: (pid: number): Promise<boolean> => ipcRenderer.invoke('kill-process', pid),
    refreshPorts: (): Promise<boolean> => ipcRenderer.invoke('refresh-ports'),

    // Terminal Zoom (Cmd+/- 이벤트 수신)
    onTerminalZoom: (callback: (key: string) => void): () => void => {
        const listener = (_: any, key: string) => callback(key)
        ipcRenderer.on('terminal-zoom', listener)
        return () => ipcRenderer.removeListener('terminal-zoom', listener)
    },

    // Terminal Clear (Cmd+K 이벤트 수신)
    clearTerminal: (id: string): void => ipcRenderer.send('terminal-clear', id),
    onTerminalClear: (id: string, callback: () => void): () => void => {
        const channel = `terminal-clear-${id}`
        const listener = () => callback()
        ipcRenderer.on(channel, listener)
        return () => ipcRenderer.removeListener(channel, listener)
    },

    // UI Zoom (전체 UI 줌 조정)
    zoomUi: (action: 'in' | 'out' | 'reset'): void => {
        ipcRenderer.send('zoom-ui', action)
    },

    // Shell Validation
    validateShellPath: (shellPath: string): Promise<{ valid: boolean; resolvedPath?: string; error?: string }> =>
        ipcRenderer.invoke('validate-shell-path', shellPath),

    // Editor Validation (opens folder picker if testDir not provided)
    validateEditorPath: (editorPath: string, testDir?: string): Promise<{ valid: boolean; resolvedPath?: string; error?: string }> =>
        ipcRenderer.invoke('validate-editor-path', editorPath, testDir),

    // Updates
    checkForUpdate: (): Promise<{ success: boolean; version?: string; hasUpdate?: boolean; optional?: boolean; error?: string; isDev?: boolean }> =>
        ipcRenderer.invoke('check-for-update'),
    downloadUpdate: (): Promise<{ success: boolean; error?: string }> =>
        ipcRenderer.invoke('download-update'),
    installUpdate: (): Promise<void> =>
        ipcRenderer.invoke('install-update'),
    installUpdateLater: (): void => ipcRenderer.send('install-update-later'),
    onUpdateStatus: (callback: (status: { status: string; version?: string; percent?: number; message?: string; downloadFailed?: boolean; optional?: boolean; announce?: boolean }) => void): () => void => {
        const listener = (_: any, data: any) => callback(data)
        ipcRenderer.on('update-status', listener)
        return () => ipcRenderer.removeListener('update-status', listener)
    },

    // File utilities (for drag & drop)
    // Electron 9.0+ requires webUtils.getPathForFile() instead of file.path
    getFilePath: (file: File): string => webUtils.getPathForFile(file),

    // File Search
    searchFiles: (workspacePath: string, searchQuery: string, name?: string): Promise<{ success: boolean; files: Array<{ path: string; relativePath: string; name: string }>; error?: string }> =>
        ipcRenderer.invoke('search-files', workspacePath, searchQuery, name),
    cancelFileSearch: (name: string): void => ipcRenderer.send('cancel-file-search', name),
    searchContent: (workspacePath: string, searchQuery: string): Promise<{
        success: boolean;
        results: Array<{
            path: string;
            relativePath: string;
            line: number;
            column: number;
            text: string;
            matches: Array<{ start: number; end: number }>
        }>;
        method?: string;
        error?: string;
        cancelled?: boolean
    }> =>
        ipcRenderer.invoke('search-content', workspacePath, searchQuery),
    cancelContentSearch: (): void => ipcRenderer.send('cancel-content-search'),
    readFileContent: (filePath: string, maxSize?: number): Promise<{
        success: boolean;
        content?: string;
        error?: string;
        size?: number
    }> =>
        ipcRenderer.invoke('read-file-content', filePath, maxSize),
    readImageAsBase64: (filePath: string, maxSize?: number): Promise<{
        success: boolean;
        data?: string;
        mimeType?: string;
        error?: string;
        size?: number
    }> =>
        ipcRenderer.invoke('read-image-as-base64', filePath, maxSize),

    // --- Agent hook integration -------------------------------------------

    getHookState: (): Promise<HookInstallState> => ipcRenderer.invoke('get-hook-state'),
    setHookIntegration: (settings: HookIntegrationSettings): Promise<IPCResult<HookInstallState>> =>
        ipcRenderer.invoke('set-hook-integration', settings),
    getAgentStatusSnapshot: (): Promise<AgentStatusUpdate[]> => ipcRenderer.invoke('get-agent-status-snapshot'),

    /** Reports a renderer-derived status; the main process decides if it wins. */
    reportObservedStatus: (terminalId: string, status: SessionStatus, source: AgentStatusSource): void =>
        ipcRenderer.send('agent-status-observed', terminalId, status, source),

    onAgentStatusUpdate: (callback: (update: AgentStatusUpdate) => void) => {
        const listener = (_e: unknown, update: AgentStatusUpdate) => callback(update)
        ipcRenderer.on('agent-status-update', listener)
        return () => ipcRenderer.removeListener('agent-status-update', listener)
    },

    // --- Usage -------------------------------------------------------------

    getUsageList: (): Promise<UsageList> => ipcRenderer.invoke('get-usage-list'),
    getUsageBar: (): Promise<UsageList> => ipcRenderer.invoke('get-usage-bar'),
    onUsageBarUpdate: (callback: (list: UsageList) => void) => {
        const listener = (_e: unknown, list: UsageList) => callback(list)
        ipcRenderer.on('usage-bar-update', listener)
        return () => ipcRenderer.removeListener('usage-bar-update', listener)
    },
    getUsageSnapshot: (): Promise<UsageSnapshot> => ipcRenderer.invoke('get-usage-snapshot'),
    setUsageAlerts: (settings: UsageAlertSettings): Promise<boolean> =>
        ipcRenderer.invoke('set-usage-alerts', settings),

    onUsageUpdate: (callback: (snapshot: UsageSnapshot) => void) => {
        const listener = (_e: unknown, snapshot: UsageSnapshot) => callback(snapshot)
        ipcRenderer.on('usage-update', listener)
        return () => ipcRenderer.removeListener('usage-update', listener)
    },

    // --- Diff review -------------------------------------------------------

    getDiffSummary: (workspaceId: string, base: DiffBase): Promise<IPCResult<DiffSummary>> =>
        ipcRenderer.invoke('git-diff-summary', workspaceId, base),
    getFileDiff: (workspaceId: string, filePath: string, base: DiffBase): Promise<IPCResult<FileDiff>> =>
        ipcRenderer.invoke('git-file-diff', workspaceId, filePath, base),

    // --- AI Control API ----------------------------------------------------

    getControlApiState: (): Promise<ControlApiState> => ipcRenderer.invoke('get-control-api-state'),
    setControlApi: (settings: ControlApiSettings): Promise<ControlApiState> =>
        ipcRenderer.invoke('set-control-api', settings),
    regenerateControlApiToken: (): Promise<ControlApiState> => ipcRenderer.invoke('regenerate-control-api-token'),
    releaseAiSession: (sessionId: string): Promise<boolean> =>
        ipcRenderer.invoke('control-api-release-session', sessionId),

    onControlApiSession: (callback: (event: ControlApiSessionEvent) => void) => {
        const listener = (_e: unknown, event: ControlApiSessionEvent) => callback(event)
        ipcRenderer.on('control-api-session', listener)
        return () => ipcRenderer.removeListener('control-api-session', listener)
    },

    // Sidebar status dots, judged in main from the screen mirrors (Settings > Sidebar)
    getSessionScreenStatuses: (): Promise<SessionScreenStatusMessage> => ipcRenderer.invoke('get-session-screen-statuses'),
    reportChatDrafts: (sessionIds: string[]): void => ipcRenderer.send('chat-drafts', sessionIds),
    /** The sessions on the main window's screen, for "Finished — not viewed yet" (main ignores other windows). */
    setOnScreenSessions: (sessionIds: string[]): void => ipcRenderer.send('on-screen-sessions', sessionIds),
    /** A status-drawing page tab (Board, Map) opened or closed in the main window — main runs the status poller for it. */
    setAppPageTabOpen: (tab: AppPageTabWithStatus, open: boolean): void => ipcRenderer.send(APP_PAGE_TAB_OPEN_CHANNEL, tab, open),
    onSessionScreenStatus: (callback: (message: SessionScreenStatusMessage) => void) => {
        const listener = (_e: unknown, message: SessionScreenStatusMessage) => callback(message)
        ipcRenderer.on(SESSION_SCREEN_STATUS_CHANNEL, listener)
        return () => ipcRenderer.removeListener(SESSION_SCREEN_STATUS_CHANNEL, listener)
    },

    getYourTurn: (): Promise<YourTurnMarks> => ipcRenderer.invoke('your-turn-get'),
    takeOverYourTurn: (raw: string): Promise<boolean> => ipcRenderer.invoke('your-turn-take-over', raw),
    checkYourTurn: (turns: EndedTurn[]): Promise<TurnsChecked> => ipcRenderer.invoke('your-turn-check', turns),
    onYourTurn: (callback: (marks: YourTurnMarks) => void) => {
        const listener = (_e: unknown, marks: YourTurnMarks) => callback(marks)
        ipcRenderer.on(YOUR_TURN_CHANNEL, listener)
        return () => ipcRenderer.removeListener(YOUR_TURN_CHANNEL, listener)
    },

    // Related sessions (the Map tab's Around · List, decision 0017)
    getSessionRelations: (): Promise<SessionRelation[]> => ipcRenderer.invoke('get-session-relations'),
    onSessionRelations: (callback: (relations: SessionRelation[]) => void) => {
        const listener = (_e: unknown, relations: SessionRelation[]) => callback(relations)
        ipcRenderer.on('session-relations', listener)
        return () => ipcRenderer.removeListener('session-relations', listener)
    },
    clearOpenInChat: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('clear-open-in-chat', sessionId),
    sessionShellInFront: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('session-shell-in-front', sessionId),
    addSessionRelation: (from: string, to: string): Promise<boolean> => ipcRenderer.invoke('add-session-relation', from, to),
    removeSessionRelation: (a: string, b: string): Promise<boolean> => ipcRenderer.invoke('remove-session-relation', a, b),
    getSessionFolders: (): Promise<SessionFolder[]> => ipcRenderer.invoke('get-session-folders'),
    onSessionFolders: (callback: (folders: SessionFolder[]) => void) => {
        const listener = (_e: unknown, folders: SessionFolder[]) => callback(folders)
        ipcRenderer.on('session-folders', listener)
        return () => ipcRenderer.removeListener('session-folders', listener)
    },
    createSessionFolder: (name: string): Promise<SessionFolder | null> => ipcRenderer.invoke('create-session-folder', name),
    renameSessionFolder: (folderId: string, name: string): Promise<boolean> => ipcRenderer.invoke('rename-session-folder', folderId, name),
    removeSessionFolder: (folderId: string): Promise<boolean> => ipcRenderer.invoke('remove-session-folder', folderId),
    setSessionFoldersExpanded: (folderIds: string[], expanded: boolean): Promise<boolean> => ipcRenderer.invoke('set-session-folders-expanded', folderIds, expanded),
    moveSessionToSessionFolder: (sessionId: string, folderId: string | null): Promise<boolean> => ipcRenderer.invoke('move-session-to-session-folder', sessionId, folderId),
    reorderSessionFolders: (folderIds: string[]): Promise<boolean> => ipcRenderer.invoke('reorder-session-folders', folderIds),
    getRecentSessions: (): Promise<string[]> => ipcRenderer.invoke('get-recent-sessions'),
    pushRecentSession: (sessionId: string): Promise<void> => ipcRenderer.invoke('push-recent-session', sessionId),
    getSessionTabs: (): Promise<SessionTabsState> => ipcRenderer.invoke('get-session-tabs'),
    setSessionTabs: (state: SessionTabsState): Promise<void> => ipcRenderer.invoke('set-session-tabs', state),
    reportSidebarSessionOrder: (sessionIds: string[]): void => ipcRenderer.send('sidebar-session-order', sessionIds),
    openInboxElsewhere: (macId: string, sessionId: string): Promise<OwnerAnswer<string>> => ipcRenderer.invoke('shared-inbox-open', macId, sessionId),
    getInbox: (): Promise<InboxRow[]> => ipcRenderer.invoke('get-inbox'),
    onInbox: (callback: (requests: InboxRow[]) => void) => {
        const listener = (_e: unknown, requests: InboxRequest[]) => callback(requests)
        ipcRenderer.on('inbox', listener)
        return () => ipcRenderer.removeListener('inbox', listener)
    },
    markInboxRead: (id: string): Promise<void> => ipcRenderer.invoke('mark-inbox-read', id),
    markInboxAllRead: (): Promise<void> => ipcRenderer.invoke('mark-inbox-all-read'),
    clearInboxRead: (): Promise<number> => ipcRenderer.invoke('clear-inbox-read'),
    getNotices: (): Promise<NoticeView[]> => ipcRenderer.invoke('get-notices'),
    onNoticesChanged: (callback: () => void) => {
        const listener = () => callback()
        ipcRenderer.on('notices', listener)
        return () => ipcRenderer.removeListener('notices', listener)
    },
    getNoticeMacs: (): Promise<Array<{ id: string; name: string }>> => ipcRenderer.invoke('get-notice-macs'),
    createNotice: (draft: NoticeDraft): Promise<NoticeCallResult> => ipcRenderer.invoke('create-notice', draft),
    updateNotice: (id: string, draft: Partial<NoticeDraft>): Promise<NoticeCallResult> => ipcRenderer.invoke('update-notice', id, draft),
    releaseNotice: (id: string, sessionIds: string[], text?: string): Promise<NoticeCallResult> => ipcRenderer.invoke('release-notice', id, sessionIds, text),
    stopNoticeHere: (id: string): Promise<NoticeCallResult> => ipcRenderer.invoke('stop-notice-here', id),
    removeNotice: (id: string): Promise<NoticeCallResult> => ipcRenderer.invoke('remove-notice', id),
    getQuickReplySource: (): Promise<QuickReplySourceView> => ipcRenderer.invoke('quick-reply-source-get'),
    chooseQuickReplySource: (macId: string | null): Promise<void> => ipcRenderer.invoke('quick-reply-source-choose', macId),
    onQuickReplySourceChanged: (callback: () => void) => {
        const listener = () => callback()
        ipcRenderer.on(QUICK_REPLY_SOURCE_CHANNEL, listener)
        return () => { ipcRenderer.removeListener(QUICK_REPLY_SOURCE_CHANNEL, listener) }
    },
    getTextHooks: (): Promise<TextHooksState> => ipcRenderer.invoke('get-text-hooks'),
    getOtherMacTextHooks: (macId: string): Promise<OtherMacTextHooksAnswer> => ipcRenderer.invoke('get-other-mac-text-hooks', macId),
    onTextHooksChanged: (callback: () => void) => {
        const listener = () => callback()
        ipcRenderer.on(TEXT_HOOKS_CHANNEL, listener)
        return () => { ipcRenderer.removeListener(TEXT_HOOKS_CHANNEL, listener) }
    },
    saveTextHook: (id: string | null, input: TextHookInput, ownerId?: string, rev?: string): Promise<TextHookResult> => ipcRenderer.invoke('save-text-hook', id, input, ownerId, rev),
    removeTextHook: (id: string, ownerId?: string, rev?: string): Promise<TextHookResult> => ipcRenderer.invoke('remove-text-hook', id, ownerId, rev),
    undoTextHook: (id: string, ownerId?: string, rev?: string): Promise<TextHookResult> => ipcRenderer.invoke('undo-text-hook', id, ownerId, rev),
    muteTextHook: (id: string, ownerId: string, muted: boolean): Promise<TextHookResult> => ipcRenderer.invoke('mute-text-hook', id, ownerId, muted),
    recoverTextHooks: (token: string): Promise<TextHookResult> => ipcRenderer.invoke('recover-text-hooks', token),
    receiveTextHooks: (receiving: boolean): Promise<TextHookResult> => ipcRenderer.invoke('receive-text-hooks', receiving),
    suggestTextHookFiles: (typed: string): Promise<string[]> => ipcRenderer.invoke('suggest-text-hook-files', typed),
    pickTextHookFile: (): Promise<string | null> => ipcRenderer.invoke('pick-text-hook-file'),
    getChecklists: (): Promise<Checklist[]> => ipcRenderer.invoke('get-checklists'),
    onChecklists: (callback: (checklists: Checklist[]) => void) => {
        const listener = (_e: unknown, checklists: Checklist[]) => callback(checklists)
        ipcRenderer.on('checklists', listener)
        return () => ipcRenderer.removeListener('checklists', listener)
    },
    createChecklist: (title: string, workspaceId?: string): Promise<string | null> => ipcRenderer.invoke('create-checklist', title, workspaceId),
    updateChecklist: (id: string, patch: { starred?: boolean; tags?: string[]; title?: string; due?: string | null; workspaceId?: string | null }): Promise<boolean> => ipcRenderer.invoke('update-checklist', id, patch),
    removeChecklist: (id: string): Promise<boolean> => ipcRenderer.invoke('remove-checklist', id),
    addChecklistItem: (id: string, text: string): Promise<boolean> => ipcRenderer.invoke('add-checklist-item', id, text),
    updateChecklistItem: (id: string, itemId: string, patch: { text?: string; done?: boolean }): Promise<boolean> => ipcRenderer.invoke('update-checklist-item', id, itemId, patch),
    removeChecklistItem: (id: string, itemId: string): Promise<boolean> => ipcRenderer.invoke('remove-checklist-item', id, itemId),
    setChecklistItemWork: (id: string, itemId: string, patch: { assignee?: string | null; status?: string; due?: string | null; dueSeen?: string | null }): Promise<{ ok: true } | { ok: false; message: string; changed?: true }> =>
        ipcRenderer.invoke('set-checklist-item-work', id, itemId, patch),
    answerChecklistItem: (id: string, itemId: string, text: string, askId?: string, anyway?: boolean | 'record'): Promise<{ ok: true } | { ok: false; message: string }> =>
        ipcRenderer.invoke('answer-checklist-item', id, itemId, text, askId, anyway),
    markChecklistQuestionRead: (id: string, itemId: string, read: boolean, askId?: string): Promise<{ ok: true } | { ok: false; message: string }> =>
        ipcRenderer.invoke('mark-checklist-question-read', id, itemId, read, askId),
    markRemoteBotQuestionRead: (hostId: string, checklistId: string, itemId: string, read: boolean, askId?: string | null): Promise<RemoteBotActionResult> =>
        ipcRenderer.invoke('mark-remote-bot-question-read', hostId, checklistId, itemId, read, askId ?? null),
    reopenChecklistQuestion: (id: string, itemId: string, answerId: string): Promise<{ ok: true } | { ok: false; message: string }> =>
        ipcRenderer.invoke('reopen-checklist-question', id, itemId, answerId),
    listBots: (): Promise<{ root: string; bots: BotView[]; incomplete: Array<{ name: string; path: string }> }> => ipcRenderer.invoke('list-bots'),
    createBot: (name: string, soul?: string): Promise<{ ok: true } | { ok: false; message: string }> => ipcRenderer.invoke('create-bot', name, soul),
    wakeBot: (name: string, prompt: string): Promise<{ ok: true; sessionId: string; status: string; note?: string } | { ok: false; message: string }> =>
        ipcRenderer.invoke('wake-bot', name, prompt),
    clearSessionBot: (sessionId: string): Promise<{ ok: true } | { ok: false; message: string }> =>
        ipcRenderer.invoke('set-session-bot', sessionId, null),
    listRemoteBots: (): Promise<RemoteBotHost[]> => ipcRenderer.invoke('list-remote-bots'),
    remoteBotDetails: (hostId: string, name: string): Promise<RemoteBotDetails> => ipcRenderer.invoke('remote-bot-details', hostId, name),
    remoteBotMemory: (hostId: string, name: string): Promise<{ memory: BotMemoryView | null; problem: string | null }> => ipcRenderer.invoke('remote-bot-memory', hostId, name),
    wakeRemoteBot: (hostId: string, name: string, prompt: string): Promise<RemoteBotActionResult> => ipcRenderer.invoke('wake-remote-bot', hostId, name, prompt),
    undoRemoteBotMemoryTidy: (hostId: string, name: string): Promise<RemoteBotActionResult> => ipcRenderer.invoke('undo-remote-bot-memory-tidy', hostId, name),
    remoteBotCron: (hostId: string, cronId: string, action: 'run' | 'pause' | 'resume'): Promise<RemoteBotActionResult> => ipcRenderer.invoke('remote-bot-cron', hostId, cronId, action),
    saveBotText: (name: string, file: BotTextName, text: string, revision: string): Promise<BotSaveResult> => ipcRenderer.invoke('save-bot-text', name, file, text, revision),
    saveBotCommand: (name: string, command: string, revision: string): Promise<BotSaveResult> => ipcRenderer.invoke('save-bot-command', name, command, revision),
    saveRemoteBotText: (hostId: string, name: string, file: BotTextName, text: string, revision: string): Promise<BotSaveResult> =>
        ipcRenderer.invoke('save-remote-bot-text', hostId, name, file, text, revision),
    saveRemoteBotCommand: (hostId: string, name: string, command: string, revision: string): Promise<BotSaveResult> =>
        ipcRenderer.invoke('save-remote-bot-command', hostId, name, command, revision),
    saveBotProfile: (name: string, change: BotProfileChange): Promise<BotSaveResult> => ipcRenderer.invoke('save-bot-profile', name, change),
    saveRemoteBotProfile: (hostId: string, name: string, change: BotProfileChange): Promise<BotSaveResult> => ipcRenderer.invoke('save-remote-bot-profile', hostId, name, change),
    /** A bot's picture as a PNG data URL — `hostId` null for this Mac's. */
    botPicture: (hostId: string | null, name: string): Promise<string | null> => ipcRenderer.invoke('bot-picture', hostId, name),
    botDetails: (name: string): Promise<{ ok: true; details: BotDetails } | { ok: false; message: string }> => ipcRenderer.invoke('bot-details', name),
    openRemoteBot: (hostId: string, name: string): Promise<RemoteBotOpenResult> => ipcRenderer.invoke('open-remote-bot', hostId, name),
    listRemoteBotItems: (hostId: string, name: string): Promise<RemoteBotItems> => ipcRenderer.invoke('list-remote-bot-items', hostId, name),
    answerRemoteBotItem: (hostId: string, name: string, checklistId: string, itemId: string, text: string, askId?: string | null): Promise<RemoteBotAnswerResult> =>
        ipcRenderer.invoke('answer-remote-bot-item', hostId, name, checklistId, itemId, text, askId ?? null),
    openBot: (name: string): Promise<{ ok: true; sessionId: string; status: string } | { ok: false; message: string }> => ipcRenderer.invoke('open-bot', name),
    undoBotMemoryTidy: (name: string): Promise<{ ok: true; lines: number } | { ok: false; message: string }> => ipcRenderer.invoke('undo-bot-memory-tidy', name),
    peekSessions: (sessionIds: string[]): Promise<SessionPeek[]> => ipcRenderer.invoke('peek-sessions', sessionIds),
    // Chat view (ConversationService) — wrapped as a ChatTransport by renderer/src/utils/electronChatTransport.ts
    // Phone connection (Settings › Phone)
    getPhoneState: (options?: { tailscale?: boolean }): Promise<PhoneState> => ipcRenderer.invoke('phone-get-state', options),
    setPhoneEnabled: (enabled: boolean): Promise<PhoneState> => ipcRenderer.invoke('phone-set-enabled', enabled),
    startPhonePairing: (role: 'drive' | 'watch'): Promise<PhoneState> => ipcRenderer.invoke('phone-start-pairing', role),
    cancelPhonePairing: (): Promise<PhoneState> => ipcRenderer.invoke('phone-cancel-pairing'),
    revokePhoneDevice: (id: string): Promise<PhoneState> => ipcRenderer.invoke('phone-revoke-device', id),
    revokeAllPhoneDevices: (): Promise<PhoneState> => ipcRenderer.invoke('phone-revoke-all'),
    setPhoneMacOrder: (macOrder: PhoneMacOrderEntry[]): Promise<PhoneState> => ipcRenderer.invoke('phone-set-mac-order', macOrder),
    testPhonePush: (): Promise<PhoneTestPushResult> => ipcRenderer.invoke('phone-test-push'),
    onPhoneEndedSession: (callback: (ended: PhoneEndedSession) => void) => {
        const listener = (_e: unknown, ended: PhoneEndedSession) => callback(ended)
        ipcRenderer.on(PHONE_ENDED_SESSION_CHANNEL, listener)
        return () => ipcRenderer.removeListener(PHONE_ENDED_SESSION_CHANNEL, listener)
    },
    onPhoneStateChanged: (callback: (state: PhoneState) => void) => {
        const listener = (_e: unknown, state: PhoneState) => callback(state)
        ipcRenderer.on('phone-state-changed', listener)
        return () => ipcRenderer.removeListener('phone-state-changed', listener)
    },
    getConversation: (sessionId: string, limit?: number, options?: ConversationReadOptions): Promise<ConversationSnapshot | null> =>
        ipcRenderer.invoke('conversation-get', sessionId, limit, options),
    subscribeConversation: (sessionId: string): Promise<void> => ipcRenderer.invoke('conversation-subscribe', sessionId),
    unsubscribeConversation: (sessionId: string): Promise<void> => ipcRenderer.invoke('conversation-unsubscribe', sessionId),
    onConversationChanged: (callback: (change: { sessionId: string; revision: number }) => void) => {
        const listener = (_e: unknown, change: { sessionId: string; revision: number }) => callback(change)
        ipcRenderer.on('conversation-changed', listener)
        return () => ipcRenderer.removeListener('conversation-changed', listener)
    },
    sendChatMessage: (sessionId: string, text: string, options?: ChatSendOptions): Promise<ChatSendResult> => ipcRenderer.invoke('chat-send', sessionId, text, options),
    cancelQueuedChat: (sessionId: string): Promise<void> => ipcRenderer.invoke('chat-cancel-queued', sessionId),
    placeChatDraftInTerminal: (sessionId: string, text: string): Promise<DraftToTerminalResult> => ipcRenderer.invoke('chat-draft-to-terminal', sessionId, text),
    fetchRemoteChatFile: (sessionId: string, path: string, maxBytes?: number, local?: LocalPreview): Promise<RemoteFileResult> => ipcRenderer.invoke('chat-fetch-remote-file', sessionId, path, maxBytes, local),
    readRemoteChatPicture: (sessionId: string, path: string): Promise<string | null> => ipcRenderer.invoke('chat-read-remote-picture', sessionId, path),
    uploadRemoteChatAttachment: (sessionId: string, name: string, bytes: Uint8Array): Promise<AttachResult> =>
        ipcRenderer.invoke('chat-upload-remote-attachment', sessionId, name, bytes),
    takeTerminalDraft: (sessionId: string, returned?: string): Promise<DraftFromTerminalResult> => ipcRenderer.invoke('chat-draft-from-terminal', sessionId, returned),
    discardQueuedChat: (sessionId: string, id: string): Promise<boolean> => ipcRenderer.invoke('chat-discard-queued', sessionId, id),
    sendQueuedChatNow: (sessionId: string, id: string): Promise<ChatSendResult> => ipcRenderer.invoke('chat-send-queued-now', sessionId, id),
    interruptChat: (sessionId: string): Promise<InterruptResult> => ipcRenderer.invoke('chat-interrupt', sessionId),
    forkChat: (sessionId: string, request: ChatForkRequest): Promise<ChatForkResult> => ipcRenderer.invoke('chat-fork', sessionId, request),
    listClosedMemos: (): Promise<ClosedMemo[]> => ipcRenderer.invoke('closed-memos-list'),
    removeClosedMemo: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('closed-memos-remove', sessionId),
    onClosedMemosChanged: (callback: (memos: ClosedMemo[]) => void) => {
        const listener = (_event: unknown, memos: ClosedMemo[]) => callback(memos)
        ipcRenderer.on('closed-memos-changed', listener)
        return () => ipcRenderer.removeListener('closed-memos-changed', listener)
    },
    listStars: (): Promise<StarredMessage[]> => ipcRenderer.invoke('stars-list'),
    starMessage: (sessionId: string, turn: StarTurnRef): Promise<StarResult> => ipcRenderer.invoke('stars-star', sessionId, turn),
    unstarMessage: (id: string): Promise<StarResult> => ipcRenderer.invoke('stars-unstar', id),
    restoreStar: (id: string): Promise<StarResult> => ipcRenderer.invoke('stars-restore', id),
    moveStar: (id: string, sessionId: string | null, goesOn: boolean, turn?: StarTurnRef): Promise<StarMoveResult> => ipcRenderer.invoke('stars-move', id, sessionId, goesOn, turn),
    undoStarMove: (id: string, sessionId: string | null): Promise<StarResult> => ipcRenderer.invoke('stars-undo-move', id, sessionId),
    noteStar: (id: string, note: string): Promise<StarResult> => ipcRenderer.invoke('stars-note', id, note),
    getStarText: (id: string): Promise<string | null> => ipcRenderer.invoke('stars-text', id),
    getStarReach: (id: string): Promise<StarReach | null> => ipcRenderer.invoke('stars-reach', id),
    reopenStar: (id: string): Promise<StarReopenResult> => ipcRenderer.invoke('stars-reopen', id),
    onStarsChanged: (callback: (stars: StarredMessage[]) => void) => {
        const listener = (_event: unknown, stars: StarredMessage[]) => callback(stars)
        ipcRenderer.on('stars-changed', listener)
        return () => ipcRenderer.removeListener('stars-changed', listener)
    },
    getChatThreads: (sessionId: string): Promise<ChatThread[]> => ipcRenderer.invoke('chat-threads', sessionId),
    subscribeChatThreads: (sessionId: string): Promise<void> => ipcRenderer.invoke('chat-threads-subscribe', sessionId),
    unsubscribeChatThreads: (sessionId: string): Promise<void> => ipcRenderer.invoke('chat-threads-unsubscribe', sessionId),
    onChatThreadsChanged: (callback: (change: { sessionId: string }) => void) => {
        const listener = (_event: unknown, change: { sessionId: string }) => callback(change)
        ipcRenderer.on('chat-threads-changed', listener)
        return () => ipcRenderer.removeListener('chat-threads-changed', listener)
    },
    getAllChatThreads: (quotes = true): Promise<ChatThreadEntry[]> => ipcRenderer.invoke('chat-threads-all', quotes),
    subscribeAllChatThreads: (): Promise<void> => ipcRenderer.invoke('chat-threads-all-subscribe'),
    unsubscribeAllChatThreads: (): Promise<void> => ipcRenderer.invoke('chat-threads-all-unsubscribe'),
    onAllChatThreadsChanged: (callback: () => void) => {
        const listener = (): void => callback()
        ipcRenderer.on('chat-threads-all-changed', listener)
        return () => ipcRenderer.removeListener('chat-threads-all-changed', listener)
    },
    getChatImage: (sessionId: string, ref: string): Promise<string | null> => ipcRenderer.invoke('chat-image', sessionId, ref),
    getChatToolOutput: (sessionId: string, ref: string): Promise<string | null> => ipcRenderer.invoke('chat-tool-output', sessionId, ref),
    listChatCommands: (sessionId: string): Promise<ChatCommand[]> => ipcRenderer.invoke('chat-commands', sessionId),
    listChatBackgroundTasks: (sessionId: string): Promise<BackgroundTaskList> => ipcRenderer.invoke('chat-background-tasks', sessionId),
    saveChatAttachment: (name: string, bytes: Uint8Array): Promise<AttachResult> => ipcRenderer.invoke('chat-save-attachment', name, bytes),
    openChatPath: (target: string, sessionId?: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('chat-open-path', target, sessionId),
    // An HTML report drawn in the app's sandboxed frame (decision 0013): src/main/docPreview.ts
    openDocPreview: (target: string): Promise<DocPreviewOpenResult> => ipcRenderer.invoke('doc-preview-open', target),
    // Chat dictation (macOS): src/main/Dictation.ts
    dictationStatus: (): Promise<DictationStatus> => ipcRenderer.invoke('dictation-status'),
    dictationLocales: (): Promise<DictationLocalesResult> => ipcRenderer.invoke('dictation-locales'),
    startDictation: (context?: DictationStartContext): Promise<DictationStartResult> => ipcRenderer.invoke('dictation-start', context ?? {}),
    stopDictation: (id: number): Promise<void> => ipcRenderer.invoke('dictation-stop', id),
    cancelDictation: (id: number, reason?: DictationCancelReason): Promise<void> => ipcRenderer.invoke('dictation-cancel', id, reason),
    // the dictation log (Settings › Chat view, default off): what became of a run's words, the folder, Delete all
    reportDictation: (id: number, outcome: DictationOutcome): Promise<void> => ipcRenderer.invoke('dictation-report', id, outcome),
    openDictationLogFolder: (): Promise<string> => ipcRenderer.invoke('dictation-log-open-folder'),
    deleteDictationLog: (): Promise<void> => ipcRenderer.invoke('dictation-log-delete-all'),
    onDictationEvent: (callback: (event: DictationEvent) => void) => {
        const listener = (_e: unknown, event: DictationEvent) => callback(event)
        ipcRenderer.on('dictation-event', listener)
        return () => ipcRenderer.removeListener('dictation-event', listener)
    },
    answerPrompt: (sessionId: string, answer: PromptAnswer): Promise<PromptAnswerResult> =>
        ipcRenderer.invoke('prompt-answer', sessionId, answer),
    // Plugins (decision 0016): src/main/plugins/pluginsSetup.ts
    pluginsOverview: (): Promise<PluginsOverview> => ipcRenderer.invoke('plugins-overview'),
    setPluginsEnabled: (enabled: boolean): Promise<void> => ipcRenderer.invoke('plugins-set-global', enabled),
    setPluginEnabled: (id: string, enabled: boolean): Promise<PluginActionResult> => ipcRenderer.invoke('plugins-set-enabled', id, enabled),
    restartPlugin: (id: string): Promise<PluginActionResult> => ipcRenderer.invoke('plugins-restart', id),
    removePlugin: (id: string): Promise<PluginActionResult> => ipcRenderer.invoke('plugins-remove', id),
    choosePluginFolder: (): Promise<string | null> => ipcRenderer.invoke('plugins-choose-folder'),
    previewPluginFolder: (folder: string): Promise<PluginPreviewResult> => ipcRenderer.invoke('plugins-preview-folder', folder),
    previewPluginGithub: (spec: string): Promise<PluginPreviewResult> => ipcRenderer.invoke('plugins-preview-github', spec),
    browsePlugins: (query: string, sort: PluginBrowseSort): Promise<PluginBrowseResult> => ipcRenderer.invoke('plugins-browse', query, sort),
    checkPluginUpdate: (id: string): Promise<PluginPreviewResult> => ipcRenderer.invoke('plugins-check-update', id),
    previewPluginOtherMacs: (id: string): Promise<PluginPreviewResult> => ipcRenderer.invoke('plugins-preview-other-macs', id),
    pluginInstallMacs: (token: string): Promise<PluginInstallMac[] | null> => ipcRenderer.invoke('plugins-install-macs', token),
    checkPluginInstall: (token: string, id: string): Promise<PluginInstallOutcome> => ipcRenderer.invoke('plugins-install-check', token, id),
    approvePluginInstall: (token: string, macs?: PluginInstallChoice[]): Promise<PluginApprovalResult> => ipcRenderer.invoke('plugins-approve', token, macs),
    cancelPluginInstall: (token: string): Promise<void> => ipcRenderer.invoke('plugins-cancel', token),
    pluginMentions: (query: string, sessionId: string, trigger?: string): Promise<PluginMentionGroup[]> => ipcRenderer.invoke('plugins-mentions', query, sessionId, trigger),
    pluginMentionTriggers: (): Promise<string[]> => ipcRenderer.invoke('plugins-mention-triggers'),
    openPluginPanel: (id: string): Promise<PluginPanelOpenResult> => ipcRenderer.invoke('plugins-open-panel', id),
    parsePluginGithub: (spec: string): Promise<{ repo: string; ref: string | null } | null> => ipcRenderer.invoke('plugins-parse-github', spec),
    callPlugin: (id: string, method: string, params: unknown): Promise<PluginCallResult> => ipcRenderer.invoke('plugins-call', id, method, params),
    logPluginPanelError: (id: string, text: string): Promise<boolean> => ipcRenderer.invoke('plugins-panel-log', id, text),
    listPluginFeedback: (id: string): Promise<PluginFeedbackList | null> => ipcRenderer.invoke('plugins-feedback-list', id),
    savePluginFeedback: (id: string, input: PluginFeedbackSaveInput): Promise<PluginFeedbackResult> => ipcRenderer.invoke('plugins-feedback-save', id, input),
    editPluginFeedback: (id: string, feedbackId: string, text: string): Promise<PluginFeedbackResult> => ipcRenderer.invoke('plugins-feedback-edit', id, feedbackId, text),
    reopenPluginFeedback: (id: string, feedbackId: string): Promise<PluginFeedbackResult> => ipcRenderer.invoke('plugins-feedback-reopen', id, feedbackId),
    deletePluginFeedback: (id: string, feedbackId: string): Promise<PluginActionResult> => ipcRenderer.invoke('plugins-feedback-delete', id, feedbackId),
    capturePluginFeedback: (rect: { x: number; y: number; width: number; height: number }): Promise<string | null> => ipcRenderer.invoke('plugins-feedback-capture', rect),
    onPluginsChanged: (callback: () => void) => {
        const listener = () => callback()
        ipcRenderer.on('plugins-changed', listener)
        return () => ipcRenderer.removeListener('plugins-changed', listener)
    },
    onPluginInstallProgress: (callback: (progress: PluginInstallProgress) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, progress: PluginInstallProgress) => callback(progress)
        ipcRenderer.on('plugins-install-progress', listener)
        return () => ipcRenderer.removeListener('plugins-install-progress', listener)
    },
    /** an agent asked to install a plugin (POST /v1/plugins/install): show the approval dialog */
    onPluginInstallRequest: (callback: (preview: PluginInstallPreview) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, preview: PluginInstallPreview) => callback(preview)
        ipcRenderer.on('plugins-install-request', listener)
        return () => ipcRenderer.removeListener('plugins-install-request', listener)
    },
    /** ⌘W pressed inside a plugin's frame — main kept it from closing the window */
    onPluginFrameCloseKey: (callback: () => void) => {
        const listener = () => callback()
        ipcRenderer.on('plugin-frame-close-key', listener)
        return () => ipcRenderer.removeListener('plugin-frame-close-key', listener)
    },
    onPluginFrameShortcut: (callback: (press: KeyPress & { repeat: boolean }) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, press: KeyPress & { repeat: boolean }) => callback(press)
        ipcRenderer.on('plugin-frame-shortcut', listener)
        return () => ipcRenderer.removeListener('plugin-frame-shortcut', listener)
    }
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
    try {
        contextBridge.exposeInMainWorld('electron', electronAPI)
        contextBridge.exposeInMainWorld('api', api)
    } catch (error) {
        console.error(error)
    }
} else {
    // @ts-ignore (define in dts)
    window.electron = electronAPI
    // @ts-ignore (define in dts)
    window.api = api
}
