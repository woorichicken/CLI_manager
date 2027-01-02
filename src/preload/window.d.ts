import type { NewRemoteSessionRequest, RemoteCodePreview } from '../shared/remoteSession'
import type { UsageList } from '../shared/usageList'
import { ElectronAPI } from '@electron-toolkit/preload'
import type { ResourceAnswer, ResourceHistoryView, ResourceRange, ResourcesAtView, ResourcesNow } from '../shared/resources'
import type { WorktreeChanges, FitHereReason, FitHereResult, HostSize } from '../shared/types'
import { Workspace, TerminalSession, UserSettings, IPCResult, SystemInfo, StatusCommandResult, WorkspaceFolder, LoopState, LoopUpdatePayload, LoopSession, LoopDetectionConfig, UsageSnapshot, AgentStatusUpdate, HookInstallState, HookIntegrationSettings, UsageAlertSettings, DiffBase, DiffSummary, FileDiff, SessionStatus, AgentStatusSource, ControlApiSettings, ControlApiState, ControlApiSessionEvent, SessionRelation, SessionFolder, SessionPeek, InboxRequest, NoticeView, NoticeDraft, NoticeCallResult, Checklist, TerminalAttachResult, FeedbackRelayRequest, FeedbackRelayResponse, FeedbackTerminalContext, SessionScreenStatusMessage, AppPageTabWithStatus } from '../shared/types'
import type { AgentConversationList, AgentConversationConnectInput, AgentConversationConnectResult, AgentConversationFailure, AttachResult, BackgroundTaskList, ChatCommand, ChatSendOptions, ChatSendResult, DraftFromTerminalResult, DraftToTerminalResult, ConversationReadOptions, ConversationSnapshot, InterruptResult, PromptAnswer, PromptAnswerResult } from '../shared/conversation'
import type { StarMoveResult, StarReach, StarredMessage, StarReopenResult, StarResult, StarTurnRef } from '../shared/stars'
import type { OtherMacTextHooksAnswer, TextHookInput, TextHookResult, TextHooksState } from '../shared/textHooks'
import type { EndedTurn, TurnsChecked, YourTurnMarks } from '../shared/yourTurn'
import type { ClosedMemo } from '../shared/closedMemos'
import type { MemoStars } from '../shared/memoStars'
import type { PhoneMacOrderEntry, PhoneState } from '../shared/types'
import type { CronInput, CronOpenTerminal, CronRun, CronSaveResult, CronState, CronView } from '../shared/autocron'
import type { PhoneEndedSession, PhoneTestPushResult } from '../shared/phone'
import type { DocPreviewOpenResult } from '../shared/docPreview'
import type { BrowserWindowApi } from '../shared/browser'
import type { ShellPeek } from '../shared/terminalStyle'
import type { BotDetails, BotProfileChange, BotSaveResult, BotTextName, BotView } from '../shared/bots'
import type { BotMemoryView } from '../shared/botMemoryTidy'
import type { RemoteBotActionResult, RemoteBotDetails, RemoteBotHost, RemoteBotOpenResult } from '../shared/remoteBots'
import type { RemoteBotAnswerResult, RemoteBotItems } from '../shared/botItems'
import type { PluginApprovalResult, PluginInstallProgress, PluginInstallMac, PluginInstallChoice, PluginInstallOutcome, PluginActionResult, PluginBrowseResult, PluginBrowseSort, PluginCallResult, PluginFeedbackList, PluginFeedbackResult, PluginFeedbackSaveInput, PluginInstallPreview, PluginMentionGroup, PluginPanelOpenResult, PluginPreviewResult, PluginsOverview } from '../shared/plugins'
import type { AgentCli, AgentCliStatuses, GettingStartedState } from '../shared/gettingStarted'
import type { OnboardingFinish, OnboardingState, SkillInstallResult } from '../shared/onboarding'
import type { DictationCancelReason, DictationEvent, DictationLocalesResult, DictationOutcome, DictationStartContext, DictationStartResult, DictationStatus } from '../shared/dictation'

declare global {
    interface Window {
        electron: ElectronAPI
        api: {
            browser: BrowserWindowApi
            termDebugEnabled: boolean
            getWorkspaces: (restoring?: boolean) => Promise<Workspace[]>
            onWorktreesChanged: (callback: (changes: WorktreeChanges) => void) => () => void
            onWorkspaceReadDelay: (callback: (data: { folder: string; retry: boolean; treesDone?: boolean }) => void) => () => void
            syncWorktreeWorkspaces: (onlyFolder?: string, mode?: 'saved' | 'reload') => Promise<IPCResult<{ imported: number; removed: number; updated: number }>>
            addWorkspace: () => Promise<IPCResult<Workspace> | null>
            remoteCodePreview: (workspaceId: string) => Promise<RemoteCodePreview | null>
            cancelRemoteCode: (id: string) => void
            addSession: (workspaceId: string, type: 'regular' | 'worktree', branchName?: string, initialCommand?: string, sessionName?: string, templateId?: string, remote?: NewRemoteSessionRequest) => Promise<IPCResult<TerminalSession> | null>
            getRemoteLaunchCommand: (sessionId: string) => Promise<string | undefined>
            listSshHosts: () => Promise<string[]>
            listRemoteHosts: () => Promise<import('../shared/remoteHosts').RemoteHost[]>
            getClosedHereSessions: () => Promise<import('../shared/types').ClosedHereSession[]>
            restoreClosedHere: (id: string) => Promise<import('../shared/types').ClosedHereResult>
            getSessionLinkTargets: () => Promise<import('../shared/types').SessionLinkTargets>
            onClosedHereChanged: (callback: () => void) => () => void
            getSessionsFromOtherMacs: () => Promise<{ enabled: boolean; dismissed: string[] }>
            setSessionsFromOtherMacs: (enabled: boolean) => Promise<{ enabled: boolean; dismissed: string[] }>
            onSessionsFromOtherMacsChanged: (callback: (enabled: boolean) => void) => () => void
            getBotWebhooks: () => Promise<import('../shared/botWebhooks').BotWebhookState>
            changeBotWebhooks: (change: import('../shared/botWebhooks').BotWebhookChange) => Promise<import('../shared/botWebhooks').BotWebhookState & { secret?: string }>
            onBotWebhooksChanged: (callback: () => void) => () => void
            getLocalClaudeAccount: () => Promise<import('../shared/localClaudeAccount').LocalClaudeAccountView>
            setLocalClaudeAccount: (input: { mode: 'none' } | { mode: 'fixed'; name: string }) => Promise<{ ok: true; view: import('../shared/localClaudeAccount').LocalClaudeAccountView } | { ok: false }>
            onLocalClaudeAccountChanged: (callback: (view: import('../shared/localClaudeAccount').LocalClaudeAccountView) => void) => () => void
            addRemoteHost: (input: import('../shared/remoteHosts').RemoteHostInput) => Promise<import('../shared/remoteHosts').RemoteHostSaveResult>
            updateRemoteHost: (id: string, input: import('../shared/remoteHosts').RemoteHostInput) => Promise<import('../shared/remoteHosts').RemoteHostSaveResult>
            removeRemoteHost: (id: string) => Promise<boolean>
            getMacGroup: () => Promise<import('../shared/macGroup').MacGroupView>
            confirmMacGroup: (macIds: string[], shown: import('../shared/macGroup').GroupShown) => Promise<{ ok: true } | { ok: false; message: string }>
            startAddMac: (address: string, newKey?: boolean) => Promise<import('../shared/macGroup').GroupAddStep>
            signInToMac: (cols: number, rows: number) => Promise<boolean>
            typeToMac: (data: string) => void
            lookAtMac: () => Promise<import('../shared/macGroup').GroupAddStep>
            confirmAddMac: () => Promise<{ ok: true } | { ok: false; message: string; changed?: true }>
            cancelAddMac: () => Promise<void>
            onMacSignIn: (callback: (said: { data?: string; signedIn?: boolean }) => void) => () => void
            planMacRemoval: (macId: string) => Promise<import('../shared/macGroup').GroupRemovePlan | null>
            removeFromMacGroup: (macId: string, shown: import('../shared/macGroup').GroupRemovePlan) => Promise<{ ok: true } | { ok: false; message: string }>
            stopWaitingForMac: (macId: string) => Promise<void>
            macGroupNotNow: () => Promise<void>
            makeMacLogins: (macId: string) => Promise<{ ok: true } | { ok: false; message: string }>
            onMacGroupChanged: (callback: () => void) => () => void
            listChatMacs: () => Promise<import('../shared/macMention').ChatMac[]>
            openChatOnMac: (sessionId: string, macId: string, task: string) => Promise<import('../shared/macMention').OpenOnMacResult>
            checkRemoteHost: (id: string) => Promise<import('../shared/remoteHosts').RemoteHostCheckResult>
            onRemoteHostsChanged: (callback: (hosts: import('../shared/remoteHosts').RemoteHost[]) => void) => () => void
            listRemoteTmuxSessions: (host: string) => Promise<{ sessions: Array<{ socket: 'climanager' | 'default'; name: string; attached: number; created: number }>; error?: string }>
            onRemoteConversation: (callback: (data: import('../shared/remoteSession').RemoteConversationChange[]) => void) => () => void
            getRemoteSessionStates: () => Promise<Record<string, import('../shared/remoteSession').RemoteConnectionInfo>>
            remoteRetryNow: (sessionId: string) => Promise<boolean>
/** Other Macs' jobs, checklists, loops or requests as last received, and how each Mac stands (decision 0034). */
            getSharedWork: <K extends import('../shared/sharedWork').SharedKind>(kind: K) => Promise<import('../shared/sharedCrons').SharedWorkState<K>>
            onSharedWork: (callback: () => void) => () => void
            actOnOwnerLoop: (macId: string, loopId: string, action: import('../shared/sharedLoops').OwnerLoopAction, rev?: string) => Promise<import('../shared/sharedCrons').OwnerAnswer<null>>
            createOwnerLoop: (macId: string, loop: import('../shared/sharedLoops').NewLoop) => Promise<import('../shared/sharedCrons').OwnerAnswer<null>>
            /** A checklist of another Mac, whole: a copy's texts are cut. */
            getOwnerChecklist: (macId: string, id: string) => Promise<import('../shared/sharedCrons').OwnerAnswer<import('../shared/sharedChecklists').WholeChecklist>>
            editOwnerChecklist: (macId: string, id: string, edit: import('../shared/sharedChecklists').ChecklistEdit, rev?: string) => Promise<import('../shared/sharedCrons').OwnerAnswer<import('../shared/sharedChecklists').ChecklistSaved | null>>
            getOwnerCron: (macId: string, cronId: string) => Promise<import('../shared/sharedCrons').OwnerAnswer<import('../shared/sharedCrons').OwnerCronDetail>>
            actOnOwnerCron: (macId: string, cronId: string, action: import('../shared/sharedCrons').OwnerCronAction, rev: string) => Promise<import('../shared/sharedCrons').OwnerAnswer<null>>
            /** `cronId` null: a new job on that Mac. */
            saveOwnerCron: (macId: string, cronId: string | null, input: CronInput, rev?: string) => Promise<import('../shared/sharedCrons').OwnerAnswer<import('../shared/sharedCrons').OwnerCronDetail>>
            getOwnerCronChoices: (macId: string) => Promise<import('../shared/sharedCrons').OwnerAnswer<import('../shared/sharedCrons').OwnerCronChoices>>
            /** Opens a run's session there and waits for it here; the answer is the session to show. */
            openOwnerCronRun: (macId: string, cronId: string, runId: string) => Promise<import('../shared/sharedCrons').OwnerAnswer<string>>
            getHostCatalog: () => Promise<import('../shared/hostCatalog').HostCatalogState>
            retryHostCatalog: () => Promise<import('../shared/hostCatalog').HostCatalogState>
            onHostCatalog: (callback: (state: import('../shared/hostCatalog').HostCatalogState) => void) => () => void
            remoteNetworkOnline: () => void
            onRemoteSessionState: (callback: (data: { sessionId: string; info: import('../shared/remoteSession').RemoteConnectionInfo | null }) => void) => () => void
            addWorktreeWorkspace: (parentWorkspaceId: string, branchName: string) => Promise<IPCResult<Workspace>>
            removeWorkspace: (id: string, deleteBranch?: boolean) => Promise<boolean | { notice: string } | { error: string }>
            removeSession: (workspaceId: string, sessionId: string) => Promise<boolean>
            /** Ends it after the Undo wait (decision 0036); false when nothing waits here — end it with killTerminal + removeSession. */
            endSessionWithUndo: (workspaceId: string, sessionId: string) => Promise<boolean>
            /** False when there is no folder yet. */
            openAppLogFolder: () => Promise<boolean>
            undoSessionEnd: (sessionId: string) => Promise<boolean>
            getTerminalHostLoginEnded: () => Promise<import('../shared/terminalHostLogin').HostLoginEnded | null>
            onTerminalHostLoginEnded: (callback: (ended: import('../shared/terminalHostLogin').HostLoginEnded | null) => void) => () => void
            endAllAndReopen: () => Promise<void>
            getEndedSessions: () => Promise<import('../shared/endedSessions').EndedSessionRow[]>
            onEndedSessionsChanged: (callback: (rows: import('../shared/endedSessions').EndedSessionRow[]) => void) => () => void
            onSessionRestored: (callback: (restored: import('../shared/endedSessions').RestoredSession) => void) => () => void
            renameSession: (workspaceId: string, sessionId: string, newName: string) => Promise<true | { error: string }>
            reorderSessions: (workspaceId: string, sessionIds: string[]) => Promise<boolean>
            updateSessionMemo: (workspaceId: string, sessionId: string, memo: string, morePages?: string[], seen?: string[], from?: number[]) => Promise<boolean>
            starMemoPage: (sessionId: string, pages: string[], index: number, on: boolean) => Promise<MemoStars | null>
            onMemoStarred: (callback: (starred: { sessionId: string; stars: MemoStars }) => void) => () => void
            reorderWorkspaces: (workspaceIds: string[]) => Promise<boolean>
            togglePinWorkspace: (workspaceId: string) => Promise<boolean>
            togglePinSession: (workspaceId: string, sessionId: string) => Promise<boolean>
            /** Hides these sessions from the lists under one group id, or shows them again (null). Returns the ids it changed. */
            setSessionsPutAway: (sessionIds: string[], group: string | null) => Promise<string[]>
            setSessionLabels: (sessionId: string, change: { role?: string | null; tags?: string[] }) => Promise<{ role: string | null; tags: string[] } | { error: string }>
            getFolders: () => Promise<WorkspaceFolder[]>
            createFolder: (name: string) => Promise<WorkspaceFolder>
            renameFolder: (folderId: string, newName: string) => Promise<boolean>
            removeFolder: (folderId: string) => Promise<boolean>
            toggleFolderExpanded: (folderId: string) => Promise<boolean>
            setFoldersExpanded: (folderIds: string[], expanded: boolean) => Promise<boolean>
            moveWorkspaceToFolder: (workspaceId: string, folderId: string | null) => Promise<boolean>
            reorderFolders: (folderIds: string[]) => Promise<boolean>
            createPlayground: () => Promise<Workspace | null>

            // Settings
            getSettings: () => Promise<UserSettings>
            addHideRule: (rule: import('../shared/chatVisibility').HideRule) => Promise<boolean>
            saveSettings: (settings: UserSettings) => Promise<boolean>
            onSettingsChanged: (callback: (event: import('../shared/types').SettingsChangedEvent) => void) => () => void
            ptyDaemonRunning: () => Promise<import('../shared/types').PtyDaemonRunning | null>
            ptyDaemonKeptCount: () => Promise<number | null>
            onTerminalHostWaiting: (id: string, callback: (waiting: boolean) => void) => () => void
            startFreshTerminal: (id: string) => Promise<void>
            ptyDaemonEndKept: () => Promise<boolean>
            ptyDaemonLegacyCount: () => Promise<number>
            ptyDaemonEndLegacy: () => Promise<boolean>
            checkGitConfig: () => Promise<{ username: string; email: string } | null>

            // Dialog
            selectDirectory: () => Promise<string | null>
            revealInFinder: (filePath: string, baseCwd?: string) => Promise<boolean>
            showMessageBox: (options: { type: 'info' | 'warning' | 'error' | 'question'; title: string; message: string; detail?: string; buttons: string[]; icon?: string; defaultId?: number; cancelId?: number }) => Promise<{ response: number }>
            openExternal: (url: string) => Promise<{ success: boolean; error?: string }>

            // Templates
            getTemplates: () => Promise<any[]>
            saveTemplates: (templates: any[]) => Promise<boolean>

            // Getting started card + built-in agent rows (fb-1120b)
            gettingStartedGet: () => Promise<GettingStartedState | null>
            gettingStartedBegin: () => Promise<GettingStartedState | null>
            gettingStartedDismiss: () => Promise<GettingStartedState | null>
            gettingStartedCheck: () => Promise<GettingStartedState | null>
            onboardingGet: () => Promise<OnboardingState>
            onboardingFinish: (finish: OnboardingFinish) => Promise<{ onboarding: OnboardingState; gettingStarted: GettingStartedState | null }>
            onboardingWhatsNewSeen: (ids: string[]) => Promise<OnboardingState>
            onboardingAiStatus: (agent: AgentCli) => Promise<{ apiOn: boolean; skillPath: string | null }>
            onboardingInstallSkill: (agent: AgentCli) => Promise<SkillInstallResult>
            onboardingPickFolder: () => Promise<string | null>
            onboardingAddFolder: (path: string) => Promise<IPCResult<{ workspace: Workspace; added: boolean }>>
            agentCliStatus: () => Promise<AgentCliStatuses>

            // Split Terminal View
            openFullscreenTerminal: (sessionIds: string[]) => Promise<boolean>
            syncGridSessions: (sessionIds: string[]) => Promise<boolean>
            onGridSessionsUpdated: (callback: (sessionIds: string[]) => void) => () => void
            onGridViewStateChanged: (callback: (isOpen: boolean, sessionIds: string[]) => void) => () => void

            // Git
            getGitStatus: (workspacePath: string) => Promise<any>
            gitStage: (workspacePath: string, file: string) => Promise<boolean>
            gitStageFiles: (workspacePath: string, files: string[]) => Promise<boolean>
            gitStageAll: (workspacePath: string) => Promise<boolean>
            gitUnstage: (workspacePath: string, file: string) => Promise<boolean>
            gitUnstageAll: (workspacePath: string) => Promise<boolean>
            gitCommit: (workspacePath: string, message: string) => Promise<boolean>
            gitPush: (workspacePath: string) => Promise<boolean>
            gitPull: (workspacePath: string) => Promise<boolean>
            gitLog: (workspacePath: string, limit?: number) => Promise<any[]>
            gitReset: (workspacePath: string, commitHash: string, hard?: boolean) => Promise<boolean>
            gitCurrentBranches: (folders: string[]) => Promise<(string | null | undefined)[]>
            gitAskCurrentBranch: (folder: string) => Promise<string | null>
            gitListBranches: (workspacePath: string) => Promise<{ current: string; all: string[]; branches: any; worktreeBranches: string[] } | null>
            gitCheckout: (workspacePath: string, branchName: string) => Promise<boolean>
            gitMerge: (workspacePath: string, branchName: string) => Promise<{ success: boolean; data?: { merged: boolean; conflicts?: string[]; alreadyUpToDate?: boolean; uncommittedChanges?: boolean }; error?: string }>
            gitMergeAbort: (workspacePath: string) => Promise<{ success: boolean; error?: string }>
            gitDeleteBranch: (workspacePath: string, branchName: string, force?: boolean) => Promise<{ success: boolean; error?: string }>

            // GitHub CLI
            ghCheckAuth: () => Promise<{ authenticated: boolean; message: string }>
            ghAuthLogin: () => Promise<{ success: boolean; message: string }>
            ghCreatePR: (workspacePath: string, title: string, body: string) => Promise<{ success: boolean; url: string }>
            ghListPRs: (workspacePath: string) => Promise<any[]>
            ghRepoView: (workspacePath: string) => Promise<any>
            ghWorkflowStatus: (workspacePath: string) => Promise<IPCResult<any[]>>
            ghPushBranch: (workspacePath: string, branchName: string) => Promise<IPCResult<void>>
            ghMergePR: (workspacePath: string, prNumber: number) => Promise<{ success: boolean; message: string }>
            ghCreatePRFromWorktree: (workspacePath: string, branchName: string, title: string, body: string) => Promise<IPCResult<{ url: string }>>

            // Editor
            openInEditor: (workspacePath: string, editorType?: string) => Promise<{ success: boolean; editor?: string; error?: string }>
            openFileInEditor: (filePath: string, baseCwd: string, line?: number, column?: number) => Promise<{ success: boolean; error?: string }>
            /** ⌘-click on a terminal file link: pictures and documents in the Mac's own app, text and code (or any line) in the editor */
            openTerminalFileLink: (filePath: string, baseCwd: string, line?: number, column?: number) => Promise<{ success: boolean; error?: string }>

            // Terminal
            /** Opens a view on a terminal, spawning it if needed. Draw `snapshot`, then call terminalAttached. */
            createTerminal: (id: string, cwd: string, cols: number, rows: number, shell?: string) => Promise<TerminalAttachResult>
            /** The view drew the snapshot and listens for output; held output follows. */
            terminalAttached: (id: string, attachToken: number) => void
            resizeTerminal: (id: string, cols: number, rows: number) => Promise<void>
            killTerminal: (id: string) => Promise<void>
            hasRunningProcess: (id: string) => Promise<boolean>
            getTerminalPreview: (id: string, lineCount?: number) => Promise<string[]>
            writeTerminal: (id: string, data: string, source?: 'startup') => void
            onTerminalData: (id: string, callback: (data: string) => void) => () => void
            onTerminalRedraw: (id: string, callback: () => void) => () => void
            fitTerminalHere: (id: string, cols: number, rows: number, reason: FitHereReason) => Promise<FitHereResult>
            onTerminalHostSize: (id: string, callback: (size: HostSize | null) => void) => () => void

            // CLI Session Tracking
            onCliSessionDetected: (callback: (data: { workspaceId: string; sessionId: string; cliSessionId?: string; cliToolName: string; cliCommand?: string }) => void) => () => void
            onAgentPending: (callback: (data: { sessionId: string; agent: 'codex' | null }) => void) => () => void
            updateSessionCliInfo: (workspaceId: string, sessionId: string, cliSessionId: string, cliToolName: string, cliCommand?: string) => Promise<boolean>
            clearSessionCliInfo: (workspaceId: string, sessionId: string) => Promise<boolean>
            listAgentConversations: (sessionId: string) => Promise<AgentConversationList | AgentConversationFailure>
            connectAgentConversation: (sessionId: string, body: AgentConversationConnectInput) => Promise<AgentConversationConnectResult | AgentConversationFailure>
            writeRestoredTerminal: (sessionId: string, data: string) => void
            onSessionRestoreBlocked: (callback: (data: { sessionId: string; message: string }) => void) => () => void
            startupRepository: (sessionId: string) => Promise<string[] | null>
            getSessionResumeCommand: (sessionId: string) => Promise<string | undefined>
            watchCodexSession: (sessionId: string, command: string) => Promise<boolean>
            /** What to add to a new session's start command so its first prompt goes in with it; '' for none. Given once. */
            takeFirstPrompt: (sessionId: string) => Promise<string>
            rewriteCliCommand: (command: string) => Promise<{ command: string; cliSessionId: string; cliToolName: string; baseCommand: string } | null>

            // System Monitor
            getResourceMacs: () => Promise<{ here: string; others: import('../shared/sharedCrons').OwnerMac[] }>
            getResourcesNow: (macId: string | null) => Promise<ResourceAnswer<ResourcesNow>>
            getMacAppVersion: (macId: string | null) => Promise<string | null>
            getResourceHistory: (macId: string | null, asked: { range?: ResourceRange; from?: number; to?: number; points?: number }) => Promise<ResourceAnswer<ResourceHistoryView>>
            getResourcesAt: (macId: string | null, asked: { time?: number; limit?: number }) => Promise<ResourceAnswer<ResourcesAtView>>
            getSystemInfo: () => Promise<SystemInfo>
            getStatusReport: () => Promise<StatusCommandResult>

            // Ports
            onPortUpdate: (callback: (ports: { port: number, pid: number, command: string }[]) => void) => () => void
            killProcess: (pid: number) => Promise<boolean>
            refreshPorts: () => Promise<boolean>

            // Terminal Zoom
            onTerminalZoom: (callback: (key: string) => void) => () => void

            // Terminal Clear (Cmd+K)
            clearTerminal: (id: string) => void
            onTerminalClear: (id: string, callback: () => void) => () => void

            // UI Zoom
            zoomUi: (action: 'in' | 'out' | 'reset') => void

            // Shell Validation
            validateShellPath: (shellPath: string) => Promise<{ valid: boolean; resolvedPath?: string; error?: string }>

            // Editor Validation (opens folder picker if testDir not provided)
            validateEditorPath: (editorPath: string, testDir?: string) => Promise<{ valid: boolean; resolvedPath?: string; error?: string }>

            // Updates
            checkForUpdate: () => Promise<{ success: boolean; version?: string; hasUpdate?: boolean; optional?: boolean; error?: string; isDev?: boolean }>
            downloadUpdate: () => Promise<{ success: boolean; error?: string }>
            installUpdate: () => Promise<void>
            installUpdateLater: () => void
            onUpdateStatus: (callback: (status: { status: string; version?: string; percent?: number; message?: string; downloadFailed?: boolean; optional?: boolean; announce?: boolean }) => void) => () => void
            getAppVersion: () => Promise<string>
            feedbackRelay: (request: FeedbackRelayRequest) => Promise<FeedbackRelayResponse>
            feedbackTerminalContext: (sessionId: string | null) => Promise<FeedbackTerminalContext>
            /** A shell's last lines with colours, masked (the Board's and the Map's session panel). */
            shellPeek: (sessionId: string) => Promise<ShellPeek>
            sendShellLine: (sessionId: string, request: import('../shared/shellLine').ShellLineRequest) => Promise<import('../shared/shellLine').ShellLineResult>
            interruptShell: (sessionId: string) => Promise<boolean>
            /** Tells main whether the feedback widget is shown here; the phone page follows it */
            reportFeedbackMode: (on: boolean) => void
            /** macOS main window: the header row is the short split-view one — main re-centres the traffic lights. */
            setHeaderCompact: (compact: boolean) => void
            checkTools: () => Promise<{ git: boolean; gh: boolean; brew: boolean }>

            // File utilities (for drag & drop)
            getFilePath: (file: File) => string

            // File Search
            searchFiles: (workspacePath: string, searchQuery: string, name?: string) => Promise<{ success: boolean; files: Array<{ path: string; relativePath: string; name: string }>; error?: string }>
            cancelFileSearch: (name: string) => void
            searchContent: (workspacePath: string, searchQuery: string) => Promise<{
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
            }>
            cancelContentSearch: () => void
            readFileContent: (filePath: string, maxSize?: number) => Promise<{
                success: boolean;
                content?: string;
                error?: string;
                size?: number
            }>
            readImageAsBase64: (filePath: string, maxSize?: number) => Promise<{
                success: boolean;
                data?: string;
                mimeType?: string;
                error?: string;
                size?: number
            }>

            // Loop Dashboard
            promoteToLoop: (workspaceId: string) => Promise<IPCResult<LoopState>>
            listLoops: () => Promise<IPCResult<LoopState>>
            /** The main window's Loop tab is in front (true) or behind / closed (false): main sends loop and Autocron updates only then. */
            setLoopPageActive: (active: boolean) => void
            /** Main asks to show the Loop tab on a loop terminal (an attach run's «Open session»). */
            onLoopShowPage: (callback: (terminalId: string) => void) => () => void
            openLoopTerminal: (loopProjectId: string) => Promise<IPCResult<LoopSession>>
            restartLoop: (loopSessionId: string) => Promise<IPCResult<LoopSession>>
            removeLoopProject: (loopProjectId: string) => Promise<IPCResult<LoopState>>
            getLoopConfig: () => Promise<IPCResult<LoopDetectionConfig>>
            setLoopConfig: (config: LoopDetectionConfig) => Promise<IPCResult<LoopDetectionConfig>>
            onLoopUpdate: (callback: (payload: LoopUpdatePayload) => void) => () => void

            // Autocron
            listCrons: () => Promise<IPCResult<CronState>>
            createCron: (input: CronInput) => Promise<IPCResult<CronView>>
            updateCron: (id: string, input: CronInput, seen?: CronView) => Promise<CronSaveResult>
            removeCron: (id: string) => Promise<IPCResult<boolean>>
            runCron: (id: string) => Promise<IPCResult<CronRun>>
            openCronSession: (sessionId: string, terminal?: CronOpenTerminal) => Promise<IPCResult<boolean>>
            onCronState: (callback: (state: CronState) => void) => () => void

            // Agent hook integration
            getHookState: () => Promise<HookInstallState>
            setHookIntegration: (settings: HookIntegrationSettings) => Promise<IPCResult<HookInstallState>>
            getAgentStatusSnapshot: () => Promise<AgentStatusUpdate[]>
            reportObservedStatus: (terminalId: string, status: SessionStatus, source: AgentStatusSource) => void
            onAgentStatusUpdate: (callback: (update: AgentStatusUpdate) => void) => () => void

            // Usage
            getUsageList: () => Promise<UsageList>
            getUsageBar: () => Promise<UsageList>
            onUsageBarUpdate: (callback: (list: UsageList) => void) => () => void
            getUsageSnapshot: () => Promise<UsageSnapshot>
            setUsageAlerts: (settings: UsageAlertSettings) => Promise<boolean>
            onUsageUpdate: (callback: (snapshot: UsageSnapshot) => void) => () => void

            // Diff review
            getDiffSummary: (workspaceId: string, base: DiffBase) => Promise<IPCResult<DiffSummary>>
            getFileDiff: (workspaceId: string, filePath: string, base: DiffBase) => Promise<IPCResult<FileDiff>>

            // AI Control API
            getControlApiState: () => Promise<ControlApiState>
            setControlApi: (settings: ControlApiSettings) => Promise<ControlApiState>
            regenerateControlApiToken: () => Promise<ControlApiState>
            releaseAiSession: (sessionId: string) => Promise<boolean>
            onControlApiSession: (callback: (event: ControlApiSessionEvent) => void) => () => void
            getSessionScreenStatuses: () => Promise<SessionScreenStatusMessage>
            reportChatDrafts: (sessionIds: string[]) => void
            setOnScreenSessions: (sessionIds: string[]) => void
            /** A Board or Map tab is open in the main window (the status poller runs for it — agent visualisation ③ ④). */
            setAppPageTabOpen: (tab: AppPageTabWithStatus, open: boolean) => void
            onSessionScreenStatus: (callback: (message: SessionScreenStatusMessage) => void) => () => void
            getYourTurn: () => Promise<YourTurnMarks>
            /** The marks a window kept before main did; true once main has them on the disk. */
            takeOverYourTurn: (raw: string) => Promise<boolean>
            checkYourTurn: (turns: EndedTurn[]) => Promise<TurnsChecked>
            onYourTurn: (callback: (marks: YourTurnMarks) => void) => () => void

            // Related sessions (the Map tab's Around · List, decision 0017)
            getSessionRelations: () => Promise<SessionRelation[]>
            onSessionRelations: (callback: (relations: SessionRelation[]) => void) => () => void
            clearOpenInChat: (sessionId: string) => Promise<boolean>
            sessionShellInFront: (sessionId: string) => Promise<boolean>
            addSessionRelation: (from: string, to: string) => Promise<boolean>
            removeSessionRelation: (a: string, b: string) => Promise<boolean>
            // Sidebar "All sessions" session folders
            getSessionFolders: () => Promise<SessionFolder[]>
            onSessionFolders: (callback: (folders: SessionFolder[]) => void) => () => void
            createSessionFolder: (name: string) => Promise<SessionFolder | null>
            renameSessionFolder: (folderId: string, name: string) => Promise<boolean>
            removeSessionFolder: (folderId: string) => Promise<boolean>
            setSessionFoldersExpanded: (folderIds: string[], expanded: boolean) => Promise<boolean>
            moveSessionToSessionFolder: (sessionId: string, folderId: string | null) => Promise<boolean>
            reorderSessionFolders: (folderIds: string[]) => Promise<boolean>
            getRecentSessions: () => Promise<string[]>
            pushRecentSession: (sessionId: string) => Promise<void>
            /** The tab row at the top of the main area (shared/sessionTabs.ts). */
            getSessionTabs: () => Promise<import('../shared/sessionTabs').SessionTabsState>
            setSessionTabs: (state: import('../shared/sessionTabs').SessionTabsState) => Promise<void>
            /** The ids in the order the sidebar draws sessions (sessionsInSidebarOrder) — the phone's list starts from it. */
            reportSidebarSessionOrder: (sessionIds: string[]) => void
            /** Every Mac's requests, newest first. */
            getInbox: () => Promise<import('../shared/sharedInbox').InboxRow[]>
            /** Waits for a session of another Mac to show here; the answer is its id. */
            openInboxElsewhere: (macId: string, sessionId: string) => Promise<import('../shared/sharedCrons').OwnerAnswer<string>>
            onInbox: (callback: (requests: import('../shared/sharedInbox').InboxRow[]) => void) => () => void
            markInboxRead: (id: string) => Promise<void>
            markInboxAllRead: () => Promise<void>
            /** Drops every read request (the inbox's «Clear read»); resolves to how many went. */
            clearInboxRead: () => Promise<number>
            /** Session notices (decision 0025) with every target session's state. */
            getQuickReplySource: () => Promise<import('../shared/quickReplySource').QuickReplySourceView>
            chooseQuickReplySource: (macId: string | null) => Promise<void>
            onQuickReplySourceChanged: (callback: () => void) => () => void
            getTextHooks: () => Promise<TextHooksState>
            getOtherMacTextHooks: (macId: string) => Promise<OtherMacTextHooksAnswer>
            onTextHooksChanged: (callback: () => void) => () => void
            saveTextHook: (id: string | null, input: TextHookInput, ownerId?: string, rev?: string) => Promise<TextHookResult>
            removeTextHook: (id: string, ownerId?: string, rev?: string) => Promise<TextHookResult>
            undoTextHook: (id: string, ownerId?: string, rev?: string) => Promise<TextHookResult>
            muteTextHook: (id: string, ownerId: string, muted: boolean) => Promise<TextHookResult>
            recoverTextHooks: (token: string) => Promise<TextHookResult>
            receiveTextHooks: (receiving: boolean) => Promise<TextHookResult>
            suggestTextHookFiles: (typed: string) => Promise<string[]>
            pickTextHookFile: () => Promise<string | null>
            getNotices: () => Promise<NoticeView[]>
            /** The other Macs a notice can go to (decision 0034). */
            getNoticeMacs: () => Promise<Array<{ id: string; name: string }>>
            /** A notice changed (or a session's state in one): read getNotices again. */
            onNoticesChanged: (callback: () => void) => () => void
            createNotice: (draft: NoticeDraft) => Promise<NoticeCallResult>
            updateNotice: (id: string, draft: Partial<NoticeDraft>) => Promise<NoticeCallResult>
            /** Ends it now; `sessionIds` get the release line (`text`, or the notice's own text). */
            releaseNotice: (id: string, sessionIds: string[], text?: string) => Promise<NoticeCallResult>
            /** Ends a notice made on another Mac on this one alone. */
            stopNoticeHere: (id: string) => Promise<NoticeCallResult>
            removeNotice: (id: string) => Promise<NoticeCallResult>
            getChecklists: () => Promise<Checklist[]>
            onChecklists: (callback: (checklists: Checklist[]) => void) => () => void
            createChecklist: (title: string, workspaceId?: string) => Promise<string | null>
            updateChecklist: (id: string, patch: { starred?: boolean; tags?: string[]; title?: string; due?: string | null; workspaceId?: string | null }) => Promise<boolean>
            removeChecklist: (id: string) => Promise<boolean>
            addChecklistItem: (id: string, text: string) => Promise<boolean>
            updateChecklistItem: (id: string, itemId: string, patch: { text?: string; done?: boolean }) => Promise<boolean>
            removeChecklistItem: (id: string, itemId: string) => Promise<boolean>
            setChecklistItemWork: (id: string, itemId: string, patch: { assignee?: string | null; status?: string; due?: string | null; dueSeen?: string | null }) => Promise<{ ok: true } | { ok: false; message: string; changed?: true }>
            /** A question is read (it stops counting as waiting for a look, and can still be answered), or unread again. */
            markChecklistQuestionRead: (id: string, itemId: string, read: boolean, askId?: string) => Promise<{ ok: true } | { ok: false; message: string }>
            /** The same on the Mac the bot is on. */
            markRemoteBotQuestionRead: (hostId: string, checklistId: string, itemId: string, read: boolean, askId?: string | null) => Promise<RemoteBotActionResult>
            reopenChecklistQuestion: (id: string, itemId: string, answerId: string) => Promise<{ ok: true } | { ok: false; message: string }>
            answerChecklistItem: (id: string, itemId: string, text: string, askId?: string, anyway?: boolean | 'record') => Promise<{ ok: true } | { ok: false; message: string }>
            listBots: () => Promise<{ root: string; bots: BotView[] }>
            createBot: (name: string, soul?: string) => Promise<{ ok: true } | { ok: false; message: string }>
            wakeBot: (name: string, prompt: string) => Promise<{ ok: true; sessionId: string; status: string; note?: string } | { ok: false; message: string }>
            /** Takes a session's bot mark off; the session stays (no session is made a bot's from the window). */
            clearSessionBot: (sessionId: string) => Promise<{ ok: true } | { ok: false; message: string }>
            /** The bots of each Remote host that runs CLI Manager — read over its Control API, the last answer kept. */
            listRemoteBots: () => Promise<RemoteBotHost[]>
            remoteBotDetails: (hostId: string, name: string) => Promise<RemoteBotDetails>
            remoteBotMemory: (hostId: string, name: string) => Promise<{ memory: BotMemoryView | null; problem: string | null }>
            wakeRemoteBot: (hostId: string, name: string, prompt: string) => Promise<RemoteBotActionResult>
            undoRemoteBotMemoryTidy: (hostId: string, name: string) => Promise<RemoteBotActionResult>
            remoteBotCron: (hostId: string, cronId: string, action: 'run' | 'pause' | 'resume') => Promise<RemoteBotActionResult>
            /** MEMORY.md · SOUL.md edited on the bot screen; `changed`: the file is another version now, nothing was saved. */
            saveBotText: (name: string, file: BotTextName, text: string, revision: string) => Promise<BotSaveResult>
            /** bot.json's command; '' puts back the default. */
            saveBotCommand: (name: string, command: string, revision: string) => Promise<BotSaveResult>
            /** The same on another Mac, through its Control API. */
            saveRemoteBotText: (hostId: string, name: string, file: BotTextName, text: string, revision: string) => Promise<BotSaveResult>
            saveRemoteBotCommand: (hostId: string, name: string, command: string, revision: string) => Promise<BotSaveResult>
            saveBotProfile: (name: string, change: BotProfileChange) => Promise<BotSaveResult>
            saveRemoteBotProfile: (hostId: string, name: string, change: BotProfileChange) => Promise<BotSaveResult>
            botPicture: (hostId: string | null, name: string) => Promise<string | null>
            botDetails: (name: string) => Promise<{ ok: true; details: BotDetails } | { ok: false; message: string }>
            /** Opens a bot on its own Mac; resolves once its session shows here (slice 3b), or says why not. */
            openRemoteBot: (hostId: string, name: string) => Promise<RemoteBotOpenResult>
            /** A bot's checklist items on its own Mac (read only while its list is open); the last answer kept when a read fails. */
            listRemoteBotItems: (hostId: string, name: string) => Promise<RemoteBotItems>
            /** Answers a bot's needs_you item on its own Mac — that Mac moves it back to working and wakes the bot. */
            answerRemoteBotItem: (hostId: string, name: string, checklistId: string, itemId: string, text: string, askId?: string | null) => Promise<RemoteBotAnswerResult>
            /** The bot's session, opened in its home when it has none (nothing typed). */
            openBot: (name: string) => Promise<{ ok: true; sessionId: string; status: string } | { ok: false; message: string }>
            undoBotMemoryTidy: (name: string) => Promise<{ ok: true; lines: number } | { ok: false; message: string }>
            peekSessions: (sessionIds: string[]) => Promise<SessionPeek[]>
            getPhoneState: (options?: { tailscale?: boolean }) => Promise<PhoneState>
            setPhoneEnabled: (enabled: boolean) => Promise<PhoneState>
            startPhonePairing: (role: 'drive' | 'watch') => Promise<PhoneState>
            cancelPhonePairing: () => Promise<PhoneState>
            revokePhoneDevice: (id: string) => Promise<PhoneState>
            revokeAllPhoneDevices: () => Promise<PhoneState>
            setPhoneMacOrder: (macOrder: PhoneMacOrderEntry[]) => Promise<PhoneState>
            testPhonePush: () => Promise<PhoneTestPushResult>
            onPhoneStateChanged: (callback: (state: PhoneState) => void) => () => void
            /** a phone ended a session (f683eafe r2): the sidebar's notice */
            onPhoneEndedSession: (callback: (ended: PhoneEndedSession) => void) => () => void
            getConversation: (sessionId: string, limit?: number, options?: ConversationReadOptions) => Promise<ConversationSnapshot | null>
            subscribeConversation: (sessionId: string) => Promise<void>
            unsubscribeConversation: (sessionId: string) => Promise<void>
            onConversationChanged: (callback: (change: { sessionId: string; revision: number }) => void) => () => void
            sendChatMessage: (sessionId: string, text: string, options?: ChatSendOptions) => Promise<ChatSendResult>
            cancelQueuedChat: (sessionId: string) => Promise<void>
            placeChatDraftInTerminal: (sessionId: string, text: string) => Promise<DraftToTerminalResult>
            fetchRemoteChatFile: (sessionId: string, path: string, maxBytes?: number, local?: import('../shared/conversation').LocalPreview) => Promise<import('../shared/conversation').RemoteFileResult>
            readRemoteChatPicture: (sessionId: string, path: string) => Promise<string | null>
            uploadRemoteChatAttachment: (sessionId: string, name: string, bytes: Uint8Array) => Promise<AttachResult>
            takeTerminalDraft: (sessionId: string, returned?: string) => Promise<DraftFromTerminalResult>
            discardQueuedChat: (sessionId: string, id: string) => Promise<boolean>
            sendQueuedChatNow: (sessionId: string, id: string) => Promise<ChatSendResult>
            interruptChat: (sessionId: string) => Promise<InterruptResult>
            forkChat: (sessionId: string, request: import('../shared/conversation').ChatForkRequest) => Promise<import('../shared/conversation').ChatForkResult>
            listClosedMemos: () => Promise<ClosedMemo[]>
            removeClosedMemo: (sessionId: string) => Promise<boolean>
            onClosedMemosChanged: (callback: (memos: ClosedMemo[]) => void) => () => void
            listStars: () => Promise<StarredMessage[]>
            starMessage: (sessionId: string, turn: StarTurnRef) => Promise<StarResult>
            unstarMessage: (id: string) => Promise<StarResult>
            moveStar: (id: string, sessionId: string | null, goesOn: boolean, turn?: StarTurnRef) => Promise<StarMoveResult>
            undoStarMove: (id: string, sessionId: string | null) => Promise<StarResult>
            noteStar: (id: string, note: string) => Promise<StarResult>
            restoreStar: (id: string) => Promise<StarResult>
            getStarText: (id: string) => Promise<string | null>
            getStarReach: (id: string) => Promise<StarReach | null>
            reopenStar: (id: string) => Promise<StarReopenResult>
            onStarsChanged: (callback: (stars: StarredMessage[]) => void) => () => void
            getChatThreads: (sessionId: string) => Promise<import('../shared/conversation').ChatThread[]>
            subscribeChatThreads: (sessionId: string) => Promise<void>
            unsubscribeChatThreads: (sessionId: string) => Promise<void>
            onChatThreadsChanged: (callback: (change: { sessionId: string }) => void) => () => void
            /** every parent's threads for the sidebar's Threads list; `false` skips the quotes (badge count) */
            getAllChatThreads: (quotes?: boolean) => Promise<import('../shared/conversation').ChatThreadEntry[]>
            subscribeAllChatThreads: () => Promise<void>
            unsubscribeAllChatThreads: () => Promise<void>
            onAllChatThreadsChanged: (callback: () => void) => () => void
            getChatImage: (sessionId: string, ref: string) => Promise<string | null>
            getChatToolOutput: (sessionId: string, ref: string) => Promise<string | null>
            listChatCommands: (sessionId: string) => Promise<ChatCommand[]>
            listChatBackgroundTasks: (sessionId: string) => Promise<BackgroundTaskList>
            saveChatAttachment: (name: string, bytes: Uint8Array) => Promise<AttachResult>
            openChatPath: (target: string, sessionId?: string) => Promise<{ success: boolean; error?: string }>
            openDocPreview: (target: string) => Promise<DocPreviewOpenResult>
            dictationStatus: () => Promise<DictationStatus>
            dictationLocales: () => Promise<DictationLocalesResult>
            startDictation: (context?: DictationStartContext) => Promise<DictationStartResult>
            stopDictation: (id: number) => Promise<void>
            cancelDictation: (id: number, reason?: DictationCancelReason) => Promise<void>
            reportDictation: (id: number, outcome: DictationOutcome) => Promise<void>
            /** 'opened', 'missing' (nothing kept yet) or Finder's error */
            openDictationLogFolder: () => Promise<string>
            deleteDictationLog: () => Promise<void>
            onDictationEvent: (callback: (event: DictationEvent) => void) => () => void
            answerPrompt: (sessionId: string, answer: PromptAnswer) => Promise<PromptAnswerResult>
            // Plugins (decision 0016)
            pluginsOverview: () => Promise<PluginsOverview>
            setPluginsEnabled: (enabled: boolean) => Promise<void>
            setPluginEnabled: (id: string, enabled: boolean) => Promise<PluginActionResult>
            restartPlugin: (id: string) => Promise<PluginActionResult>
            removePlugin: (id: string) => Promise<PluginActionResult>
            choosePluginFolder: () => Promise<string | null>
            previewPluginFolder: (folder: string) => Promise<PluginPreviewResult>
            previewPluginGithub: (spec: string) => Promise<PluginPreviewResult>
            browsePlugins: (query: string, sort: PluginBrowseSort) => Promise<PluginBrowseResult>
            checkPluginUpdate: (id: string) => Promise<PluginPreviewResult>
            previewPluginOtherMacs: (id: string) => Promise<PluginPreviewResult>
            pluginInstallMacs: (token: string) => Promise<PluginInstallMac[] | null>
            checkPluginInstall: (token: string, id: string) => Promise<PluginInstallOutcome>
            approvePluginInstall: (token: string, macs?: PluginInstallChoice[]) => Promise<PluginApprovalResult>
            cancelPluginInstall: (token: string) => Promise<void>
            pluginMentions: (query: string, sessionId: string, trigger?: string) => Promise<PluginMentionGroup[]>
            pluginMentionTriggers: () => Promise<string[]>
            openPluginPanel: (id: string) => Promise<PluginPanelOpenResult>
            parsePluginGithub: (spec: string) => Promise<{ repo: string; ref: string | null } | null>
            callPlugin: (id: string, method: string, params: unknown) => Promise<PluginCallResult>
            logPluginPanelError: (id: string, text: string) => Promise<boolean>
            listPluginFeedback: (id: string) => Promise<PluginFeedbackList | null>
            savePluginFeedback: (id: string, input: PluginFeedbackSaveInput) => Promise<PluginFeedbackResult>
            editPluginFeedback: (id: string, feedbackId: string, text: string) => Promise<PluginFeedbackResult>
            reopenPluginFeedback: (id: string, feedbackId: string) => Promise<PluginFeedbackResult>
            deletePluginFeedback: (id: string, feedbackId: string) => Promise<PluginActionResult>
            capturePluginFeedback: (rect: { x: number; y: number; width: number; height: number }) => Promise<string | null>
            onPluginsChanged: (callback: () => void) => () => void
            onPluginInstallProgress: (callback: (progress: PluginInstallProgress) => void) => () => void
            onPluginInstallRequest: (callback: (preview: PluginInstallPreview) => void) => () => void
            onPluginFrameCloseKey: (callback: () => void) => () => void
            onPluginFrameShortcut: (callback: (press: import('../shared/shortcutKeys').KeyPress & { repeat: boolean }) => void) => () => void
        }
    }
}

export {}
