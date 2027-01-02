/// <reference types="vite/client" />
import type { NewRemoteSessionRequest, RemoteCodePreview } from '../../shared/remoteSession'
import type { UsageList } from '../../shared/usageList'

import type { WorktreeChanges, FitHereReason, FitHereResult, HostSize } from '../../shared/types'
import type { BotWebhookChange, BotWebhookState } from '../../shared/botWebhooks'
import { ElectronAPI } from '@electron-toolkit/preload'
import { Workspace, TerminalSession, UserSettings, IPCResult, PortInfo, UsageSnapshot, AgentStatusUpdate, HookInstallState, HookIntegrationSettings, UsageAlertSettings, DiffBase, DiffSummary, FileDiff, SessionStatus, AgentStatusSource } from '../../shared/types'

declare global {
    interface Window {
        electron: ElectronAPI
        api: {
            getWorkspaces: (restoring?: boolean) => Promise<Workspace[]>
            onWorktreesChanged: (callback: (changes: WorktreeChanges) => void) => () => void
            onWorkspaceReadDelay: (callback: (data: { folder: string; retry: boolean; treesDone?: boolean }) => void) => () => void
            syncWorktreeWorkspaces: (onlyFolder?: string) => Promise<IPCResult<{ imported: number; removed: number; updated: number }>>
            addWorkspace: () => Promise<IPCResult<Workspace> | null>
            clearOpenInChat: (sessionId: string) => Promise<boolean>
            remoteCodePreview: (workspaceId: string) => Promise<RemoteCodePreview | null>
            cancelRemoteCode: (id: string) => void
            addSession: (workspaceId: string, type: 'regular' | 'worktree', branchName?: string, initialCommand?: string, sessionName?: string, templateId?: string, remote?: NewRemoteSessionRequest) => Promise<IPCResult<TerminalSession> | null>
            getRemoteLaunchCommand: (sessionId: string) => Promise<string | undefined>
            listSshHosts: () => Promise<string[]>
            listRemoteHosts: () => Promise<import('../../shared/remoteHosts').RemoteHost[]>
            getSessionsFromOtherMacs: () => Promise<{ enabled: boolean; dismissed: string[] }>
            setSessionsFromOtherMacs: (enabled: boolean) => Promise<{ enabled: boolean; dismissed: string[] }>
            onSessionsFromOtherMacsChanged: (callback: (enabled: boolean) => void) => () => void
            getLocalClaudeAccount: () => Promise<import('../../shared/localClaudeAccount').LocalClaudeAccountView>
            setLocalClaudeAccount: (input: { mode: 'none' } | { mode: 'fixed'; name: string }) => Promise<{ ok: true; view: import('../../shared/localClaudeAccount').LocalClaudeAccountView } | { ok: false }>
            onLocalClaudeAccountChanged: (callback: (view: import('../../shared/localClaudeAccount').LocalClaudeAccountView) => void) => () => void
            addRemoteHost: (input: import('../../shared/remoteHosts').RemoteHostInput) => Promise<import('../../shared/remoteHosts').RemoteHostSaveResult>
            updateRemoteHost: (id: string, input: import('../../shared/remoteHosts').RemoteHostInput) => Promise<import('../../shared/remoteHosts').RemoteHostSaveResult>
            removeRemoteHost: (id: string) => Promise<boolean>
            getMacGroup: () => Promise<import('../../shared/macGroup').MacGroupView>
            confirmMacGroup: (macIds: string[], shown: import('../../shared/macGroup').GroupShown) => Promise<{ ok: true } | { ok: false; message: string }>
            startAddMac: (address: string, newKey?: boolean) => Promise<import('../../shared/macGroup').GroupAddStep>
            signInToMac: (cols: number, rows: number) => Promise<boolean>
            typeToMac: (data: string) => void
            lookAtMac: () => Promise<import('../../shared/macGroup').GroupAddStep>
            confirmAddMac: () => Promise<{ ok: true } | { ok: false; message: string; changed?: true }>
            cancelAddMac: () => Promise<void>
            onMacSignIn: (callback: (said: { data?: string; signedIn?: boolean }) => void) => () => void
            planMacRemoval: (macId: string) => Promise<import('../../shared/macGroup').GroupRemovePlan | null>
            removeFromMacGroup: (macId: string, shown: import('../../shared/macGroup').GroupRemovePlan) => Promise<{ ok: true } | { ok: false; message: string }>
            stopWaitingForMac: (macId: string) => Promise<void>
            macGroupNotNow: () => Promise<void>
            makeMacLogins: (macId: string) => Promise<{ ok: true } | { ok: false; message: string }>
            onMacGroupChanged: (callback: () => void) => () => void
            checkRemoteHost: (id: string) => Promise<import('../../shared/remoteHosts').RemoteHostCheckResult>
            onRemoteHostsChanged: (callback: (hosts: import('../../shared/remoteHosts').RemoteHost[]) => void) => () => void
            listRemoteTmuxSessions: (host: string) => Promise<{ sessions: Array<{ socket: 'climanager' | 'default'; name: string; attached: number; created: number }>; error?: string }>
            onRemoteConversation: (callback: (data: import('../../shared/remoteSession').RemoteConversationChange[]) => void) => () => void
            getRemoteSessionStates: () => Promise<Record<string, import('../../shared/remoteSession').RemoteConnectionInfo>>
            remoteRetryNow: (sessionId: string) => Promise<boolean>
            remoteNetworkOnline: () => void
            onRemoteSessionState: (callback: (data: { sessionId: string; info: import('../../shared/remoteSession').RemoteConnectionInfo | null }) => void) => () => void
            addWorktreeWorkspace: (parentWorkspaceId: string, branchName: string) => Promise<IPCResult<Workspace>>
            removeWorkspace: (id: string, deleteBranch?: boolean) => Promise<boolean | { notice: string } | { error: string }>
            removeSession: (workspaceId: string, sessionId: string) => Promise<boolean>
            renameSession: (workspaceId: string, sessionId: string, newName: string) => Promise<true | { error: string }>
            reorderSessions: (workspaceId: string, sessionIds: string[]) => Promise<boolean>
            createPlayground: () => Promise<Workspace | null>

            // Settings
            getSettings: () => Promise<UserSettings>
            getBotWebhooks: () => Promise<BotWebhookState>
            changeBotWebhooks: (change: BotWebhookChange) => Promise<BotWebhookState & { secret?: string }>
            onBotWebhooksChanged: (callback: () => void) => () => void
            addHideRule: (rule: import('../../shared/chatVisibility').HideRule) => Promise<boolean>
            saveSettings: (settings: UserSettings) => Promise<boolean>
            onSettingsChanged: (callback: (event: import('../../shared/types').SettingsChangedEvent) => void) => () => void
            ptyDaemonRunning: () => Promise<import('../../shared/types').PtyDaemonRunning | null>
            ptyDaemonKeptCount: () => Promise<number | null>
            onTerminalHostWaiting: (id: string, callback: (waiting: boolean) => void) => () => void
            startFreshTerminal: (id: string) => Promise<void>
            ptyDaemonEndKept: () => Promise<boolean>
            ptyDaemonLegacyCount: () => Promise<number>
            ptyDaemonEndLegacy: () => Promise<boolean>
            checkGitConfig: () => Promise<{ username: string; email: string } | null>
            checkTools: () => Promise<{ git: boolean; gh: boolean; brew: boolean }>
            getAppVersion: () => Promise<string>

            // Dialog
            selectDirectory: () => Promise<string | null>
            revealInFinder: (filePath: string, baseCwd?: string) => Promise<boolean>
            showMessageBox: (options: { type: 'info' | 'warning' | 'error' | 'question'; title: string; message: string; buttons: string[]; icon?: string }) => Promise<{ response: number }>

            // Templates
            getTemplates: () => Promise<any[]>
            saveTemplates: (templates: any[]) => Promise<boolean>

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
            gitListBranches: (workspacePath: string) => Promise<{ current: string; all: string[]; branches: any } | null>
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

            // Terminal
            createTerminal: (id: string, cwd: string, cols: number, rows: number, shell?: string) => Promise<boolean>
            resizeTerminal: (id: string, cols: number, rows: number) => Promise<void>
            killTerminal: (id: string) => Promise<void>
            hasRunningProcess: (id: string) => Promise<boolean>
            writeTerminal: (id: string, data: string, source?: 'startup') => void
            onTerminalData: (id: string, callback: (data: string) => void) => () => void
            onTerminalRedraw: (id: string, callback: () => void) => () => void
            fitTerminalHere: (id: string, cols: number, rows: number, reason: FitHereReason) => Promise<FitHereResult>
            onTerminalHostSize: (id: string, callback: (size: HostSize | null) => void) => () => void

            // Ports
            onPortUpdate: (callback: (ports: PortInfo[]) => void) => () => void
            killProcess: (pid: number) => Promise<boolean>
            refreshPorts: () => Promise<boolean>

            // Terminal Zoom
            onTerminalZoom: (callback: (key: string) => void) => () => void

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
        }
    }
}
