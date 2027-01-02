import { app, shell, BrowserWindow, ipcMain, dialog, nativeImage, Tray, Menu, Notification, webContents, powerMonitor, systemPreferences } from 'electron'
import path, { join } from 'path'
import { electronApp, is } from '@electron-toolkit/utils'
import { autoUpdater } from 'electron-updater'
import icon from '../../resources/icon.png?asset'
import logoIcon from '../../resources/logo-final.png?asset'
import Store from 'electron-store'
import { withoutWorkspace } from '../shared/worktreeRows'
import { validRule, validRules } from '../shared/chatVisibility'
import { AppConfig, Workspace, TerminalSession, TerminalTemplate, UserSettings, IPCResult, WorkspaceFolder, LOOP_CHANNELS, LoopDetectionConfig, LoopState, LoopSession, PromoteToLoopRequest, OpenLoopTerminalRequest, RestartLoopRequest, RemoveLoopProjectRequest, HookIntegrationSettings, UsageAlertSettings, UsageSnapshot, HookInstallState, AgentStatusUpdate, DEFAULT_HOOK_INTEGRATION, DEFAULT_USAGE_ALERTS, DiffBase, DiffSummary, FileDiff, SessionStatus, AgentStatusSource, ControlApiSettings, ControlApiState, DEFAULT_CONTROL_API, DEFAULT_PHONE, SESSION_SCREEN_STATUS_CHANNEL, APP_PAGE_TAB_OPEN_CHANNEL, effectiveShortcuts, DEFAULT_LOOP_DETECTION, SETTINGS_CHANGED_CHANNEL, homeWorkspaceShown, sessionStatusShown, withLiveSettingsKept } from '../shared/types'
import { CHORD_TIMEOUT_MS, chordDigit, frameShortcutFor, type KeyPress } from '../shared/shortcutKeys'
import { v4 as uuidv4 } from 'uuid'
import { simpleGit } from 'simple-git'
import { CurrentBranches } from './currentBranch'
import { WorktreeEdits } from './worktreeEdits'
import { WorkspaceReads, currentGitBranch, listWorktrees, probeFolder, startupRepository, type WorktreeFile } from './workspaceReads'
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync, readFileSync } from 'fs'
import { access, lstat, open, realpath } from 'fs/promises'
import { exec, execFile, execFileSync } from 'child_process'
import { createHash } from 'crypto'
import { promisify } from 'util'
import { setTimeout as delay } from 'node:timers/promises'
import os from 'os'
import { rgPath } from '@vscode/ripgrep'

import { appLog } from './appLog'
import { startAppLog } from './appLogSetup'
import { tidyAtStart } from './tidyAtStart'
import { TerminalManager, processAgeSeconds, type QuitWatch } from './TerminalManager'
import { PtyDaemonClient, ptyDaemonPaths } from './ptyDaemon/PtyDaemonClient'
import { endAllAndReopen, reopenDialogFor, TerminalHostLogin } from './terminalHostLogin'
import { StoppedMacs } from './stoppedMacs'
import { HOST_LOGIN_CHANNEL, hostLoginEndedInbox, type HostLoginEnded } from '../shared/terminalHostLogin'
import { commandTransport, sshBridgeTransport } from './ptyDaemon/remoteTransport'
import { FOREIGN_SESSIONS_FOLDER, ForeignSessions, SESSIONS_FROM_OTHER_MACS_CHANNEL } from './ForeignSessions'
import { HostSessions, hostSessionsHosts, type HostSessionsHost } from './HostSessions'
import { BotCopyRows } from './botCopyRows'
import { HostCatalog } from './HostCatalog'
import { HOST_CATALOG_CHANNEL } from '../shared/hostCatalog'
import { cronRev, SharedWorkRows } from './sharedWorkRows'
import { HostSessionKeeper } from './HostSessionKeeper'
import { maskSecretLines } from './maskSecrets'
import { createPullRequest, ripgrepJson } from './textCommands'
import { CANCELLED_SEARCH, WindowSearches } from './contentSearch'
import { TailscaleStatus } from './phone/tailscaleStatus'
import { AddMac } from './group/AddMac'
import { remoteHostLabel } from '../shared/remoteSession'
import { groupDir, ownDestinations, signInControlPath, signInHostKeys, writePrivate } from './group/groupFiles'
import { GroupLogins } from './group/GroupLogins'
import { MacGroup, type GroupDirectMac } from './group/MacGroup'
import { readSelfReach, type SelfReach } from './group/selfReach'
import { aliasMac, idNow, liveRows, readGroupShown, type GroupTold } from '../shared/macGroup'
import { askOverSsh, openOverSsh, tellOverSsh } from './group/groupOverSsh'
import { ToldFolder } from './group/toldFolder'
import { NoticeShare } from './NoticeShare'
import { ITEM_CHANGED_CODE, OWNER_CALLS_CLIENT, OwnerCalls, type OwnerCallsDeps } from './OwnerCalls'
import { SharedChecklists } from './SharedChecklists'
import { SharedCrons } from './SharedCrons'
import { SharedLoops } from './SharedLoops'
import { SharedInbox } from './SharedInbox'
import { ABOUT_THIS_MAC, aboutMac, type InboxRow, type ReadRequest } from '../shared/sharedInbox'
import type { OwnerAnswer } from '../shared/sharedCrons'
import type { InboxRequest, WorktreeChanges } from '../shared/types'
import { LoopLauncher } from './LoopLauncher'
import { isSharedKind } from '../shared/sharedWork'
import { REMOTE_BOT_SHOW_MS, RemoteBots, REMOTE_BOT_LOOK_AGAIN_MS, REMOTE_BOTS_CLIENT } from './RemoteBots'
import type { PtyDaemonRemoteState } from './ptyDaemon/protocol'
import { PortManager } from './PortManager'
import { SystemMonitor } from './SystemMonitor'
import { OtherMacResources } from './resources/otherMacs'
import { OtherMacTextHooks } from './otherMacTextHooks'
import { readAtRequest, readHistoryRequest } from './resources/requests'
import { ResourceHistory } from './resources/ResourceHistory'
import { SessionsByPid } from './resources/sessionsByPid'
import type { ResourceAnswer, ResourceHistoryView, ResourcesAtView, ResourcesNow } from '../shared/resources'
import { createStatusService, registerStatusCommandIpc } from './statusCommand'
import { countSessionActivity, sessionActivityHere } from './systemMonitorInfo'
import { CLISessionTracker } from './CLISessionTracker'
import { codexResumeFromArgv, CodexSessionLocator, type CodexLink } from './CodexSessionLocator'
import { AgentConversations, AgentConversationError } from './agentConversations'
import { agentResumeInput, claudeCommandsOf, decideAgentCommand, inClaudeHome, newSessionOpensInChat, opencodeInitialAfterNew, preferredSessionView, savedClaudeCommand } from '../shared/agentCommand'
import { listsAgyTasks, listsCodexTasks, screenBackground } from './screenLines'
import type { AgentConversationConnectInput } from '../shared/conversation'
import { LoopManager } from './LoopManager'
import { HookInstaller, hookIntegrationAllowed } from './HookInstaller'
import { AgentHookBridge } from './AgentHookBridge'
import { settleHookAwaiting } from './hookRunning'
import { awaitsAgent, launchStep, remoteStartCommand, showsTyped, startsAgent, typeRemoteStart, REMOTE_AGENT_STARTING, REMOTE_RESUME_GRACE_MS, type RemoteStart } from './remoteResume'
import { AgentStatusResolver, TerminalLookupEntry } from './AgentStatusResolver'
import { UsageTracker, UsageThresholdAlert } from './UsageTracker'
import { parseDiffSummary, parseFileDiff } from './diffParser'
import { TerminalMirror } from './TerminalMirror'
import { ScrollbackStore } from './ScrollbackStore'
import { TerminalEventLog } from './TerminalEventLog'
import { buildFeedbackTerminalContext } from './feedbackTerminalContext'
import { buildShellPeek } from './shellPeek'
import { chatMacs, openOnMac } from './chatMacs'
import { interruptShellProgram, readShellFront, sendShellLine, type ShellLineDeps } from './shellLine'
import type { ShellLineRequest } from '../shared/shellLine'
import { ClaudeSessionSync, linkedClaudeHome } from './ClaudeSessionSync'
import { AgySessionSync, agyStartCommand } from './AgySessionSync'
import { isOpencodeHome, OpencodeSessionSync, opencodeStartCommand } from './OpencodeSessionSync'
import { opencodeDatabasePath, OPENCODE_SESSION_ID } from './transcript/opencodeTranscript'
import { CONTROL_API_SESSION_CHANNEL, ControlApiError, ControlApiService } from './ControlApiService'
import { ControlApiServer, testRunWithoutIsolatedHome } from './ControlApiServer'
import { AgentStarts, FirstPromptFiles, isProcessAlive, readClaudeRegistry } from './firstPrompt'
import { SessionRelations, SESSION_RELATIONS_CHANNEL, localBotKey } from './SessionRelations'
import { remoteBotKey } from '../shared/remoteBots'
import { allChatThreads, chatThreadParentIds, chatThreadsFor, pollChatThreadChanges, ReplyCounter } from './chatThreads'
import { SessionFolders } from './SessionFolders'
import { RecentSessions } from './RecentSessions'
import { SessionTabs } from './SessionTabs'
import { INBOX_CHANNEL, InboxStore } from './InboxStore'
import { StarStore } from './StarStore'
import { ClosedMemos } from './ClosedMemos'
import { readMemoEdit } from '../shared/memoStars'
import { isMemoPages } from '../shared/hostMemo'
import { StarredMessages } from './StarredMessages'
import { conversationOf, isSameConversation, type StarTurnRef } from '../shared/stars'
import { TextHooks } from './TextHooks'
import { perlProblem } from './textHookScript'
import { TextHookShareService } from './TextHookShareService'
import type { HookGroup } from './TextHookGroup'
import { protectedPlaces } from './phone/phoneFileAccess'
import { installTextHooks } from './textHookInstall'
import { QuickReplySource } from './QuickReplySource'
import { QUICK_REPLY_SOURCE_CHANNEL } from '../shared/quickReplySource'
import { TEXT_HOOKS_CHANNEL, type OtherMacTextHooksAnswer, type TextHookResult, type TextHookSession, type TextHooksState } from '../shared/textHooks'
import { NOTICES_CHANNEL, NoticeStore, viewNotice, type NoticeSessionInfo } from './NoticeStore'
import { NoticeDelivery } from './NoticeDelivery'
import { ApiInputLog, type ApiInputOrigin } from './ApiInputLog'
import { HostApiInputs } from './HostApiInputs'
import { hookSaysRunning } from './hookRunning'
import { FINISHED_CLIENT, FinishedSessions, finishedAnswer, firstAnswerLine, type FinishedActivity } from './FinishedSessions'
import { CHECKLISTS_CHANNEL, ChecklistStore, checkChecklistInput, checkItemTexts, cleanText } from './ChecklistStore'
import { CronStore } from './CronStore'
import { CronService, CRON_MADE_IN_WINDOW, LOOP_TYPE_NOTES } from './CronService'
import { BotService, botHomeWorkspaceFinder, botItemCounter, botSessionsIn, samePlace } from './BotService'
import type { ShrinkPng } from './botProfile'
import { namedFiles } from './namedFiles'
import { FolderReads } from './FolderReads'
import { botsRoot } from './botHomes'
import { BotWebhooks } from './BotWebhooks'
import { BOT_FILE_CHANGED_CODE, botResumeCommand, wakeUnconfirmed, type BotDetails, type BotSaveResult } from '../shared/bots'
import { waitForWindowLoad } from './windowLoad'
import { CRON_CHANNELS, CronInput, CronOpenTerminal, CronRunConversation, CronSaveResult, CronView } from '../shared/autocron'
import { SessionScreenStatusPoller } from './SessionScreenStatus'
import { StatusPollerReasons } from './statusPollerReasons'
import { YourTurnStore } from './YourTurnStore'
import { parseEndedTurns, YOUR_TURN_CHANNEL } from '../shared/yourTurn'
import { UnseenDone } from './UnseenDone'
import { ApprovalAlerts, type ApprovalAlert, type ShownAlert } from './ApprovalAlerts'
import { personAtDesk } from './atDesk'
import { SizeHandover } from './sizeHandover'
import { ApiErrorTails } from './transcript/apiError'
import { TranscriptReader } from './TranscriptReader'
import { ConversationService } from './ConversationService'
import { createChatCommandLister } from './chatCommands'
import { saveChatAttachment } from './chatAttachments'
import type { ChatAgent, ChatForkRequest, ChatForkResult, ChatThread, ChatThreadEntry, ConversationReadOptions, ConversationSnapshot, PromptAnswer } from '../shared/conversation'
import { chatAgentOf, chatSendOptions, MAX_CHAT_TEXT_LENGTH, SCREEN_BEHIND_CODE } from '../shared/conversation'
import { relayFeedbackRequest } from './FeedbackRelay'
import { FeedbackModeState } from './feedbackMode'
import { phoneLinesUnderway } from './phone/phoneSockets'
import { setupPhone, phoneConversationListeners, type PhoneSetup } from './phone/phoneSetup'
import { withHostParents } from '../renderer/src/utils/otherMacs'
import { phoneListed } from './phone/phoneListed'
import type { UsageList } from '../shared/usageList'
import { UsageListReader } from './UsageListReader'
import { AgentSwapReader, runAgentSwapInLoginShell } from './phone/phoneUsage'
import { PHONE_ENDED_SESSION_CHANNEL, PHONE_IMAGE_PREVIEW_BYTES } from '../shared/phone'
import { fileFormat } from './phone/phoneFiles'
import { EndedSessions } from './EndedSessions'
import { ENDED_SESSIONS_CHANNEL, SESSION_RESTORED_CHANNEL, UNDO_END_MS } from '../shared/endedSessions'
import { workspacesInLoadOrder } from './workspaceLoadOrder'
import { tellsParentWhenDone, tellsWhenMacStops, type ClosedHereSession, type ClosedHereResult, type SessionLinkTargets, type SessionScreenStatusMessage, type ControlApiSessionEvent, type FeedbackRelayRequest, type NoticeDraft, type NoticeView } from '../shared/types'
import { net } from 'electron'
import { DictationService } from './Dictation'
import { DictationLog } from './DictationLog'
import { openInDock } from './dockOpen'
import { AgentCliChecker, GettingStarted, checkAgentClis, isSkillInstalled, parseAgentCliFake } from './GettingStarted'
import { agentOfCommand, BUILTIN_AGENT_TEMPLATES, gettingStartedVisible, isProjectFolder } from '../shared/gettingStarted'
import { OnboardingStore, SkillInstaller } from './Onboarding'
import { isAgentCli, skillInstallFailure, type OnboardingFinish } from '../shared/onboarding'
import { dockLocation } from './phone/phoneDock'
import { BROWSER_PAGE_EXTENSIONS, fileExtension, FINDER_ALIAS_HEAD_BYTES, IMAGE_EXTENSIONS, isFinderAlias, isWhatItsNameSays, opensInOwnApp } from '../shared/fileKinds'
import { guardDocPreviewFrames, registerDocPreviewScheme, setupDocPreview } from './docPreviewProtocol'
import { setupPlugins } from './plugins/pluginsSetup'
import { setupBrowser } from './browser/browserSetup'
import { RemoteFiles } from './RemoteFiles'
import type { BrowserService } from './browser/BrowserService'
import type { PluginManager } from './plugins/PluginManager'
import { PLUGIN_SCHEME } from '../shared/plugins'
import { RemoteSessions, STALE_AFTER_SLEEP_MS, listProcesses, type RemoteRetryReason } from './RemoteSessions'
import { batchRemoteConversations, RemoteTranscripts } from './RemoteTranscripts'
import { codexRolloutCwd, RemoteCommands, type RemoteCommandsOptions } from './RemoteCommands'
import type { RemoteTmuxRef } from '../shared/remoteSession'
import { remoteTmuxSessionFor } from '../shared/remoteSession'
import { RemoteCodeError, sendRemoteCode, stopCodeUploads } from './RemoteCode'
import { remoteCodePreview } from './RemoteCodeSnapshot'
import { normalizeRemoteTarget, validCodeId, type RemoteTarget } from '../shared/remoteSession'
import { importableSshAliases, nameRemoteHosts, remoteHostDestination, resolveNewSessionHost, REMOTE_HOST_ERROR_TEXT, type RemoteHostClaudeAccount, type RemoteHostInput } from '../shared/remoteHosts'
import { chooseRemoteClaudeAccount } from './remoteClaudeAccount'
import { RemoteHostStore, REMOTE_HOSTS_CHANNEL } from './RemoteHostStore'
import { LocalClaudeAccountSetting } from './LocalClaudeAccountSetting'
import { LOCAL_CLAUDE_ACCOUNT_CHANNEL, localClaudeAccountFor } from '../shared/localClaudeAccount'
import { checkRemoteHost } from './RemoteHostCheck'
import { RemoteApiError, RemoteControlApi } from './RemoteControlApi'
import { restoredHistoryMarker } from './restoredHistoryMarker'
import { resumeCommandFor } from '../renderer/src/utils/resumeCommand'
import { runsOnAfterEnd } from '../renderer/src/utils/endSessionPrompt'
import { quitCalledOff, quitDialogFor, type NotInYet } from './quitDialog'

// We restore our own sessions. AppKit's crash recovery prompt can hold up ready and the Control API indefinitely.
if (process.platform === 'darwin') systemPreferences.registerDefaults({ ApplePersistenceIgnoreState: true })

/**
 * ⌘W with the keys inside a plugin's frame (decision 0016): the renderer never sees it (the frame is another process).
 * main sees the key in `before-input-event` and asks the renderer to close the plugin's tab (or split pane); the Window
 * menu's Close, which macOS also hands the key to, must then not close the window nor ask twice.
 */
const PLUGIN_FRAME_CLOSE_DEDUPE_MS = 1000
/** when the key last asked — the menu's Close for that same key press stays quiet */
let pluginFrameCloseKeyAt = 0
function pluginFrameFocused(contents: Electron.WebContents): boolean {
    const frame = contents.focusedFrame
    return Boolean(frame && frame !== contents.mainFrame && frame.url.startsWith(`${PLUGIN_SCHEME}:`))
}
let pluginFrameChordUntil = 0
/**
 * The app's shortcuts with the keys inside a plugin's frame (147a14f2): the renderer never sees those presses either, so
 * main hands it the ones its shortcut table names and leaves every other key to the page.
 */
function sendPluginFrameShortcut(event: Electron.Event, contents: Electron.WebContents, input: Electron.Input): void {
    if (input.type !== 'keyDown') return
    const press: KeyPress = { key: input.key, code: input.code, metaKey: input.meta, ctrlKey: input.control, altKey: input.alt, shiftKey: input.shift }
    const inChord = Date.now() < pluginFrameChordUntil && chordDigit(press)
    if (!inChord && !isPrimaryModifier(input)) return
    if (!pluginFrameFocused(contents)) return
    if (inChord) {
        pluginFrameChordUntil = 0
        event.preventDefault()
        contents.send('plugin-frame-shortcut', { ...press, repeat: input.isAutoRepeat })
        return
    }
    const settings = store.get('settings') as UserSettings | undefined
    const action = frameShortcutFor(press, effectiveShortcuts(settings?.keyboard?.shortcuts), process.platform === 'darwin')
    if (!action) return
    event.preventDefault()
    if (action === 'closeSession') {
        sendPluginFrameClose(contents, 'key')
        return
    }
    pluginFrameChordUntil = action === 'newSession' ? Date.now() + CHORD_TIMEOUT_MS : 0
    contents.send('plugin-frame-shortcut', { ...press, repeat: input.isAutoRepeat })
}
function sendPluginFrameClose(contents: Electron.WebContents, from: 'key' | 'menu'): void {
    if (from === 'menu' && Date.now() - pluginFrameCloseKeyAt < PLUGIN_FRAME_CLOSE_DEDUPE_MS) return
    if (from === 'key') pluginFrameCloseKeyAt = Date.now()
    console.log(`[plugin-frame-close] ${from}: closing the plugin's tab or pane instead of the window`)
    contents.send('plugin-frame-close-key')
}

// Set app name for development mode
app.setName('CLI Manager')

// Test isolation: automated tests (Playwright) point userData at a temp dir
// so test runs never touch the user's real workspaces/settings.
// Must run before the electron-store instance below is constructed.
if (process.env.CLIMANGER_TEST_USERDATA) {
    app.setPath('userData', process.env.CLIMANGER_TEST_USERDATA)
}

// Headless test mode: never show windows on screen. Electron has no true
// headless, so windows are created but kept hidden; backgroundThrottling is
// disabled so requestAnimationFrame/timers keep firing in hidden windows.
const isTestHeadless = process.env.CLIMANGER_TEST_HEADLESS === '1'

// Auto Updater 설정
// User must click "Download" button to start download (not automatic)
autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = true

const execAsync = promisify(exec)
const execFileAsync = promisify(execFile)

// Get ripgrep path for development and production modes
const getRipgrepPath = (): string => {
    if (is.dev) {
        // In development mode, use node_modules path
        const devPath = path.join(__dirname, '../../node_modules/@vscode/ripgrep/bin/rg')
        console.log('[getRipgrepPath] Development mode, using:', devPath)
        return devPath
    }
    // In production mode, use bundled path
    console.log('[getRipgrepPath] Production mode, using:', rgPath)
    return rgPath
}

// Fix PATH for packaged app on macOS
// When launched from Finder/Spotlight, the app doesn't inherit shell PATH
// This ensures git, gh, and other CLI tools are found
const fixPath = async (): Promise<void> => {
    if (process.platform !== 'darwin') return
    if (process.env.PATH?.includes('/usr/local/bin')) return // Already fixed

    try {
        const shell = process.env.SHELL || '/bin/zsh'
        const { stdout } = await execAsync(`${shell} -l -c 'echo $PATH'`)
        const shellPath = stdout.trim()
        if (shellPath) {
            process.env.PATH = shellPath
            console.log('[fixPath] PATH updated from shell:', shellPath.substring(0, 100) + '...')
        }
    } catch (e) {
        console.error('[fixPath] Failed to get shell PATH:', e)
    }
}

// Helper function to execute commands with login shell
// This ensures PATH is properly loaded when app is launched from Finder/Spotlight
// Without this, commands like 'code', 'gh', 'git' may not be found in release builds
const execWithShell = async (command: string, options?: { cwd?: string }): Promise<{ stdout: string; stderr: string }> => {
    const shell = process.env.SHELL || '/bin/zsh'
    const escapedCommand = command.replace(/'/g, "'\\''")

    if (options?.cwd) {
        // quoted twice: once for the login shell's own line, once for the shell that starts it
        const quotedCwd = `'${options.cwd.replace(/'/g, "'\\''")}'`.replace(/'/g, "'\\''")
        return execAsync(`${shell} -l -c 'cd ${quotedCwd} && ${escapedCommand}'`)
    }
    return execAsync(`${shell} -l -c '${escapedCommand}'`)
}

const store = new Store<AppConfig>({
    defaults: {
        workspaces: [],
        playgroundPath: app.getPath('downloads'),
        customTemplates: [],
        settings: {
            theme: 'dark',
            fontSize: 14,
            fontFamily: 'Monaco, Courier New, monospace',
            defaultShell: 'zsh',
            defaultEditor: 'vscode',
            customEditorPath: undefined,
            portFilter: {
                enabled: true,
                minPort: 3000,
                maxPort: 9000
            },
            ignoredPorts: [],
            ignoredProcesses: [],
            portActionLogs: [],
            hooks: {
                enabled: true,
                claudeCode: {
                    enabled: true,
                    detectRunning: true,
                    detectReady: true,
                    detectError: false,
                    showInSidebar: true,
                    autoDismissSeconds: 5
                }
            },
            // Official hook integration is opt-in: it edits files the user owns
            // (~/.claude/settings.json, ~/.codex/config.toml), so it is never
            // enabled without an explicit action in Settings.
            agentHooks: { ...DEFAULT_HOOK_INTEGRATION },
            usageAlerts: { ...DEFAULT_USAGE_ALERTS }
        }
    }
}) as any
startAppLog((store.get('settings') as UserSettings | undefined)?.appLog !== false)

const cliSessionTracker = new CLISessionTracker()
const codexSessionLocator = new CodexSessionLocator(undefined, {
    isClaimed: (id) => ((store.get('workspaces') as Workspace[] | undefined) ?? []).some((w) => w.sessions.some((s) => s.cliSessionId === id))
})
const codexCaptureStops = new Map<string, () => void>()
/** One ps and one lsof a pass, however many sessions — still rarer than the 10s syncs that only read files. */
const CODEX_FOLLOW_MS = 30_000
/**
 * Sessions running a Codex that has written no rollout yet — Codex writes it with the first message,
 * and the app finds the conversation by that file. Until then the Chat shows «no conversation yet» and
 * takes that first message (chat-gap-1109 finding: no Chat button before it). In memory only: what is
 * stored stays the found conversation (`cliToolName` + `cliSessionId`, set together).
 */
const codexAwaitingFirstMessage = new Set<string>()
function setCodexAwaitingFirstMessage(id: string, waiting: boolean): void {
    if (waiting === codexAwaitingFirstMessage.has(id)) return
    if (waiting) codexAwaitingFirstMessage.add(id)
    else codexAwaitingFirstMessage.delete(id)
    broadcast('agent-pending', { sessionId: id, agent: waiting ? 'codex' : null })
}
/**
 * The agent a local session runs, as the notices and the conversation service read it: its stored `cliToolName`, a
 * Codex waiting for its first message, or — before AgySessionSync / OpencodeSessionSync have found the conversation
 * and stored the name — the agy or OpenCode its start command runs.
 */
function sessionAgentName(session: TerminalSession): string | undefined {
    if (session.cliToolName) return session.cliToolName
    if (codexAwaitingFirstMessage.has(session.id)) return 'codex'
    const command = session.initialCommand?.trim()
    if (!command || session.remote) return undefined
    const word = command.split(/\s+/)[0]
    const agent = agentOfCommand(command) ?? agentOfCommand(cliSessionTracker.resolveAlias(word))
    return agent === 'agy' || agent === 'opencode' ? agent : undefined
}
const pendingSessionRestores = new Set<string>()
let forgetClaudeSession = (_id: string): void => {}
/** Set once the app is ready (startCodexCapture): a Chat fork's `codex fork` asks for its new conversation to be watched. */
let watchCodexStart = (_id: string, _baseCommand: string): void => {}
function stopCodexCapture(id: string): void {
    codexCaptureStops.get(id)?.()
    codexCaptureStops.delete(id)
    setCodexAwaitingFirstMessage(id, false)
}

/**
 * Reads the user's shell aliases once, so an agent started through one (`cldy`)
 * is still recognised and gets a `--session-id`. Without it the session cannot
 * be resumed after a restart — it silently starts a new conversation instead.
 * Interactive shell on purpose: aliases live in .zshrc, which `-c` alone skips.
 */
const loadShellAliases = async (): Promise<void> => {
    try {
        const settings = store.get('settings') as UserSettings | undefined
        const shell = settings?.defaultShell || process.env.SHELL || '/bin/zsh'
        const { stdout } = await execAsync(`${shell} -ic alias`, { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 })
        const aliases: Record<string, string> = {}
        for (const line of stdout.split('\n')) {
            const match = /^(?:alias\s+)?([A-Za-z0-9_.:-]+)=(.*)$/.exec(line.trim())
            if (!match) continue
            aliases[match[1]] = match[2].replace(/^'([\s\S]*)'$/, '$1').replace(/^"([\s\S]*)"$/, '$1')
        }
        cliSessionTracker.setAliases(aliases)
        console.log(`[cli-session] loaded ${Object.keys(aliases).length} shell aliases`)
    } catch (error) {
        // Not fatal: without aliases only alias-started sessions lose resume.
        console.warn('[cli-session] could not read shell aliases:', error)
    }
}
let shellAliasesReady: Promise<void> | undefined
let areShellAliasesRead = false
const ensureShellAliases = (): Promise<void> => shellAliasesReady ??= loadShellAliases().finally(() => { areShellAliasesRead = true })
const CONVERSATION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/**
 * The command that resumes an agent conversation on the person's own start command (an alias and its
 * options kept, agentCommand.ts) — a restart's resume and Autocron's «Open session» on a closed run.
 */
const agentResumeCommand = async (agent: 'claude' | 'codex', id: string, savedCommand: string | undefined, claudeHome?: string): Promise<string> => {
    await ensureShellAliases()
    const resolveAlias = (name: string): string | undefined => cliSessionTracker.resolveAlias(name)
    const resume = agentResumeInput(decideAgentCommand(savedCommand, agent, resolveAlias).inputCommand, agent, id)
    return agent === 'claude' ? inClaudeHome(resume, claudeHome, resolveAlias) : resume
}
/** The Claude configuration folder a session keeps its conversation in; undefined: the app's own, also when that folder is gone. */
const claudeHomeOf = (session: Pick<TerminalSession, 'claudeConfigDir'> | undefined): string | undefined =>
    session?.claudeConfigDir && path.isAbsolute(session.claudeConfigDir) && isFolder(session.claudeConfigDir) ? session.claudeConfigDir : undefined
/** The command a session's conversation is opened with again. */
const savedCommandOf = (session: TerminalSession): string | undefined =>
    session.cliToolName === 'claude' ? savedClaudeCommand(session, claudeHomeOf(session), (name) => cliSessionTracker.resolveAlias(name)) : session.cliCommand
/** …for every agent the Chat reads; undefined when the id is not one of that agent's. */
const conversationResumeCommand = async (agent: ChatAgent, id: string, savedCommand: string | undefined, claudeHome?: string): Promise<string | undefined> => {
    // OpenCode and agy: the command it was started with (their session syncs stored it without session flags)
    if (agent === 'opencode') return OPENCODE_SESSION_ID.test(id) ? `${opencodeStartCommand(savedCommand)} --session ${id}` : undefined
    if (!CONVERSATION_ID.test(id)) return undefined
    if (agent === 'agy') return `${agyStartCommand(savedCommand)} --conversation ${id}`
    return agentResumeCommand(agent, id, savedCommand, claudeHome)
}

const terminalManager = new TerminalManager(cliSessionTracker)
terminalManager.events.on('exited', (id: string) => { stopCodexCapture(id); pendingSessionRestores.delete(id); agentStarts.forget(id) })
terminalManager.events.on('restoreInputFinished', (id: string) => pendingSessionRestores.delete(id))
terminalManager.beforeRestoredInput = (id) => {
    const pending = cliSessionTracker.getPendingInput(id)
    if (!cliSessionTracker.hasReceivedInput(id) && !pending.text && !pending.uncertain) return true
    broadcast('session-restore-blocked', { sessionId: id, message: 'This terminal received input — resume was not typed. Use Connect in the session menu or type the resume command yourself.' })
    return false
}
const portManager = new PortManager(() => {
    const settings = store.get('settings') as UserSettings | undefined
    // Default on: turning it off is an explicit choice, not a silent regression
    // for anyone who never opens Settings.
    return settings?.portMonitorEnabled !== false
})
// The mirror and the resolver are created further down; the System Monitor tab only asks after startup.
const systemMonitor = new SystemMonitor(store, () => countSessionActivity(terminalMirror, shownHookStatus))
// Status panel inside the System Monitor: runs settings.statusCommand only when the tab comes to the front (or Refresh).
// One service for the System Monitor tab and `/v1/queues`: same command, same shared run, same action rule.
const statusService = createStatusService(() => {
    const settings = store.get('settings') as UserSettings | undefined
    return { command: settings?.statusCommand, actionCommand: settings?.statusActionCommand }
})
registerStatusCommandIpc(statusService)

const testNumber = (name: string): number | undefined => (process.env.CLIMANGER_TEST_USERDATA && Number(process.env[name])) || undefined
const thisMacName = (): string => (process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_MAC_NAME) || os.hostname().replace(/\.local$/, '')
function loopTerminalName(id: string): string | undefined {
    const { projects, sessions } = loopManager.getState()
    const projectId = sessions.find((loop) => loop.terminalId === id)?.loopProjectId
    const name = projects.find((project) => project.id === projectId)?.name
    return name ? `Loop · ${name}` : undefined
}
const resourceSessions = new SessionsByPid({
    shells: () => terminalManager.listPtyPids(),
    hosted: async () => (await terminalManager.hostedShells()) ?? [],
    workspaces: () => storedWorkspaces(),
    nameOf: loopTerminalName
})
// Decision 0038. A test app records only when its spec asks for it (CLIMANAGER_TEST_RESOURCES_MS).
const resourceHistory = new ResourceHistory({
    dir: path.join(app.getPath('userData'), 'resource-history'),
    helperPath: app.isPackaged ? path.join(process.resourcesPath, 'resources', 'climanager-resources') : path.join(__dirname, '../../native/resources/bin/climanager-resources'),
    enabled: () => (store.get('settings') as UserSettings | undefined)?.resourceHistory !== false && (!process.env.CLIMANGER_TEST_USERDATA || testNumber('CLIMANAGER_TEST_RESOURCES_MS') !== undefined),
    macName: thisMacName,
    sessions: () => resourceSessions.read(),
    activity: (ids) => sessionActivityHere(terminalMirror, shownHookStatus, ids),
    knownAtStart: () => [...storedWorkspaces().flatMap((w) => (w.sessions ?? []).map((s) => s.id)), ...loopManager.getState().sessions.map((loop) => loop.terminalId)],
    tickMs: testNumber('CLIMANAGER_TEST_RESOURCES_MS'),
    reportsDir: (process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_REPORTS_DIR) || undefined
})

/**
 * The Loop tab in the main window is in front (fb-1204 6a5d4ff2 — it was a window of its own). Loop and Autocron
 * updates go only then: a tab behind, or no tab, gets no IPC. Set by the main window alone; its close and a dead
 * renderer clear it (see clearPageTabReasons), and the renderer says false on mount, so a reload clears it too.
 */
let loopPageActive = false
function sendToLoopPage(channel: string, payload: unknown): void {
    if (!loopPageActive || !mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send(channel, payload)
}
/**
 * Shows the main window's Loop tab on a loop terminal. Its one caller is «Open session» on an attach run, which the
 * Loop tab itself sends — so the main window is there; false when it is not.
 */
function showLoopPage(terminalId: string): boolean {
    if (!mainWindow || mainWindow.isDestroyed()) return false
    mainWindow.webContents.send(LOOP_CHANNELS.showPage, terminalId)
    bringMainWindowForward()
    return true
}

/** A job, checklist, loop or inbox request of this Mac changed: the other Macs' copies are made again (decision 0034). */
let sharedWorkChanged: SharedWorkRows['changed'] = () => undefined

// LoopManager: instantiated after terminalManager so it can register onOutput.
// The broadcast callback sends LOOP_UPDATE to the Loop tab whenever state changes.
const loopManager = new LoopManager(
    store,
    terminalManager,
    cliSessionTracker,
    (payload) => {
        sharedWorkChanged('loop')
        sendToLoopPage(LOOP_CHANNELS.update, payload)
    },
    (id) => {
        controlApiService.endControlGeneration(id)
        loopLauncher.forget(id)
    },
    (id) => claudeConversationExists(id)
)

// ---------------------------------------------------------------------------
// Official agent integration
//
// Status detection is event driven wherever the CLI offers a hook, and falls
// back to the existing screen heuristic everywhere else. AgentStatusResolver
// owns that precedence, so both paths can stay live at the same time.
// ---------------------------------------------------------------------------

const hookInstaller = new HookInstaller()
const agentHookBridge = new AgentHookBridge(hookInstaller.spoolDir)
const usageTracker = new UsageTracker()

/** Flattens the stored workspaces into the terminal list the resolver matches against. */
const listTerminals = (): TerminalLookupEntry[] => {
    const workspaces = (store.get('workspaces') as Workspace[]) || []
    return workspaces.flatMap((workspace) =>
        (workspace.sessions || []).map((session) => ({
            terminalId: session.id,
            cwd: session.cwd,
            cliSessionId: session.cliSessionId,
            cliToolName: session.cliToolName
        }))
    )
}

let isDetachedClaude = (_terminalId: string, _conversation: string): boolean => false
const agentStatusResolver = new AgentStatusResolver(listTerminals, (id, conversation) => isDetachedClaude(id, conversation))

const getHookSettings = (): HookIntegrationSettings => {
    const settings = store.get('settings') as UserSettings | undefined
    return { ...DEFAULT_HOOK_INTEGRATION, ...(settings?.agentHooks ?? {}) }
}

const getUsageAlertSettings = (): UsageAlertSettings => {
    const settings = store.get('settings') as UserSettings | undefined
    return { ...DEFAULT_USAGE_ALERTS, ...(settings?.usageAlerts ?? {}) }
}

/** Sends a payload to every open window; each one filters what it cares about. */
const broadcast = (channel: string, payload: unknown): void => {
    for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(channel, payload)
    }
}

// ---------------------------------------------------------------------------
// AI Control API
//
// Lets an AI open sessions here and drive them while the user watches. Off
// until enabled in Settings > Agents; see ControlApiServer for the safety model.
// ---------------------------------------------------------------------------

const UNREAD_SCREEN_ASK_MS = 10_000
const terminalMirror = new TerminalMirror(terminalManager)
function shownHookStatus(terminalId: string): AgentStatusUpdate | null {
    return settleHookAwaiting(agentStatusResolver.getStatus(terminalId), () => ({
        busy: terminalMirror.screenStatus(terminalId).busy,
        idleBox: terminalMirror.showsIdleInputBox(terminalId)
    }), Date.now())
}

// What happened to each terminal lately (crashes, erased scrollback, exits),
// so a feedback report can say what led up to it. Memory only.
const terminalEventLog = new TerminalEventLog(terminalManager, Date.now, { resizeSource: 'mirror' })
terminalMirror.onScrollbackErased = (id) => terminalEventLog.record(id, 'scrollback-erased')
terminalMirror.onResized = (id, info) => terminalEventLog.recordResize(id, info.cols, info.rows, info.delta, info.eraseStats)

// ---------------------------------------------------------------------------
// Terminal history
//
// The mirror above holds every terminal's history in this process, so a
// renderer that crashed or a window that was reopened redraws it instead of
// starting blank, and ScrollbackStore keeps it on disk for a force-quit.
// ---------------------------------------------------------------------------

/** Ids of the sessions in the sidebar — the terminals whose history is kept. */
function sidebarSessionIds(): Set<string> {
    const workspaces = (store.get('workspaces') as Workspace[] | undefined) ?? []
    return new Set(workspaces.flatMap((w) => (w.sessions ?? []).map((s) => s.id)))
}

const scrollbackStore = new ScrollbackStore(
    path.join(app.getPath('userData'), 'scrollback'),
    terminalManager,
    terminalMirror,
    sidebarSessionIds,
    // Tests shorten the interval instead of waiting it out.
    Number(process.env.CLIMANAGER_SCROLLBACK_SAVE_MS) || undefined
)

terminalManager.setHistoryProvider({
    prepare: async (id, cols, rows, lastScreen) => {
        // A mirror that is still here (the pty was restarted in this run) already holds the history.
        if (terminalMirror.has(id)) {
            if (await terminalMirror.startOver(id)) terminalManager.redrawViews(id)
            return
        }
        if (lastScreen?.data) {
            await terminalMirror.seed(id, { cols, rows }, lastScreen.data, restoredHistoryMarker(lastScreen.exitedAt ?? Date.now(), 'ended'), {
                cols: lastScreen.cols,
                rows: lastScreen.rows
            })
            terminalEventLog.record(id, 'restored', 'last screen kept by the terminal daemon')
            scrollbackStore.markDirty(id)
            return
        }
        const saved = scrollbackStore.load(id)
        if (!saved) return
        await terminalMirror.seed(id, { cols, rows }, saved.data, restoredHistoryMarker(saved.savedAt, 'saved'))
        terminalEventLog.record(id, 'restored', `saved ${new Date(saved.savedAt).toISOString()}`)
    },
    snapshot: (id) => terminalMirror.snapshot(id),
    clear: (id) => {
        terminalMirror.clear(id)
        scrollbackStore.markDirty(id)
    },
    adopt: async (id, snapshot) => {
        await terminalMirror.adopt(id, { cols: snapshot.cols, rows: snapshot.rows }, snapshot.data, snapshot.title ?? null, snapshot.damage ?? null)
        terminalEventLog.record(id, 'adopted', `pid ${ptyDaemon.daemon?.pid ?? '?'}`)
        // Output the daemon kept while no app ran is in no disk copy yet; with the switch off next time the disk copy is
        // the only history (0008).
        scrollbackStore.markDirty(id)
    }
})

// ---------------------------------------------------------------------------
// Terminal daemon (decision 0023, Preview)
//
// Settings › Terminal «Keep Sessions Across Restarts»: new ptys are spawned by a separate process, so updating or
// quitting the app does not hang up the shells; the next app run takes them over. Off (the default): every pty lives
// in this process, as before — the daemon is asked once at startup only if an earlier run left one behind.
// ---------------------------------------------------------------------------

const ptyDaemon = new PtyDaemonClient(ptyDaemonPaths(app.getPath('userData')), {
    execPath: process.execPath,
    entry: path.join(__dirname, 'ptyDaemon.js'),
    appVersion: app.getVersion()
})
const keepSessionsAtStart =
    Boolean((store.get('settings') as UserSettings | undefined)?.keepSessionsAcrossRestarts) ||
    // Test mode only: run an existing spec with every pty in the daemon, to check the invariants hold there too.
    (Boolean(process.env.CLIMANGER_TEST_USERDATA) && process.env.CLIMANAGER_TEST_PTY_DAEMON === '1')

/**
 * Two apps on one daemon would each take over the same sessions and type into the same shells (followup8 #8): while
 * the switch is on, a second launch on this user data hands over to the first. Off: as before. The lock is per user
 * data, so test apps on their own never meet.
 */
function claimSingleInstance(): boolean {
    return app.hasSingleInstanceLock() || app.requestSingleInstanceLock()
}
if (keepSessionsAtStart && !claimSingleInstance()) {
    app.exit(0)
}
let secondInstances = 0
app.on('second-instance', () => {
    secondInstances++
    if (process.env.CLIMANGER_TEST_USERDATA) (globalThis as { __secondInstances?: number }).__secondInstances = secondInstances
    if (isBackgroundMode) {
        showFromBackground()
        return
    }
    if (!mainWindow || mainWindow.isDestroyed()) {
        createWindow()
        return
    }
    // A test window stays off the person's screen (see bringMainWindowForward).
    if (isTestHeadless) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
})

const whoAmI: [string, string[]] = ['/usr/bin/id', ['-un']]
const terminalHostLogin = new TerminalHostLogin({
    uid: process.getuid?.() ?? -1,
    whoInHost: () => ptyDaemon.outputOf(...whoAmI),
    whoHere: async () => (await execFileAsync(...whoAmI, { timeout: 10_000 })).stdout.trim(),
    onChange: (state) => {
        void hostLoginEnded().then((ended) => broadcast(HOST_LOGIN_CHANNEL, ended))
        if (state === 'ended') {
            appLog.event('terminal-host-login-ended')
            inbox.add({ sessionId: ABOUT_THIS_MAC, macName: thisMacName(), kind: 'other', text: hostLoginEndedInbox(thisMacName()), client: 'app' })
        } else inbox.forget(ABOUT_THIS_MAC)
    }
})
terminalManager.setPtyDaemon(ptyDaemon, { spawnNew: keepSessionsAtStart })

/** What the terminal host of an ended login holds; null while it is of this login, or that is not known. */
async function hostLoginEnded(): Promise<HostLoginEnded | null> {
    if (terminalHostLogin.state !== 'ended') return null
    const hosted = await terminalManager.hostedShells()
    if (terminalHostLogin.state !== 'ended') return null
    if (!hosted) return { ending: null }
    // a remote session's tmux runs on at its host
    const inApp = terminalManager.sessionsInApp().filter((id) => !sessionById(id)?.remote)
    // another Mac's session that was ended here is only let go of: it runs on in the host until that ends
    const others = hosted.filter(({ from }) => from).map(({ id }) => id)
    const own = [...hosted.filter(({ from }) => !from).map(({ id }) => id), ...inApp].filter((id) => !endedSessions.holds(id))
    const ids = new Set([...others, ...own])
    const { working, unseen } = sessionActivityHere(terminalMirror, shownHookStatus, ids)
    return { ending: { sessions: ids.size, working, unseen, fromOtherMacs: others.length } }
}

/** os.userInfo() throws when the account has no passwd entry; a report must still go out. */
function currentUsername(): string | undefined {
    try {
        return os.userInfo().username
    } catch {
        return undefined
    }
}

/** Bounded: quitting must not wait on a mirror that never answers, nor stop at a save that fails. */
const HISTORY_SAVE_ON_QUIT_TIMEOUT_MS = 2000

/** Shells the window asked for and has not typed the start or resume command into yet. */
const awaitingStartCommand = new Set<string>()
terminalManager.events.on('askedByView', (id: string) => {
    const session = sessionById(id)
    // One in another Mac's terminal host stays there however this app goes, with or without its command.
    if (!session || session.fromOtherMac || session.remote?.via === 'daemon') return
    if (session.remote || session.initialCommand || resumeCommandFor(session)) awaitingStartCommand.add(id)
})
// Taken over: its command was typed by the app that started it.
terminalManager.events.on('adopted', (id: string) => awaitingStartCommand.delete(id))
terminalManager.events.on('startCommandTyped', (id: string) => awaitingStartCommand.delete(id))
terminalManager.events.on('exited', (id: string) => awaitingStartCommand.delete(id))
terminalManager.events.on('restoreInputFinished', (id: string) => awaitingStartCommand.delete(id))
/** From the choice on, whatever other sessions do meanwhile: longer than a message takes whose Enter was lost twice. */
const GO_IN_BEFORE_QUIT_MS = 15_000

/**
 * What would be lost if the app went now. Everything that is on its way into a terminal is counted here and nowhere
 * else: no entrance has to know of a quit.
 */
function notInYet(watch: QuitWatch, installing: boolean): NotInYet[] {
    const rows: Array<[NotInYet['what'], string[]]> = [
        ['message', [...conversationService.sendsUnderway(), ...controlApiService.inputUnderway(installing)]],
        ['typed', [...terminalManager.typedNotIn(watch), ...phoneLinesUnderway()]],
        ['start', terminalManager.startsNotIn(awaitingStartCommand)],
        ['host', terminalManager.lostHostSince(watch) ? [''] : []]
    ]
    return [
        ...rows.flatMap(([what, ids]) => [...new Set(ids)].map((id) => ({ what, session: sessionNameOf(id) ?? 'a terminal' }))),
        ...terminalManager.hostsBehind().map((target) => ({ what: 'behind' as const, session: target && remoteHostLabel(target) }))
    ]
}

/**
 * Quits and leaves the terminal host's sessions running, once all is in: that is seen and the host let go of in one go,
 * so nothing can begin in between; what comes after finds no terminal and is refused as always.
 */
async function quitAndKeep(watch: QuitWatch, messagesTold: number): Promise<void> {
    if (quitPhase === 'ending' || quitPhase === 'ended') return
    quitPhase = 'ending'
    return keepAfterInput(watch, performance.now() + GO_IN_BEFORE_QUIT_MS, messagesTold)
}

async function keepAfterInput(watch: QuitWatch, until: number, messagesTold: number | 'install'): Promise<void> {
    await saveHistoryBeforeQuit()
    for (;;) {
        if (messagesTold === 'install' && !terminalManager.keepsDaemonPtys) break
        const left = notInYet(watch, messagesTold === 'install')
        if (left.length > 0 && performance.now() < until) {
            await new Promise((resolve) => setTimeout(resolve, 20))
            continue
        }
        if (messagesTold === 'install' || (left.length === 0 && conversationService.messagesHeld() <= messagesTold)) break
        quitPhase = 'open'
        if (left.length === 0) return app.quit()
        await dialog.showMessageBox({ type: 'info', title: 'Quit CLI Manager', ...quitCalledOff(left, installAsked) })
        installAsked = false
        return
    }
    if (messagesTold === 'install') return void terminalManager.killAll({ keepDaemonPtys: terminalManager.keepsDaemonPtys })
    terminalManager.startsNoMore = true
    void terminalManager.killAll({ keepDaemonPtys: true })
    quitPhase = 'ended'
    app.quit()
}

/** Runs once, however often a quit is asked meanwhile. */
async function endAllAndQuit(): Promise<void> {
    if (quitPhase === 'ending') return
    quitPhase = 'ending'
    try {
        await saveHistoryBeforeQuit()
        terminalManager.startsNoMore = true
        await terminalManager.killAll()
    } catch (error) {
        console.error('[quit] could not finish before quitting', error)
    }
    quitPhase = 'ended'
    app.quit()
}

async function askThenReopen(): Promise<void> {
    const ended = await hostLoginEnded()
    if (!ended || quitPhase !== 'open') return
    quitPhase = 'asking'
    const dialogIcon = nativeImage.createFromPath(logoIcon)
    const look = { title: 'Reopen CLI Manager', icon: dialogIcon.isEmpty() ? undefined : dialogIcon }
    const { response } = await dialog.showMessageBox({ type: 'question', ...look, ...reopenDialogFor(ended.ending, conversationService.messagesHeld()) }).catch(() => ({ response: 0 }))
    if (response === 1 && quitPhase === 'asking') {
        quitPhase = 'ending'
        await endAllAndReopen({
            stillEnded: () => terminalHostLogin.stillEnded(),
            saveHistory: saveHistoryBeforeQuit,
            knownEnded: () => terminalHostLogin.state === 'ended',
            endHost: () => {
                terminalManager.startsNoMore = true
                return terminalManager.endHost()
            },
            stay: (why) => {
                quitPhase = 'open'
                terminalManager.startsNoMore = false
                void dialog.showMessageBox({ type: 'warning', ...look, ...why })
            },
            endRest: () => terminalManager.killAll().catch((error) => console.error('[reopen] could not end all', error)),
            open: () => {
                quitPhase = 'ended'
                // Squirrel puts the update in when the app goes, and opens it; relaunch() would open the old one under it.
                if (updateReady) {
                    sendUpdateStatus('installing')
                    return autoUpdater.quitAndInstall()
                }
                app.relaunch()
                app.quit()
            }
        })
    }
    if (quitPhase === 'asking') quitPhase = 'open'
}

async function saveHistoryBeforeQuit(): Promise<void> {
    endedSessions.finishAll()
    await Promise.race([
        scrollbackStore.saveDirty().catch((error) => console.error('[scrollback] could not save before quitting', error)),
        new Promise((resolve) => setTimeout(resolve, HISTORY_SAVE_ON_QUIT_TIMEOUT_MS))
    ])
}

// Installed when the IPC handlers are ready; relation changes also refresh open thread chips immediately.
let refreshChatThreadSubscriptions = (): void => {}
/** Set where the thread tick lives (app ready); the phone server reaches it through setupPhone. */
let subscribePhoneChatThreads: (sessionId: string, onChange: () => void) => () => void = () => () => undefined
let anchoredChatParents = new Set<string>()
const sessionRelations = new SessionRelations(store, (visible, all) => {
    anchoredChatParents = chatThreadParentIds(visible)
    broadcast(SESSION_RELATIONS_CHANNEL, all)
    refreshChatThreadSubscriptions()
}, (id, bot) => checklists.keepBotAssignments(id, bot))
anchoredChatParents = chatThreadParentIds(sessionRelations.list())
// Each thread's reply count reads the child's transcript only when its output moved (fb-1117 2c8bc2b5).
// conversationService is made further down; the counter only runs from IPC and the thread tick, after both exist.
const threadReplyCounter = new ReplyCounter((childId, forkedAt) => conversationService.threadReplies(childId, forkedAt))
const chatThreadScreen = {
    hasExited: (id: string) => terminalMirror.hasExited(id),
    screenStatus: (id: string) => terminalMirror.screenStatus(id),
    lastOutputAt: (id: string) => terminalMirror.lastOutputAt(id),
    replies: (childId: string, forkedAt: number, lastOutputAt: number) => threadReplyCounter.count(childId, forkedAt, lastOutputAt)
}
const chatThreadSources = {
    relations: () => sessionRelations.list(),
    sessions: () => (store.get('workspaces') as Workspace[]).flatMap((workspace) =>
        workspace.sessions.map((session) => ({ id: session.id, name: session.name, workspaceName: workspace.name }))),
    screen: chatThreadScreen
}
const readChatThreads = (parentId: string): ChatThread[] => anchoredChatParents.has(parentId) ? chatThreadsFor(
    parentId,
    chatThreadSources.relations(),
    chatThreadSources.sessions(),
    chatThreadScreen
) : []
const sessionFolders = new SessionFolders(store)
const recentSessions = new RecentSessions(store)
const sessionTabs = new SessionTabs(store)
/** sessionsInSidebarOrder as the renderer last computed it; null until the window has drawn its sidebar */
let sidebarSessionOrder: string[] | null = null
/** The feedback widget is shown on this Mac (the renderer reports it); the phone page follows it. */
const feedbackMode = new FeedbackModeState()
/** What a feedback report carries about a terminal — the desktop widget over IPC, the phone over its server. */
const feedbackTerminalContext = (sessionId: unknown) => buildFeedbackTerminalContext(sessionId, {
    terminals: terminalManager,
    mirror: terminalMirror,
    log: terminalEventLog,
    agentStatus: (id) => agentStatusResolver.getStatus(id)?.status ?? null,
    mask: { homeDir: os.homedir(), username: currentUsername() }
})

/** Unread inbox requests on the Dock icon, so a request is seen from the browser the user is signing in with. */
let inboxUnread = 0
function updateInboxBadge(unread: number): void {
    inboxUnread = unread
    if (process.platform !== 'darwin' || !app.dock) return
    app.dock.setBadge(unread > 0 ? String(unread) : '')
}

const inbox = new InboxStore(store, (requests) => {
    sharedWorkChanged('inbox')
    showInbox(requests)
}, (request) => {
    // Autocron's is the question on its session's screen, which the phone is told of from there
    if (request.client !== 'autocron') phone?.server.inboxAsks(request)
})
/** Every Mac's requests, newest first (decision 0034 slice 6): this Mac's and the others' as copied here. */
function everyInbox(own = inbox.list(), theirs = !sharedInbox || sharedInbox.idle ? [] : sharedInbox.rows()): InboxRow[] {
    return [...own, ...theirs].sort((a, b) => b.at - a.at)
}
function showInbox(own?: InboxRequest[], theirs?: InboxRow[]): void {
    const requests = everyInbox(own, theirs)
    broadcast(INBOX_CHANNEL, requests)
    updateInboxBadge(requests.filter((r) => !r.readAt).length)
}
function markInboxRead(id: string): boolean {
    if (inbox.markRead(id)) return true
    if (!sharedInbox?.markRead((row) => row.id === id)) return false
    showInbox()
    return true
}
/** Read, or dropped, on a phone: only as it showed them. */
function markInboxSeen(requests: ReadRequest[]): void {
    const theirs = sharedInbox?.markSeen(requests) ?? false
    if (!inbox.markSeen(requests) && theirs) showInbox()
}
function markInboxAllRead(): void {
    inbox.markAllRead()
    if (sharedInbox?.markRead(() => true)) showInbox()
}
function clearInboxRead(): number {
    const theirs = sharedInbox?.clearRead() ?? 0
    const own = inbox.clearRead()
    if (theirs && !own) showInbox()
    return own + theirs
}

const checklists = new ChecklistStore(store, (all) => {
    sharedWorkChanged('checklist')
    broadcast(CHECKLISTS_CHANNEL, all)
})

// Session notices (decision 0025): what the person wants sessions to know for a while, typed once into each target
// agent session while it rests. The windows re-read the views on the channel's signal; the delivery looks again.
let noticeDelivery: NoticeDelivery | null = null
let noticeShare: NoticeShare | null = null
let sharedInbox: SharedInbox | null = null
const notices = new NoticeStore(store, () => {
    broadcast(NOTICES_CHANNEL, null)
    noticeDelivery?.poke()
    void noticeShare?.tick()
})
/** This Mac's own sessions as a text hook's target sees them (decision 0040). */
function textHookSessions(): TextHookSession[] {
    return ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((workspace) =>
        (workspace.sessions ?? []).filter((session) => !session.remote).map(({ id, name, bot, tags, role }): TextHookSession => ({ id, name, bot, tags, role }))
    )
}
let textHookPlaces = [app.getPath('userData')]
void protectedPlaces(os.homedir(), textHookPlaces).then(({ places }) => { textHookPlaces = [...textHookPlaces, ...places] })
function currentHookGroup(savedGroup?: unknown): HookGroup | null {
    const group = savedGroup === undefined ? macGroup.group : macGroup.groupIn(savedGroup)
    if (!group) return null
    const members = liveRows(group).map(row => row.id)
    const moves = Object.fromEntries(group.rows.filter(row => row.removed && row.now)
        .map(row => [row.id, idNow(group.rows, row.id)]).filter(([, id]) => members.includes(id)))
    return { id: group.id, members, moves }
}
let hookRuntimeProblem: string | undefined
const textHooks: TextHooks = new TextHooks({
    store,
    readAll: () => {
        const all = store.store as unknown as Record<string, unknown>
        return all.workspaces ? all : null
    },
    fileMark: () => {
        const file = statSync(store.path, { throwIfNoEntry: false })
        return file ? `${file.ino}:${file.size}:${file.mtimeMs}` : null
    },
    commit: entries => store.set(entries),
    runtimeProblem: () => hookRuntimeProblem,
    group: {
        me: () => hostCatalog.me.id,
        group: currentHookGroup,
        name: id => id === hostCatalog.me.id ? hostCatalog.me.name : hostCatalog.nameOf(id) ?? macGroup.group?.rows.find(row => row.id === id)?.name ?? 'A Mac',
        status: id => hookShare.status(id),
        checkedAt: id => hookShare.checkedAt(id),
        problem: () => hookShare.problem(),
        receipts: () => hookShare.receipts(),
        offline: id => !controlApiServer.state().running || hostCatalog.groupHostOf(id)?.reachable !== true
    },
    root: hookInstaller.root,
    home: os.homedir(),
    ownFolders: () => textHookPlaces,
    sessions: textHookSessions,
    install: (on, script) => (hookIntegrationAllowed()
        ? installTextHooks({ settingsPath: hookInstaller.claudeSettingsPath, script, backup: path.join(hookInstaller.backupsDir, 'claude-settings.json.before-text-hooks'), on })
        : {}),
    ...(testRunWithoutIsolatedHome() ? { heldBecause: 'This test run has no CLIMANAGER_HOME of its own, so nothing is written.' } : {}),
    onChange: () => broadcast(TEXT_HOOKS_CHANNEL, null)
})
/** Every stored session as a notice target sees it: an agent session (Chat's rule), or a shell that is never typed into. */
function noticeSessionInfos(): NoticeSessionInfo[] {
    return ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((workspace) =>
        (workspace.sessions ?? []).map((session): NoticeSessionInfo => {
            const tool = session.remote ? session.remote.conversation?.agent : sessionAgentName(session)
            return {
                id: session.id,
                name: session.name,
                workspaceName: workspace.name,
                ...(session.sessionFolderId ? { folderId: session.sessionFolderId } : {}),
                ...(session.tags?.length ? { tags: session.tags } : {}),
                ...(session.role ? { role: session.role } : {}),
                agent: chatAgentOf(tool) !== null,
                // in that Mac's CLI Manager, whoever opened it; an ssh + tmux session is this Mac's to type into
                ...(session.remote?.via === 'daemon' ? { runsOn: session.remote.host } : {})
            }
        })
    )
}
function noticeViews(): NoticeView[] {
    const sessions = noticeSessionInfos()
    const folders = sessionFolders.list()
    const macs = noticeShare?.macs() ?? []
    return notices.list().map((notice) => viewNotice(notice, sessions, {
        folder: (id) => folders.find((f) => f.id === id)?.name,
        session: (id) => sessions.find((s) => s.id === id)?.name
    }, new Date(), macs))
}

/** What the Control API typed into each session — Chat's «Mine» hides it, and marks it (fb-1128 efa3932b). */
let finishedSessions: FinishedSessions | null = null
const apiInputs = new ApiInputLog(path.join(app.getPath('userData'), 'api-inputs.json'))
function noteApiInput(sessionId: string, text: string, origin: ApiInputOrigin, at: number): void {
    const entry = apiInputs.note(sessionId, text, origin, at)
    if (!entry) return
    conversationService.marksChanged(sessionId)
    void controlApiService.shareApiInput(sessionId, entry)
}

const sessionNameOf = (id: string): string | undefined =>
    ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((w) => w.sessions ?? []).find((s) => s.id === id)?.name
// a session that runs on another Mac: its messages were typed by that Mac's API, noted in that Mac's log
const hostApiInputs = new HostApiInputs({
    hostOf: (sessionId) => {
        const remote = sessionById(sessionId)?.remote
        return remote?.via === 'daemon' ? remote.host : undefined
    },
    read: (target, sessionId) => controlApiService.readHostApiInputs(target, sessionId),
    onChange: (sessionId) => conversationService.marksChanged(sessionId)
})
apiInputs.prune(((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((w) => (w.sessions ?? []).map((s) => s.id)))

// Settings › Remote hosts (decision 0021): the app's own list, saved through its own IPC (never Settings' Save).
const remoteHostStore = new RemoteHostStore(store, (hosts) => {
    nameRemoteHosts(hosts)
    broadcast(REMOTE_HOSTS_CHANNEL, hosts)
    // an entry turned off, retargeted or removed: its host's token leaves memory now, not at the next call
    remoteControlApi.hostsChanged()
    controlApiService.expireHostAiMarks()
    hostCatalog.emit()
    notifyClosedHere()
    if (sharedInbox && !sharedInbox.idle) showInbox()
    broadcast(MAC_GROUP_CHANNEL, null)
})
nameRemoteHosts(remoteHostStore.list())
const localClaudeAccount = new LocalClaudeAccountSetting(store, (view) => broadcast(LOCAL_CLAUDE_ACCOUNT_CHANNEL, view))
/** ssh's kept connections: short, a unix socket path is at most 104 bytes. Tests with a real ssh have their own. */
const remoteSshControlDir = (process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_SSH_CONTROL_DIR) || path.join('/tmp', `climanager-ssh-${os.userInfo().uid}`)
/** The ssh the Check runs: a fake one in tests (test mode only), like the launcher's. */
const remoteSshBinary = process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_SSH ? process.env.CLIMANAGER_TEST_SSH : 'ssh'
const remoteHostAppName = process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_HOST_APP ? process.env.CLIMANAGER_TEST_HOST_APP : undefined
/** Calls to CLI Manager's Control API on a listed host: tokens kept in memory only, for entries that are on. */
const remoteControlApi = new RemoteControlApi({
    sshBinary: remoteSshBinary,
    controlDir: remoteSshControlDir,
    thisMac: os.hostname().replace(/\.local$/, ''),
    liveDestinations: () => controlApiServer.state().running
        ? remoteHostStore.list().filter((host) => host.enabled).flatMap((host) => remoteHostDestination(host.target) ?? [])
        : []
})
/**
 * `aswap status --json` for a host set to «Follow aswap» — asked once per new remote session, the phone's
 * login-shell path and timeout. Tests get a fake (never the person's own accounts); without one, nothing is asked.
 */
const agentSwapStatusRun = process.env.CLIMANGER_TEST_USERDATA
    ? process.env.CLIMANAGER_AGENT_SWAP_FAKE
        ? runAgentSwapInLoginShell(process.env.CLIMANAGER_AGENT_SWAP_FAKE, undefined, 'status')
        : () => Promise.reject(new Error('agent-swap is not asked in tests'))
    : runAgentSwapInLoginShell(undefined, undefined, 'status')
/** The account a new remote session starts with (decision 0021). Attaching runs no command there, so it gets none. */
const remoteClaudeAccountFor = (choice: RemoteHostClaudeAccount | undefined) => chooseRemoteClaudeAccount(choice, agentSwapStatusRun)

// Remote sessions (decision 0018): ssh + tmux launchers, and the remote tmux session stopped when a
// session is ended. Tests point ssh at a fake one — only in test mode, never in a person's app.
const remoteSessions = new RemoteSessions({
    sshBinary: remoteSshBinary,
    hostOf: (id) => sessionById(id)?.remote?.host,
    // connected / 대기 / cannot connect, read from the terminal's own output: the host mark shows it
    onState: (sessionId, info) => {
        broadcast('remote-session-state', { sessionId, info })
    }
})
// Remote sessions in another Mac's CLI Manager (decision 0024): one client per host, over `ssh <host> <bridge>`. Tests
// run the bridge through `sh -c` (CLIMANAGER_TEST_REMOTE_BRIDGE, test mode only), as the fake ssh runs a command.
const remoteDaemonBridge = process.env.CLIMANGER_TEST_USERDATA ? process.env.CLIMANAGER_TEST_REMOTE_BRIDGE : undefined
/** The session that opened this one, carried with its pty (decision 0024 — relations are read-only on the other Mac). */
function openedByMeta(id: string): { openedBy?: { id: string; name?: string } } {
    const opener = sessionRelations.list().find((relation) => relation.to === id && relation.kind === 'opened' && !relation.dismissed)
    if (!opener) return {}
    const openerName = sessionById(opener.from)?.name
    return { openedBy: { id: opener.from, ...(openerName ? { name: openerName } : {}) } }
}
terminalManager.setRemoteDaemons({
    route: (id) => {
        const session = sessionById(id)
        if (session?.remote?.via !== 'daemon') return null
        return {
            target: session.remote.host,
            ...(session.remote.cwd ? { cwd: session.remote.cwd } : {}),
            ...(session.remote.claudeAccount ? { claudeAccount: session.remote.claudeAccount } : {}),
            ...(session.remote.hostOwned ? { attachOnly: true as const } : {}),
            meta: { name: session.name, from: os.hostname().replace(/\.local$/, ''), ...openedByMeta(id) }
        }
    },
    client: (target) =>
        new PtyDaemonClient(ptyDaemonPaths(path.join(os.tmpdir(), 'climanager-remote-unused')), { execPath: process.execPath, entry: '' }, {
            transport: remoteDaemonBridge ? commandTransport('sh', ['-c', remoteDaemonBridge], target) : sshBridgeTransport(target, remoteSshBinary)
        })
})
terminalManager.onRemoteConnection = (id, connected, newShell = false) => {
    remoteSessions.noteDaemonConnection(id, connected)
    if (connected) noteRemoteStart(id, newShell)
}
terminalManager.onRemoteRestarted = (id) => startRemoteAgent(id, true)
// This Mac's own daemon ptys carry their name and opener too, so another Mac listing this daemon can show them (0024 3b).
terminalManager.setLocalSessionMeta((id) => {
    const session = sessionById(id)
    if (session) return !session.remote && !session.fromOtherMac ? { name: session.name, ...openedByMeta(id) } : undefined
    // a loop's terminal is no session here, but shows as one on the other Macs
    const name = loopTerminalName(id)
    return name ? { name } : undefined
})
terminalManager.events.on('output', (id: string, data: string) => {
    if (remoteSessions.noteOutput(id, data)) noteTmuxStart(id)
})
terminalManager.events.on('exited', (id: string) => {
    remoteSessions.noteExited(id)
    endAgentWait(id)
})
// A remote terminal the daemon kept across a restart printed its connection markers to the previous app (QA-07).
terminalManager.events.on('adopted', (id: string, held: PtyDaemonRemoteState | null) => {
    const remote = sessionById(id)?.remote
    if (remote && remote.via !== 'daemon') remoteSessions.adopt(id, ptyPidOf(id), held)
})

const restoredRemoteSessions = new Set<string>()
const remoteTranscripts = new RemoteTranscripts({
    sessions: () => {
        const states = remoteSessions.states()
        if (!Object.values(states).includes('connected')) return []
        return ((store.get('workspaces') as Workspace[] | undefined) ?? [])
            .flatMap((w) => w.sessions ?? [])
            .filter((s) => s.remote && states[s.id] === 'connected')
            .flatMap((s) => {
                const title = terminalMirror.title(s.id)
                const opencodeHome = title === 'OpenCode' && isOpencodeHome(terminalMirror.screen(s.id))
                const row = { sessionId: s.id, target: s.remote!, title, opencodeHome, pty: terminalManager.attachedPty(s.id), watched: conversationService.isWatched(s.id) }
                if (s.remote!.via !== 'daemon') return [row]
                // in the host's daemon: the pty's pid is the shell there (decision 0024)
                const pid = terminalManager.remotePtyPid(s.id)
                return pid ? [{ ...row, pid }] : []
            })
    },
    onExitCode: (id, exitCode) => {
        const workspaces = storedWorkspaces()
        for (const workspace of workspaces) {
            const code = workspace.sessions.find(session => session.id === id)?.remote?.code
            if (!code || code.exitCode !== undefined) continue
            code.exitCode = exitCode
            store.set('workspaces', workspaces)
            return
        }
    },
    onConversation: batchRemoteConversations({
        workspaces: storedWorkspaces,
        save: rows => store.set('workspaces', rows),
        remember: (id, conversation) => remoteTranscripts.remember(id, conversation),
        defaults: remoteChatDefaults,
        startingHere: ({ id, remote }) => !restoredRemoteSessions.has(id) && !!remote && !remote.hostOwned && !remote.tmux
            && (remote.conversation?.agent === 'claude' || remote.conversation?.agent === 'codex'),
        canSwitch: id => !terminalManager.hadDirectInput(id) && !terminalManager.mayHoldLine(id)
            && !terminalMirror.showsAwaitingInput(id) && !terminalMirror.asksQuestion(id),
        publish: updates => broadcast('remote-conversation', updates)
    }),
    onAgent: (sessionId, front) => {
        if (!front || showsTyped(remoteStarts.get(sessionId)?.shell, front, (name) => cliSessionTracker.resolveAlias(name))) endAgentWait(sessionId)
    },
    keeps: (sessionId) => keepsRemoteConversation(sessionId),
    isHeld: (sessionId) => chatReader.holds(sessionId),
    dir: path.join(app.getPath('userData'), 'remote-transcripts'),
    // a unix socket path is at most 104 bytes: the temp folder of a Mac is too long for it
    controlDir: remoteSshControlDir,
    ...(process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_SSH ? { sshBinary: process.env.CLIMANAGER_TEST_SSH } : {})
})
for (const session of ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((w) => w.sessions ?? [])) {
    if (session.remote) restoredRemoteSessions.add(session.id)
    if (session.remote?.conversation) remoteTranscripts.remember(session.id, session.remote.conversation)
}
remoteTranscripts.start()

// A remote session's `/` menu: the host's skills and command files, read there over the same kept connection
// (decision 0018, 2026-12-04). Once per host when a menu first asks, kept 10 minutes.
const remoteCommands = new RemoteCommands({
    controlDir: remoteSshControlDir,
    macHome: os.homedir(),
    ...(process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_SSH ? { sshBinary: process.env.CLIMANAGER_TEST_SSH } : {})
})

/** The pty's process of a terminal: a remote session's launcher (it replaced the shell). */
function ptyPidOf(sessionId: string): number | undefined {
    return [...terminalManager.listPtyPids()].find(([, id]) => id === sessionId)?.[0]
}

/** Every live remote terminal asks to retry now (it decides per state, RemoteSessions.retryNow). */
function retryRemoteSessions(reason: RemoteRetryReason): void {
    // one `ps` for the whole wake, read only if some connection is to be ended
    let processes: string | null = null
    const shared = (): string => (processes ??= listProcesses())
    for (const sessionId of Object.keys(remoteSessions.states())) remoteSessions.retryNow(sessionId, ptyPidOf(sessionId), reason, shared)
}

let suspendedAt: number | null = null

/** The Mac woke after `sleptMs`: past the keepalive window, kept ssh connections are dead — drop and redial. */
function remoteWoke(sleptMs: number): void {
    suspendedAt = null
    const stale = sleptMs >= STALE_AFTER_SLEEP_MS
    if (stale) {
        const hosts = ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((w) => w.sessions ?? []).flatMap((s) => (s.remote ? [s.remote.host] : []))
        remoteTranscripts.dropConnections(hosts)
    }
    retryRemoteSessions(stale ? 'stale' : 'wake')
}

/** The tmux sessions on `host` that stored sessions show (their own, or the one they attached to). */
function remoteTmuxHeld(host: string): RemoteTmuxRef[] {
    return ((store.get('workspaces') as Workspace[] | undefined) ?? [])
        .flatMap((w) => w.sessions ?? [])
        .filter((s) => s.remote?.host === host)
        .map((s) => remoteTmuxSessionFor(s.remote!, s.id))
}

/**
 * What to type if that connection turns out to be a new shell, read before the first look at the host can say that no
 * agent runs there and clear the saved conversation (and its copy).
 */
const remoteStarts = new Map<string, RemoteStart>()

function savedRemoteConversation(sessionId: string, remote = sessionById(sessionId)?.remote): string | undefined {
    const conversation = remote?.conversation
    return conversation && `${conversation.agent}:${conversation.id}`
}

/** Changes with the pty, the saved conversation, and whatever is typed. */
function remoteStartMark(sessionId: string, remote?: RemoteTarget): string | null {
    const pty = terminalManager.inputMark(sessionId)
    return pty && `${pty} ${savedRemoteConversation(sessionId, remote)}`
}

function awaitsRemoteAgent(sessionId: string, remote?: RemoteTarget): boolean {
    const shell = remoteStarts.get(sessionId)?.shell
    if (!awaitsAgent(shell, () => remoteStartMark(sessionId, remote))) return false
    if (!shell?.inTmux || !(terminalMirror.showsComposer(sessionId) || terminalMirror.showsAwaitingInput(sessionId))) return true
    endAgentWait(sessionId)
    return false
}

function noteTmuxStart(sessionId: string): void {
    const command = sessionById(sessionId)?.remote?.command
    const now = Date.now()
    const agent = startsAgent({ host: '', command }, (name) => cliSessionTracker.resolveAlias(name))
    remoteStarts.set(sessionId, { command, conversation: undefined, at: now, shell: { mark: remoteStartMark(sessionId), since: now, agent, inTmux: true } })
}

function endAgentWait(sessionId: string): void {
    const shell = remoteStarts.get(sessionId)?.shell
    if (shell) shell.mark = null
}

function noteRemoteStart(sessionId: string, newShell: boolean): void {
    const remote = sessionById(sessionId)?.remote
    if (remote?.via !== 'daemon' || remote.hostOwned) return
    let written = false
    try {
        written = statSync(remoteTranscripts.copyPath(sessionId)).size > 0
    } catch { /* no copy: nothing was ever read of a conversation there */ }
    const now = Date.now()
    const resolveAlias = (name: string): string | undefined => cliSessionTracker.resolveAlias(name)
    const shell = newShell ? { mark: remoteStartMark(sessionId), since: now, agent: startsAgent(remote, resolveAlias) } : remoteStarts.get(sessionId)?.shell
    const command = remoteStartCommand(remote, written, resolveAlias)
    remoteStarts.set(sessionId, { command, conversation: savedRemoteConversation(sessionId), at: now, ...(command ? { shell } : {}) })
}

/** Types that command into the new shell. `look`: only once the shell is seen free. */
function startRemoteAgent(sessionId: string, look: boolean): void {
    const start = remoteStarts.get(sessionId)
    const host = sessionById(sessionId)?.remote?.host
    const pid = terminalManager.remotePtyPid(sessionId)
    if (!start || !host || pid === undefined) return
    void typeRemoteStart(start, look, {
        mark: () => remoteStartMark(sessionId),
        shellInFront: () => remoteTranscripts.shellInFront(host, pid),
        outputs: () => terminalMirror.outputCount(sessionId),
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    }, (command) => terminalManager.writeInput(sessionId, command + '\n', 'startup'))
        .catch((error) => console.warn('[remote-resume] nothing typed:', error))
}

/** While the saved conversation is being opened again, an agent not seen yet is not «none runs here». */
function keepsRemoteConversation(sessionId: string): boolean {
    const start = remoteStarts.get(sessionId)
    return start !== undefined && Date.now() - start.at < REMOTE_RESUME_GRACE_MS && Boolean(sessionById(sessionId)?.remote?.conversation)
}

function remoteChatDefaults() {
    const appView = (store.get('settings') as UserSettings | undefined)?.newSessionView
    const templates = (store.get('customTemplates') as TerminalTemplate[] | undefined) ?? []
    const templateViews = new Map(templates.map(t => [t.id, t.openIn]))
    return (session: TerminalSession): 'terminal' | 'chat' | undefined => {
        if (session.bot || (session.remote?.hostOwned && remoteBots.botOf(session.remote.host, session.id))) return undefined
        const template = session.templateId ? templateViews.get(session.templateId) : undefined
        return preferredSessionView(template, appView)
    }
}

const allSessionIds = (): Set<string> =>
    new Set(((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((w) => w.sessions ?? []).map((s) => s.id))
/** Why input meant for a remote session must not go now: its host does not answer (0030), its pipe is down, or its agent is still starting. */
const remoteRefusal = (sessionId: string, remote = sessionById(sessionId)?.remote): string | null => {
    return hostCatalog.inputRefusal(remote) ?? remoteSessions.inputRefusal(sessionId, Boolean(remote))
        ?? (terminalManager.hostAnswersNothing(sessionId) ? 'The terminal host is not answering. The session keeps running there — try again once it is back.' : null)
        ?? (awaitsRemoteAgent(sessionId, remote) ? REMOTE_AGENT_STARTING : null)
}
const workspaceNameOf = (sessionId: string): string =>
    (store.get('workspaces') as Workspace[] | undefined)?.find((w) => (w.sessions ?? []).some((s) => s.id === sessionId))?.name ?? ''
const closedMemos = new ClosedMemos({ store, changed: (memos) => broadcast('closed-memos-changed', memos) })
const sessionById = (sessionId: string): TerminalSession | undefined =>
    ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((w) => w.sessions ?? []).find((s) => s.id === sessionId)


let pluginManager: PluginManager | null = null
const readSwap = process.env.CLIMANGER_TEST_USERDATA && !process.env.CLIMANAGER_AGENT_SWAP_FAKE
    ? async () => { throw new Error('agent-swap is not asked in tests') }
    : runAgentSwapInLoginShell(process.env.CLIMANGER_TEST_USERDATA ? process.env.CLIMANAGER_AGENT_SWAP_FAKE : undefined)
const sendUsageBar = (list: UsageList): void => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('usage-bar-update', list)
}
const usageList = new UsageListReader(
    () => pluginManager?.usageProvider() ?? null,
    new AgentSwapReader(readSwap),
    () => usageTracker.getSnapshot(),
    Date.now,
    sendUsageBar
)
let usageTimer: ReturnType<typeof setTimeout> | undefined
function syncUsageBar(): void {
    clearTimeout(usageTimer)
    const visible = !!mainWindow && !mainWindow.isDestroyed() && (isTestHeadless || mainWindow.isVisible()) && !mainWindow.isMinimized()
    const delay = usageList.poll(visible)
    if (delay !== null) usageTimer = setTimeout(syncUsageBar, delay)
    if (visible) sendUsageBar(usageList.bar())
}

/** What a plugin is told about the session its Chat menu was opened in — from the window and from the phone alike. */
function pluginSessionOf(id: string): { name: string; cwd: string } | null {
    for (const ws of store.get('workspaces') as Workspace[]) {
        const session = ws.sessions.find((entry) => entry.id === id)
        if (session) return { name: session.name, cwd: session.cwd || ws.path }
    }
    return null
}

let browserService: BrowserService | null = null

// Decision 0034 slice 5: a loop begins, on this Mac or asked for by another, with no Loop page open.
const loopLauncher = new LoopLauncher({
    loops: loopManager,
    alive: (id) => terminalManager.isAlive(id),
    alone: (id, work) => controlApiService.inTypingLane(id, work),
    startTerminal: (id, cwd) => terminalManager.startUnseen(id, cwd, (store.get('settings') as UserSettings | undefined)?.defaultShell),
    foreground: (id) => terminalManager.foregroundProgram(id),
    lastOutputAt: (id) => terminalMirror.lastOutputAt(id),
    write: (id, data) => terminalManager.writeToTerminal(id, data),
    end: (id) => terminalManager.killTerminal(id),
    typePrompt: (id, prompt) => controlApiService.typeFirstLoopPrompt(id, prompt),
    changed: () => sharedWorkChanged('loop')
})
const firstPromptFiles = new FirstPromptFiles(path.join(app.getPath('userData'), 'first-prompts'))
const agentStarts: AgentStarts = new AgentStarts({
    files: firstPromptFiles,
    shellName: (id) => terminalManager.shellName(id),
    front: (id) => terminalManager.foregroundKind(id),
    registry: (pid) => {
        for (const home of knownClaudeHomes()) {
            const entry = readClaudeRegistry(home, pid)
            if (entry) return entry
        }
        return null
    },
    conversationId: (id) => sessionById(id)?.cliSessionId,
    spokeSince: (id, since) => conversationService.spokeSince(id, since),
    screen: terminalMirror,
    hasTerminal: (id) => terminalManager.hasTerminal(id) && !terminalMirror.hasExited(id),
    isAlive: isProcessAlive
})
/** Set while a Mac is being taken out: the ends that are sent to it then. */
let endsGoing: Array<Promise<void>> | null = null
/** Sessions whose Chat box holds a draft, as the main window last told: a closed window keeps its saved drafts. */
let chatDrafts = new Set<unknown>()
const controlApiService: ControlApiService = new ControlApiService({
    browser: () => browserService,
    resources: () => resourceHistory,
    resolveAlias: (name) => cliSessionTracker.resolveAlias(name),
    hostCatalogExchange: (body) => hostCatalog.answer(body),
    agentsRun: (id) => sessionScreenStatus.agentsRun(id),
    botCopies: () => hostCatalog.bots.list(),
    pendingAgent: (id) => (codexAwaitingFirstMessage.has(id) ? 'codex' : undefined),
    aliasesReady: () => ensureShellAliases(),
    reopenPending: (id) => pendingSessionRestores.has(id),
    ...(process.env.CLIMANGER_TEST_USERDATA && Number(process.env.CLIMANAGER_TEST_REOPEN_MS) > 0 ? { reopenMs: Number(process.env.CLIMANAGER_TEST_REOPEN_MS) } : {}),
    store,
    terminals: terminalManager,
    mirror: terminalMirror,
    broadcast,
    hookStatus: shownHookStatus,
    relations: sessionRelations,
    sessionFolders,
    inbox,
    checklists,
    notices,
    textHooks,
    changeTextHook: (request, who) => hookShare.change(request, who),
    pluginInstalls: async (body, client, forwarded) => pluginManager?.groupInstall?.handle(body, client, forwarded),
    hookCopies: (body, client, forwarded) => hookShare.handle(body, client, forwarded),
    noticeSessions: noticeSessionInfos,
    noticeMacs: () => noticeShare?.macs() ?? [],
    noticesLookedAt: () => noticeShare?.lookedAt(),
    macGroup: {
        info: () => macGroup.info(),
        holds: (hostId) => macGroup.view().macs?.some((mac) => mac.hostIds.includes(hostId)) ?? false,
        takesFrom: (macId) => hostCatalog.inRange(macId),
        view: () => macGroup.view(),
        join: (macIds) => macGroup.joinByCall(macIds),
        removePlan: (macId) => macGroup.removePlan(macId),
        remove: (macId) => macGroup.remove(macId)
    },
    askOwner: (macId, request) => ownerCalls.ask(macId, request),
    readOwner: (macId, path) => ownerCalls.read(macId, path),
    checklistElsewhere: (ref) => sharedChecklists.find(ref),
    macRunning: (remote) => hostCatalog.macRunning(remote),
    conversations: () => agentConversations,
    loops: () => loopManager.getState(),
    loopLauncher: () => loopLauncher,
    usage: () => usageTracker.getSnapshot(),
    plugins: () => pluginManager,
    bots: () => botService,
    botWebhooks: () => botWebhooks,
    botConversationStarted: (sessionId): boolean => conversationService.holdsPersonWords(sessionId),
    conversationSnapshot: (sessionId, limit, before): Promise<ConversationSnapshot> => conversationService.getConversation(sessionId, limit, before),
    watchCodexStart: (sessionId, baseCommand) => watchCodexStart(sessionId, baseCommand),
    remoteInputRefusal: (sessionId, remote) => remoteRefusal(sessionId, remote),
    remoteForegroundReader: async (sessionId, withinMs) => {
        const remote = sessionById(sessionId)?.remote
        const pid = terminalManager.remotePtyPid(sessionId)
        if (!remote || (remote.via === 'daemon' && pid === undefined)) return null
        return remoteTranscripts.foregroundReader(remote.host, pid !== undefined ? { pid } : { tmux: remoteTmuxSessionFor(remote, sessionId) }, withinMs)
    },
    sendRemoteCode: (cwd, target, signal) => sendRemoteCode(remoteSshBinary, cwd, target, undefined, { signal }),
    remoteConnection: (sessionId) => remoteSessions.infos()[sessionId],
    remoteHosts: () => remoteHostStore.list(),
    remoteHostStore,
    checkRemoteHost: (destination) => checkRemoteHost(destination, { sshBinary: remoteSshBinary, productName: remoteHostAppName }),
    remoteApi: (destination, label, request) => remoteControlApi.forward(destination, label, request),
    sizes: () => sizeHandover,
    sessionsFromOtherMacs: {
        get: () => foreignSessions.settings(),
        set: (enabled) => {
            const next = foreignSessions.setEnabled(enabled)
            broadcast(SESSIONS_FROM_OTHER_MACS_CHANNEL, next.enabled)
            return next
        }
    },
    localClaudeAccount,
    remoteClaudeAccount: remoteClaudeAccountFor,
    quickReplySource: () => quickReplySource,
    settings: {
        get: () => store.get('settings') as UserSettings | undefined,
        commit: (next, changed, previous) => {
            commitSettings(next)
            if (changed.includes('loopDetection')) loopManager.setConfig({ ...DEFAULT_LOOP_DETECTION, ...(next.loopDetection ?? {}) })
            // Settings › Agents hands alerts to the tracker at once (set-usage-alerts), not on Save
            if (changed.includes('usageAlerts')) usageTracker.setAlertSettings(getUsageAlertSettings())
            // window-made saves are not echoed back; this one is, so the windows' copies of the settings follow it
            broadcast(SETTINGS_CHANGED_CHANNEL, { changed, settings: store.get('settings'), previous })
        }
    },
    starts: agentStarts,
    apiInputs: (sessionId) => apiInputs.entries(sessionId),
    receiveApiInput: (sessionId, entry) => {
        if (apiInputs.receive(sessionId, entry)) conversationService.marksChanged(sessionId)
    },
    hasOtherApiInput: (sessionId, caller) => apiInputs.entries(sessionId).some(entry =>
        entry.from !== caller && entry.client !== FINISHED_CLIENT &&
        !(caller && entry.client === 'notice' && entry.windowNotice === true && entry.from === undefined)),
    noteSessionRead: (sessionId, caller) => finishedSessions?.noteRead(sessionId, caller),
    lastTurnError: (sessionId, notBefore) => lastTurnApiError(sessionId, notBefore),
    noteApiInput: (sessionId, text, origin, at) => {
        noteApiInput(sessionId, text, { callerId: origin.caller, callerName: origin.caller ? sessionNameOf(origin.caller) : undefined, client: origin.client }, at)
        finishedSessions?.noteInput(sessionId, origin.caller, at)
    },
    forkConversation: async (sessionId, request, aiClient): Promise<ChatForkResult> => {
        await ensureShellAliases()
        return conversationService.fork(sessionId, request, undefined, { aiClient })
    },
    holdsWorkspace: (id) => endedSessions.holdsWorkspace(id),
    checkingHome: () => !!pendingHomePath(),
    onWorkspaceRemoving: (id) => endedSessions.finishWhere((_session, workspaceId) => workspaceId === id),
    closedMemos,
    memoStarred: (sessionId, stars) => broadcast('memo-starred', { sessionId, stars }),
    delegatedTo: (sessionId) => finishedSessions?.delegatedTo(sessionId) ?? [],
    delegatedToEnded: async (sessionId) => finishedSessions?.delegatedToEnded(sessionId, onlyShellLeftThere) ?? [],
    closedHere: { list: listClosedHere, restore: restoreClosedHere },
    hasChatDraft: (sessionId) => chatDrafts.has(sessionId),
    chatMessagesLeft: (sessionId) => conversationService.messagesLeft(sessionId),
    onSessionForgotten: (sessionId, handTo, source) => {
        const session = sessionById(sessionId)
        if (session?.remote?.hostOwned || session?.fromOtherMac) {
            appLog.event('remote-session-removed', { session: sessionId, source })
            if (source !== 'cleanup' && !handTo) sessionRelations.setAside(sessionId, allSessionIds())
            queueMicrotask(notifyClosedHere)
        }
        closedMemos.keep(session, workspaceNameOf(sessionId))
        noteStarsOfClosing(sessionId)
        approvalAlerts.forget(sessionId)
        // still stored here: a bot's last conversation goes to its home for the next wake to resume
        botService.noteSession(session)
        browserService?.forgetSession(sessionId)
        remoteFiles.forget(sessionId)
        // Every way a session is ended passes here while it is still stored: stop its remote tmux session.
        foreignSessions.noteForgotten(session)
        if (!runningOn.has(sessionId)) hostSessions.noteForgotten(session)
        const remote = session?.remote
        if (remote?.via === 'daemon') {
            // its pty is in the host's daemon (decision 0024): ended there, through its client
            const went = runningOn.has(sessionId) ? null : terminalManager.endRemoteSession(sessionId)
            if (went) endsGoing?.push(went)
            remoteSessions.noteExited(sessionId)
            // its Chat copy goes too: a host session shown here again under the same id (slice 3b, a bot's press) finds
            // its conversation afresh — a kept copy made the next look see nothing new, and the Chat never came back
            remoteTranscripts.forget(sessionId)
        } else if (remote) {
            const went = remoteSessions.end(sessionId, remote, { runsOn: runningOn.has(sessionId) })
            endsGoing?.push(went)
            remoteTranscripts.forget(sessionId)
        }
        remoteStarts.delete(sessionId)
        agentStarts.forget(sessionId)
        scrollbackStore.forget(sessionId)
        terminalEventLog.forget(sessionId)
        recentSessions.forget(sessionId)
        sessionTabs.forget(sessionId)
        inbox.forget(sessionId, handTo)
        notices.forget(sessionId)
        conversationService.forget(sessionId)
        apiInputs.forget(sessionId)
        hostApiInputs.forget(sessionId)
        finishedSessions?.forget(sessionId)
        stopCodexCapture(sessionId)
        forgetClaudeSession(sessionId)
        phone?.forgetSession(sessionId)
    }
})
// Settings › Sidebar «Undo After Ending a Session» (decision 0036).
/** While a session that waited is closed: where it was listed as its end was pressed (EndedSessionsDeps.close). */
const waitedInList = new Map<string, string | null>()
const endedSessions = new EndedSessions({
    store,
    enabled: () => (store.get('settings') as UserSettings | undefined)?.undoSessionEnd === true,
    isListed: isPhoneRow,
    close: (sessionId, listedIn) => {
        waitedInList.set(sessionId, listedIn)
        try {
            controlApiService.closeSession(sessionId, undefined, 'window')
        } finally {
            waitedInList.delete(sessionId)
        }
    },
    setRelationsAside: (sessionId) => sessionRelations.setAside(sessionId, allSessionIds()),
    bringRelationsBack: (session) => {
        sessionRelations.bringBack(allSessionIds())
        // what hung under a bot's session waits for the bot, not for the session (decision 0027)
        const remoteBot = session.remote?.hostOwned ? remoteBots.botOf(session.remote.host, session.id) : undefined
        const host = remoteBot ? hostSessionsHosts(remoteHostStore.list()).find((h) => h.target === session.remote?.host) : undefined
        if (remoteBot && host) noteRemoteBotSession(host, remoteBot, session.id)
        else if (session.bot) sessionRelations.noteBotSession(session.id, localBotKey(session.bot), allSessionIds())
    },
    writeMemo: (session, pages, seen, edit) => controlApiService.writeMemoInto(session, pages, seen, edit),
    restored: (restored) => {
        broadcast(SESSION_RESTORED_CHANNEL, restored)
        controlApiService.sendWaitingMemo(restored.session.id)
    },
    changed: (rows) => broadcast(ENDED_SESSIONS_CHANNEL, rows),
    waitMs: process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_UNDO_END_MS ? Number(process.env.CLIMANAGER_TEST_UNDO_END_MS) : UNDO_END_MS
})
// Settings › Remote hosts «Sessions from other Macs» (decision 0024): while on, this Mac's daemon runs and stays
// connected, and the ptys another Mac opened in it are shown here as sessions (same id), in «From other Macs».
const foreignSessions = new ForeignSessions({
    store,
    me: () => hostCatalog.me,
    list: () => ptyDaemon.list(),
    pollMs: process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_FOREIGN_SESSIONS_MS ? Number(process.env.CLIMANAGER_TEST_FOREIGN_SESSIONS_MS) : undefined,
    open: async (info, pinned) => {
        if (endedSessions.holds(info.id)) return
        await controlApiService.openSession({
            path: os.homedir(),
            name: info.meta?.name || 'From another Mac',
            sessionFolder: FOREIGN_SESSIONS_FOLDER,
            focus: false,
            aiMark: false,
            fixedId: info.id,
            pinned,
            fromOtherMac: { from: info.meta?.from ?? 'another Mac', ...(info.meta?.openedBy ? { openedBy: info.meta.openedBy } : {}) },
            client: 'other-macs'
        })
    },
    onLooked: notifyClosedHere,
    close: (sessionId) => {
        controlApiService.closeSession(sessionId, undefined, 'cleanup')
    },
    relateOpener: (openerId, sessionId) => {
        sessionRelations.recordOpenedElsewhere(openerId, sessionId, (store.get('workspaces') as Workspace[] | undefined) ?? [])
    },
    setRelationsAside: (sessionId) => sessionRelations.setAside(sessionId, allSessionIds()),
    bringRelationsBack: () => sessionRelations.bringBack(allSessionIds()),
    onEnabled: (enabled) => {
        terminalManager.setDaemonHostsOthers(enabled)
        // two apps on one daemon would both take these over (followup8 #8)
        if (enabled) claimSingleInstance()
    }
})
terminalManager.setForeignSessions((id) => Boolean(sessionById(id)?.fromOtherMac))
// The other way (0024 slice 3b): the own sessions of each Remote host that runs CLI Manager, read from its daemon and
// shown here under the same id, in a session folder named after the host. Closing one here lets go of it.
const hostSessions = new HostSessions({
    store,
    macOf: target => hostCatalog.macRunning({ host: target }),
    hosts: () => hostSessionsHosts(remoteHostStore.list()),
    list: (target) => terminalManager.listRemoteDaemon(target),
    listed: (host) => hostCatalog.listedIds(host.hostId),
    listedNames: host => new Map(hostCatalog.listedRows(host.hostId)?.map(row => [row.id, row.name])),
    namesOf: (target) => hostCatalog.namesOf(target),
    lastNamesOf: (target) => hostCatalog.lastNamesOf(target),
    refreshMetadata: (host) => void controlApiService.refreshHostMetadata(host.target),
    expireHostAiMarks: () => controlApiService.expireHostAiMarks(),
    noteLook: (host, look) => hostCatalog.noteDaemon(host.hostId, look, look === 'unsupported' ? terminalManager.remoteDaemonRefusal(host.target) : null),
    pollMs: process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_FOREIGN_SESSIONS_MS ? Number(process.env.CLIMANAGER_TEST_FOREIGN_SESSIONS_MS) : undefined,
    open: async (info, host, pinned) => {
        if (endedSessions.holds(info.id)) return
        const input = {
            path: os.homedir(),
            name: info.meta?.name || `Session on ${host.name}`,
            focus: false,
            aiMark: false,
            fixedId: info.id,
            pinned,
            hostSession: { host: host.target, hostId: host.hostId, via: 'daemon' as const, hostOwned: true as const },
            client: 'other-macs'
        }
        // two session folders with the host's name: shown outside a folder rather than not at all
        await controlApiService.openSession({ ...input, sessionFolder: host.name }).catch((error) => {
            if ((error as { code?: string })?.code !== 'ambiguous_folder') throw error
            return controlApiService.openSession(input)
        })
        // a bot's session there, shown again under a new id: what hung under its last one comes back under it
        const bot = remoteBots.botOf(host.target, info.id)
        if (bot) noteRemoteBotSession(host, bot, info.id)
    },
    onLooked: notifyClosedHere,
    close: (sessionId) => {
        controlApiService.closeSession(sessionId, undefined, 'cleanup')
    },
    relateOpener: (openerId, sessionId) => {
        sessionRelations.recordOpenedElsewhere(openerId, sessionId, (store.get('workspaces') as Workspace[] | undefined) ?? [])
    },
    setRelationsAside: (sessionId) => sessionRelations.setAside(sessionId, allSessionIds()),
    bringRelationsBack: () => sessionRelations.bringBack(allSessionIds())
})
// Decision 0034: this Mac's jobs, checklists, loops and inbox requests as the other Macs show them, carried by the
// exchange below.
const sharedWorkRows = new SharedWorkRows({
    crons: () => cronService.views(),
    checklists: () => checklists.list(),
    loops: () => loopManager.getState(),
    loopRunning: (terminalId) => terminalManager.isAlive(terminalId),
    loopProblem: (projectId) => loopLauncher.problem(projectId),
    inbox: () => inbox.list(),
    names: () => {
        const workspaces = (store.get('workspaces') as Workspace[] | undefined) ?? []
        return {
            workspaces: new Map(workspaces.map((w) => [w.id, w.name])),
            sessions: new Map(workspaces.flatMap((w) => w.sessions ?? []).map((s) => [s.id, s.name]))
        }
    },
    mask: (text) => maskSecretLines([text], { joinLines: false, homeDir: os.homedir(), username: currentUsername() }).lines[0],
    homeDir: os.homedir()
})
// Decision 0041: this Mac's bots as the group's other Macs keep them.
const botCopyRows = new BotCopyRows(() => localBotsRoot())
// Decision 0030: the last session list of each of those hosts, kept when it stops answering — its sessions stay in
// view (dimmed, «Can't reach … · as of …»), and the ones the daemon cannot give show as read-only list rows.
const stoppedMacs = new StoppedMacs({
    enabled: () => tellsWhenMacStops(store.get('settings') as UserSettings | undefined),
    tell: ({ id, name }, text) => void inbox.add({ sessionId: aboutMac(id), macName: name, kind: 'other', text, client: 'app' }),
    takeBack: (id) => inbox.forget(aboutMac(id)),
    stoppedForMs: testNumber('CLIMANAGER_TEST_MAC_STOPPED_MS')
})
const hostCatalog: HostCatalog = new HostCatalog({
    dir: path.join(app.getPath('userData'), 'host-catalog'),
    hosts: () => hostSessionsHosts(remoteHostStore.list()),
    call: async (host, request, client) => {
        const answer = await remoteControlApi.forward(host.target, host.name, {
            method: request.method,
            path: request.path,
            body: request.body,
            contentType: request.body ? 'application/json' : undefined,
            client
        })
        return { status: answer.status, body: answer.body }
    },
    ownRows: () => controlApiService.listCatalog(),
    ownItems: () => sharedWorkRows.rows(Date.now()),
    ownBots: () => botCopyRows.read(Date.now()),
    macName: thisMacName,
    // the headless test window is never shown: it counts as showing
    visible: () => !!mainWindow && !mainWindow.isDestroyed() && (mainWindow.isVisible() || isTestHeadless) && !mainWindow.isMinimized(),
    sessionsHere: () => ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((w) => w.sessions ?? []),
    dismissed: (target) => [...hostSessions.closedHere(target), ...endedSessions.ids()],
    phoneUrl: () => phone?.ownUrl() ?? '',
    onChange: (state) => broadcast(HOST_CATALOG_CHANNEL, state),
    onItemsChange: () => tellSharedWork(),
    hookMark: id => hookShare.mark(id),
    hooksSeen: (id, mark) => {
        hookShare.seen(id, mark)
        if (quickReplySource.from?.id === id) void quickReplySource.look()
    },
    onAppLook: (mac, look) => stoppedMacs.saw(mac, look),
    onMacsListed: (ids) => stoppedMacs.only(ids),
    group: { shares: (macId) => macGroup.shares(macId), members: () => macGroup.members(), mark: () => macGroup.mark(), isAt: (macId, target) => macGroup.isAt(macId, target) },
    onOutside: () => dropNoticesOutside(),
    onLooked: () => {
        void macGroup.look()
        broadcast(MAC_GROUP_CHANNEL, null)
        quickReplySource.checkGroup()
    },
    pollMs: process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_FOREIGN_SESSIONS_MS ? Number(process.env.CLIMANAGER_TEST_FOREIGN_SESSIONS_MS) : undefined
})
/** Settings › Remote hosts › My Macs (decision 0035). */
const MAC_GROUP_CHANNEL = 'mac-group-changed'
const MAC_SIGN_IN_CHANNEL = 'mac-sign-in'
function dropNoticesOutside(): void {
    notices.dropCopiesFrom((macId) => !hostCatalog.inRange(macId))
}
/** How this Mac is signed in to: read at the start, and again when the group or its page needs it. */
const REACH_KEPT_MS = 30_000
const REACH_AGAIN_MS = 5 * 60_000
const groupTailscale = new TailscaleStatus()
let selfReach: { at: number; reach: SelfReach } | null = null
async function readOwnReach(): Promise<SelfReach> {
    if (!selfReach || Date.now() - selfReach.at > REACH_KEPT_MS) {
        const reach = await readSelfReach(async () => (await groupTailscale.read()).dnsName)
        selfReach = { at: Date.now(), reach }
        // another Mac reads it over ssh to add this one: also when this Mac is in no group and nobody looks at Settings here
        macGroup.keepSaid()
        broadcast(MAC_GROUP_CHANNEL, null)
    }
    return selfReach.reach
}
/** A test writes keys and lines only where it has its own home and its own sshd. */
const groupLogins = process.env.CLIMANGER_TEST_USERDATA && !(process.env.CLIMANAGER_TEST_GROUP_SELF && process.env.CLIMANAGER_HOME) ? undefined : new GroupLogins({
    me: () => hostCatalog.me.id,
    reach: readOwnReach,
    hosts: remoteHostStore,
    letSessionsIn: () => { if (!foreignSessions.settings().enabled) foreignSessions.setEnabled(true) },
    sshBinary: remoteSshBinary
})
/** The hardware's own id, hashed: kept in config.json only, to tell a copied disk from this Mac. */
function machineMark(): string {
    if (process.env.CLIMANGER_TEST_USERDATA) return 'test'
    try {
        const uuid = /"IOPlatformUUID" = "([^"]+)"/.exec(execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8', timeout: 3_000 }))?.[1]
        return uuid ? createHash('sha256').update(uuid).digest('hex').slice(0, 32) : ''
    } catch {
        return ''
    }
}
const signInSsh = { sshBinary: remoteSshBinary, controlDir: remoteSshControlDir, controlPath: signInControlPath(remoteSshControlDir), options: signInHostKeys(groupDir(), path.join(os.homedir(), '.ssh', 'known_hosts')) }
const macGroup: MacGroup = new MacGroup({
    store,
    version: app.getVersion(),
    ...(groupLogins ? { logins: groupLogins } : {}),
    reach: () => selfReach?.reach ?? null,
    entries: () => {
        const entries: NonNullable<GroupTold['entries']> = {}
        for (const mac of groupMacs()) {
            const own = remoteHostStore.list().find((entry) => entry.id === mac.hostIds[0])
            if (!mac.id || !own) continue
            entries[mac.id] = { ...(own.defaultCwd ? { defaultCwd: own.defaultCwd } : {}), ...(own.claudeAccount?.mode === 'fixed' ? { account: own.claudeAccount.name } : {}) }
        }
        return entries
    },
    me: () => hostCatalog.me,
    reached: () => hostCatalog.reached(),
    ownLogins: () => hostCatalog.ownLogins(ownDestinations(remoteHostStore.list())),
    apiOn: () => controlApiServer.state().running,
    machine: machineMark,
    macs: () => groupMacs(),
    ask: (host) => askOverSsh(host.target, host.hostId.startsWith('door-') ? signInSsh : { sshBinary: remoteSshBinary, controlDir: remoteSshControlDir }),
    // a test writes only into a home of its own
    say: (text) => { if (!process.env.CLIMANGER_TEST_USERDATA || process.env.CLIMANAGER_HOME) writePrivate(path.join(groupDir(), 'info.json'), text) },
    closeDoor: (destination) => addMac.closeConnection(destination),
    // a Mac that was signed in to by hand is told over that connection
    tell: async (host, told) => {
        // it closes this Mac's way in as soon as it reads that it is out
        await lastEnds.get(told.to)
        await tellOverSsh(host.target, told, host.hostId.startsWith('door-') ? signInSsh : { sshBinary: remoteSshBinary, controlDir: remoteSshControlDir })
    },
    drop: dropGroupEntries,
    onRange: () => {
        hostCatalog.rangeChanged()
        dropNoticesOutside()
        hookShare.rangeChanged()
        pluginManager?.groupInstall?.rangeChanged()
        broadcast('plugins-changed', null)
        quickReplySource.checkGroup()
        void noticeShare?.tick()
        tellSharedWork()
    },
    onChange: () => broadcast(MAC_GROUP_CHANNEL, null)
})
/** Being closed here because their Mac was taken out of the group: they run on there. */
const runningOn = new Set<string>()
/** A Mac that is taken out hears it only after what ends there first went, for this long at most. */
const LAST_ENDS_MS = 5_000
const lastEnds = new Map<string, Promise<unknown>>()
/** Their Mac is out: its entries go, and its sessions leave the list. */
function dropGroupEntries(entries: Array<{ hostId: string; destination: string }>, macIds: readonly string[]): void {
    const destinations = new Set(entries.map((entry) => entry.destination))
    const isAnswering = groupMacs().some((mac) => mac.reachable && mac.entries.some((entry) => destinations.has(entry.destination)))
    // one the person ended and can still undo ends now, while its Mac is reached; an Undo later would list it again
    const ends: Array<Promise<void>> = []
    endsGoing = ends
    endedSessions.finishWhere((session) => session.remote !== undefined && destinations.has(session.remote.host))
    endsGoing = null
    const sessions = ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((workspace) => workspace.sessions ?? []).filter((session) => session.remote && destinations.has(session.remote.host))
    for (const { id } of sessions) {
        runningOn.add(id)
        try {
            terminalManager.letGoOfRemote(id)
            controlApiService.closeSession(id, undefined, 'cleanup')
        } catch (error) {
            console.warn(`[group] could not let go of session ${id}:`, error)
        } finally {
            runningOn.delete(id)
        }
    }
    for (const { hostId } of entries) remoteHostStore.remove(hostId)
    const leaveHosts = (): void => {
        const listed = new Set(remoteHostStore.list().map((entry) => remoteHostDestination(entry.target)))
        for (const destination of destinations) if (!listed.has(destination)) terminalManager.leaveHost(destination)
    }
    const allWent = Promise.allSettled(ends)
    if (ends.length && isAnswering) {
        const went = Promise.race([allWent, new Promise((resolve) => setTimeout(resolve, LAST_ENDS_MS))])
        for (const id of macIds) lastEnds.set(id, went)
        void went.then(() => {
            for (const id of macIds) if (lastEnds.get(id) === went) lastEnds.delete(id)
            leaveHosts()
        })
    } else leaveHosts()
    // asking a Mac that did not answer in time may have opened its connection again
    if (ends.length) void allWent.then(leaveHosts)
    for (const destination of destinations) hostSessions.forgetHost(destination)
    // not by who is shared with: with no group left that is everyone, and this Mac could never take them back
    if (macIds.length) notices.dropCopiesFrom((id) => macIds.includes(id))
}
/** The Macs with an entry here. One the group made an entry for is known by it before it answered once. */
function groupMacs(): GroupDirectMac[] {
    const entries = remoteHostStore.list().map((entry) => ({ id: entry.id, name: entry.name, destination: remoteHostDestination(entry.target) }))
    return hostCatalog.listedMacs().map((mac) => {
        const own = entries.filter((entry) => entry.destination !== null && mac.targets.includes(entry.destination))
        const made = mac.targets.flatMap((target) => aliasMac(target) ?? [])[0] ?? null
        return {
            id: mac.id ?? made, name: own[0]?.name ?? mac.name, host: mac.host, hostIds: own.map((entry) => entry.id), entries: own.map((entry) => ({ hostId: entry.id, destination: entry.destination! })), otherNames: own.slice(1).map((entry) => entry.name),
            reachable: mac.reachable, isFresh: mac.isFresh, appClosed: mac.apiOff, asOf: mac.asOf, mark: mac.groupMark, was: mac.was ?? (mac.id !== null && made !== mac.id ? made : null)
        }
    })
}
/** Settings › My Macs › Add a Mac: one ssh in a terminal of the window, and what it says goes to that window alone. */
const addMac = new AddMac({
    sshBinary: remoteSshBinary,
    controlDir: remoteSshControlDir,
    dir: groupDir(),
    knownHosts: path.join(os.homedir(), '.ssh', 'known_hosts'),
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    spawnPty: (file, args, size) => (require('node-pty') as typeof import('node-pty')).spawn(file, args, { name: 'xterm-256color', ...size, cwd: os.homedir(), env: process.env as Record<string, string> }),
    ask: (destination) => askOverSsh(destination, signInSsh),
    isOpen: (destination) => openOverSsh(destination, signInSsh),
    waitsForSignIn: (id) => macGroup.waitsForSignIn(id),
    signedInAgain: (id, hostKey, door, own) => macGroup.signedInAgain(id, hostKey, door, own),
    cannotAdd: () => macGroup.cannotAdd(),
    leftOut: () => macGroup.leftOut(),
    isInAnotherGroup: (id, group) => macGroup.isInAnotherGroup(id, group),
    me: () => hostCatalog.me,
    macs: () => {
        const members = macGroup.members()
        const direct = groupMacs()
        return members.map((id) => ({
            id, name: id === hostCatalog.me.id ? hostCatalog.me.name : direct.find((mac) => mac.id === id)?.name ?? macGroup.group?.rows.find((row) => row.id === id)?.name ?? 'A Mac',
            off: id !== hostCatalog.me.id && direct.find((mac) => mac.id === id)?.reachable !== true
        }))
    },
    confirm: (added, agreed) => macGroup.confirm([], added, agreed),
    onData: (data) => mainWindow?.webContents.send(MAC_SIGN_IN_CHANNEL, { data }),
    onSignedIn: (ok) => mainWindow?.webContents.send(MAC_SIGN_IN_CHANNEL, { signedIn: ok })
})
/** Where another Mac of the person's says who is in the group: written over ssh, never sent to the Control API. */
const toldFolder = new ToldFolder(
    path.join(groupDir(), 'told'),
    (told) => macGroup.take(told),
    process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_FOREIGN_SESSIONS_MS ? Number(process.env.CLIMANAGER_TEST_FOREIGN_SESSIONS_MS) : undefined
)
/** This Mac can be added from another one that has never been told of it: how it is reached is there to be read. */
function startSayingReach(): void {
    if (process.env.CLIMANGER_TEST_USERDATA && !process.env.CLIMANAGER_TEST_GROUP_SELF) return
    const read = (): void => void readOwnReach().catch((error) => console.warn('[group] could not read how this Mac is reached:', error))
    read()
    setInterval(read, REACH_AGAIN_MS).unref()
}
/** A test never reads the person's own folder. */
const startToldFolder = (): void => {
    if (!process.env.CLIMANGER_TEST_USERDATA || process.env.CLIMANAGER_HOME) toldFolder.start()
}
let sharedWorkTold: ReturnType<typeof setTimeout> | null = null
/** The windows read the lists again; the many changes of one exchange are one message. */
function tellSharedWork(): void {
    sharedWorkTold ??= setTimeout(() => {
        sharedWorkTold = null
        broadcast('shared-work-changed', null)
        tellSharedInbox()
    }, 50)
}
let inboxElsewhere = '[]'
/** The bell is told only when another Mac's part of it differs: a job that ran there reads nothing here. */
function tellSharedInbox(): void {
    if (!sharedInbox || (sharedInbox.idle && inboxElsewhere === '[]')) return
    const macs = hostCatalog.otherMacs()
    const theirs = sharedInbox.rows(macs)
    const now = JSON.stringify(theirs)
    if (now !== inboxElsewhere) {
        inboxElsewhere = now
        showInbox(undefined, theirs)
    }
    void sharedInbox.tell(macs)
}
sharedWorkChanged = (kind) => {
    sharedWorkRows.changed(kind)
    hostCatalog.ownChanged()
}
/** An edit of another Mac's item, asked of that Mac (decision 0034). */
const ownerCallsDeps: OwnerCallsDeps = {
    hostOf: (macId) => hostCatalog.hostOf(macId),
    nameOf: (macId) => hostCatalog.nameOf(macId),
    apiOn: () => controlApiServer.state().running,
    call: (host, request) => remoteControlApi.forward(host.target, host.name, { client: OWNER_CALLS_CLIENT, ...request, contentType: 'application/json' }),
    readAgain: (hostId) => hostCatalog.readNow(hostId)
}
const ownerCalls = new OwnerCalls(ownerCallsDeps)
const groupCalls = new OwnerCalls({ ...ownerCallsDeps, hostOf: (macId) => hostCatalog.groupHostOf(macId) })
/** Settings › Chat «Quick replies from» (decision 0042). */
const quickReplySource: QuickReplySource = new QuickReplySource({
    store,
    macs: () => liveRows(macGroup.group).filter(({ id }) => id !== hostCatalog.me.id).map(({ id, name }) => ({ id, name: hostCatalog.nameOf(id) ?? name })).sort((a, b) => a.name.localeCompare(b.name)),
    read: (macId, path) => groupCalls.read(macId, path),
    onChange: () => broadcast(QUICK_REPLY_SOURCE_CHANNEL, null)
})
const otherMacResources = new OtherMacResources({
    read: (macId, path) => ownerCalls.read(macId, path),
    nameOf: (macId) => hostCatalog.nameOf(macId) || 'That Mac'
})
const otherMacTextHooks = new OtherMacTextHooks({
    read: (macId, path) => ownerCalls.read(macId, path),
    nameOf: (macId) => hostCatalog.nameOf(macId) || 'That Mac'
})
sharedInbox = new SharedInbox({
    store,
    copies: () => hostCatalog.items('inbox').filter((entry) => !entry.own),
    macs: () => hostCatalog.otherMacs(),
    ask: (macId, request) => ownerCalls.ask(macId, request)
})
const sharedLoops = new SharedLoops({ ask: (macId, request) => ownerCalls.ask(macId, request) })
const sharedChecklists = new SharedChecklists({
    ask: (macId, request) => ownerCalls.ask(macId, request),
    read: (macId, path) => ownerCalls.read(macId, path),
    copies: () => hostCatalog.items('checklist').filter((entry) => !entry.own),
    hostName: (macId) => hostCatalog.hostsOf(macId)[0]?.name
})

function listClosedHere(): ClosedHereSession[] {
    const removed = [...hostSessions.runningClosed(), ...foreignSessions.runningClosed()]
    if (!removed.length) return []
    const shown = allSessionIds()
    const rows: ClosedHereSession[] = []
    for (const { id, name, host, mac } of removed) {
        if (shown.has(id) || endedSessions.holds(id)) continue
        shown.add(id)
        rows.push({ id, name, host, mac })
    }
    return rows
}

let lastClosedHere = '[]'
function notifyClosedHere(): void {
    const current = JSON.stringify(listClosedHere())
    if (current === lastClosedHere) return
    lastClosedHere = current
    broadcast('closed-here-changed', null)
}

const restoringHere = new Map<string, Promise<ClosedHereResult>>()
function restoreClosedHere(id: string): Promise<ClosedHereResult> {
    const pending = restoringHere.get(id)
    if (pending) return pending
    const result = restoreRemoved(id).finally(() => restoringHere.delete(id))
    restoringHere.set(id, result)
    return result
}

async function restoreRemoved(id: string): Promise<ClosedHereResult> {
    if (endedSessions.holds(id)) return 'waiting'
    if (sessionById(id)) return true
    const owners = hostCatalog.sessionMacs(id)
    const foreign = foreignSessions.settings()
    if (foreign.enabled && foreign.dismissed.includes(id)) owners.push(hostCatalog.me.id)
    if (hostSessions.multipleOwners(id, owners)) return 'duplicate'
    const row = hostSessions.runningClosed().find(s => s.id === id)
    if (!row && !foreign.dismissed.includes(id)) return 'unavailable'
    const opened = row ? showOwnerSession(row.mac, id, row.target) : foreignSessions.restore(id)
    const ok = await opened.catch(() => false)
    if (endedSessions.holds(id)) return 'waiting'
    if (ok || sessionById(id)) return true
    return listClosedHere().some(s => s.id === id) ? false : 'unavailable'
}

async function sessionLinkTargets(): Promise<SessionLinkTargets> {
    await Promise.all([hostSessions.tick(false), foreignSessions.tick()])
    const catalog = hostCatalog.state().hosts
    const foreign = foreignSessions.settings()
    const waiting = endedSessions.ids()
    const ids = [...allSessionIds(), ...waiting, ...listClosedHere().map(row => row.id), ...hostSessions.unavailable(),
        ...(foreign.enabled ? foreign.dismissed : []), ...catalog.flatMap(host => host.rows.map(row => row.id))]
    return { ids, waiting, incomplete: hostSessions.incomplete || (foreign.enabled && foreignSessions.incomplete) || catalog.some(h => h.unreachable) }
}

/** A session of another Mac, by whichever of its names here it came: true once it is in the list. */
async function showOwnerSession(macId: string, sessionId: string, removedAt?: string): Promise<boolean> {
    if (removedAt) return hostSessions.restore(removedAt, sessionId)
    if (hostCatalog.hostsOf(macId).some((host) => sessionById(sessionId)?.remote?.host === host.target)) return true
    const target = hostCatalog.hostOf(macId)
    return !!target && target.reachable && showHostSession(target.host, sessionId, REMOTE_BOT_SHOW_MS)
}
const sharedCrons = new SharedCrons({
    ask: (macId, request) => ownerCalls.ask(macId, request),
    read: (macId, path) => ownerCalls.read(macId, path),
    nameOf: (macId) => hostCatalog.nameOf(macId) || 'That Mac',
    show: (macId, sessionId) => showOwnerSession(macId, sessionId)
})
const hostSessionKeeper = new HostSessionKeeper({
    hostOf: (sessionId) => {
        const session = sessionById(sessionId)
        const target = session?.remote?.hostOwned ? session.remote.host : null
        if (!target) return null
        const macId = hostCatalog.reached().find((id) => hostCatalog.hostsOf(id).some((host) => host.target === target)) ?? null
        return { macId, name: (macId && hostCatalog.nameOf(macId)) || remoteHostLabel(target), hidden: session?.hostHidden === true }
    },
    read: (macId, path) => ownerCalls.read(macId, path),
    ask: (macId, request) => ownerCalls.ask(macId, request),
    kept: (sessionId) => {
        const target = sessionById(sessionId)?.remote?.host
        if (target) void controlApiService.refreshHostMetadata(target)
    },
    notKept: (sessionId, why, sure) => {
        console.warn(`[phone] ${sure ? 'a background session on another Mac may still be closed there' : 'another Mac could not be asked whether Autocron opened a session'} (${sessionId.slice(0, 8)}): ${why}`)
        terminalEventLog.record(sessionId, 'phone-input', sure ? 'its Mac was not told to keep this session open' : 'its Mac could not be asked whether Autocron opened this session')
    }
})
const groupPeers: import('./plugins/PluginGroupInstall').PluginGroupDeps = {
    me: () => hostCatalog.me.id,
    group: currentHookGroup,
    isAt: (id, target) => macGroup.isAt(id, target),
    apiOn: () => controlApiServer.state().running,
    hostOf: id => hostCatalog.groupHostOf(id),
    nameOf: id => hostCatalog.nameOf(id),
    call: (host, request) => remoteControlApi.forward(host.target, host.name, request)
}
const hookShare: TextHookShareService = new TextHookShareService({
    ...groupPeers, hooks: textHooks,
    onChange: () => broadcast(TEXT_HOOKS_CHANNEL, null)
})
noticeShare = new NoticeShare({
    store: notices,
    readOwner: (macId, path) => ownerCalls.read(macId, path),
    me: () => hostCatalog.me,
    macs: () => hostCatalog.listedMacs().map((mac) => ({ ...mac, outside: !hostCatalog.inRange(mac.id ?? '') })),
    apiOn: () => controlApiServer.state().running,
    typing: (id, targets) => noticeDelivery?.typing(id, targets) === true,
    call: (host, path, body) => remoteControlApi.forward(host.target, host.name, { method: 'POST', path, body: Buffer.from(JSON.stringify(body)), contentType: 'application/json', client: OWNER_CALLS_CLIENT }),
    tickMs: process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_FOREIGN_SESSIONS_MS ? Number(process.env.CLIMANAGER_TEST_FOREIGN_SESSIONS_MS) : undefined
})
terminalManager.setLocalClaudeAccount((id) => localClaudeAccountFor(sessionById(id), localClaudeAccount.current()))
/** A session that runs on another Mac's daemon, shown here (0024 slice 3b): true once it is in the list. */
async function showHostSession(host: HostSessionsHost, sessionId: string, waitMs: number): Promise<boolean> {
    // under whichever of that Mac's names looked first
    const shown = (): boolean => hostCatalog.lastNamesOf(host.target).includes(sessionById(sessionId)?.remote?.host ?? '')
    const deadline = Date.now() + waitMs
    endedSessions.undo(sessionId)
    hostSessions.reveal(host.target, sessionId)
    let nextLook = Date.now() + REMOTE_BOT_LOOK_AGAIN_MS
    while (!shown() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        if (Date.now() >= nextLook) {
            nextLook = Date.now() + REMOTE_BOT_LOOK_AGAIN_MS
            void hostSessions.tick()
        }
    }
    return shown()
}
// The bots of each Remote host that runs CLI Manager, read from its Control API for the sidebar's Bots section and
// opened there on a press; the session then shows here by slice 3b (decision 0027, 2026-12-19).
const remoteBots = new RemoteBots({
    hosts: () => hostSessionsHosts(remoteHostStore.list()),
    call: async (host, request) => {
        const answer = await remoteControlApi.forward(host.target, host.name, {
            method: request.method,
            path: request.path,
            client: REMOTE_BOTS_CLIENT,
            ...(request.body !== undefined ? { body: Buffer.from(JSON.stringify(request.body)), contentType: 'application/json' } : {})
        })
        return { status: answer.status, body: answer.body }
    },
    apiOn: () => controlApiServer.state().running,
    noteBotSession: (host, name, sessionId) => noteRemoteBotSession(host, name, sessionId),
    show: (host, sessionId, waitMs) => showHostSession(host, sessionId, waitMs),
    copiesAt: (host) => hostCatalog.bots.at(host),
    macAt: (target) => hostCatalog.macRunning({ host: target })
})
// ---------------------------------------------------------------------------
// Autocron (Loop tab › Autocron, Control API /v1/crons): jobs CLI Manager starts on a
// schedule — a new agent session, or a prompt typed into a promoted /loop. See CronService.
// ---------------------------------------------------------------------------
const sendCronState = (): void => {
    if (loopPageActive) sendToLoopPage(CRON_CHANNELS.update_broadcast, cronService.state())
}
const cronStore = new CronStore(store, () => {
    sharedWorkChanged('cron')
    sendCronState()
})
/** How long a main window opened for Autocron may take to load before that run fails. */
const MAIN_WINDOW_LOAD_TIMEOUT_MS = 60_000
/** The load of a main window Autocron opened, while it is under way. */
let mainWindowLoading: Promise<void> | null = null
function ensureMainWindowForCron(): Promise<void> {
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindowLoading ?? Promise.resolve()
    createWindow({ hidden: true })
    const window = mainWindow as BrowserWindow | null
    if (!window) return Promise.reject(new Error('the main window could not be created'))
    const loading = waitForWindowLoad(window.webContents, MAIN_WINDOW_LOAD_TIMEOUT_MS)
    mainWindowLoading = loading
    void loading.catch(() => undefined).finally(() => {
        if (mainWindowLoading === loading) mainWindowLoading = null
    })
    return loading
}
/**
 * Autocron's «Open session» / «Resume» brings the main window forward. Not in headless tests: like every
 * other show() here, a test window must stay off the person's screen — shown and focused, it took their
 * keystrokes (a Space on the focused sidebar toggle flipped the view in a capture run, 2026-11-24).
 */
function bringMainWindowForward(): void {
    if (isTestHeadless || !mainWindow || mainWindow.isDestroyed()) return
    mainWindow.show()
    mainWindow.focus()
}
// ---------------------------------------------------------------------------
// Bots (decision 0027): a home folder each under the bots folder; the app keeps only which session is a
// bot's. Waking one types into that session, or opens one in its home (resume or a new conversation).
// ---------------------------------------------------------------------------
function storedWorkspaces(): Workspace[] {
    return (store.get('workspaces') as Workspace[] | undefined) ?? []
}
function presentSessionIds(): Set<string> {
    return new Set(storedWorkspaces().flatMap((w) => (w.sessions ?? []).map((s) => s.id)))
}
/** Bot `name` on `host` has session `sessionId` there and it is shown here: pairs under it follow the bot (decision 0027). */
function noteRemoteBotSession(host: { target: string; hostId: string }, name: string, sessionId: string): void {
    const present = presentSessionIds()
    if (!present.has(sessionId) || sessionById(sessionId)?.remote?.host !== host.target) return
    sessionRelations.noteBotSession(sessionId, remoteBotKey(host.hostId, name), present)
}
const localBotsRoot = () => botsRoot((store.get('settings') as UserSettings | undefined)?.botsFolder)
/** The middle square of a picture at `size` pixels. */
const shrinkPicture: ShrinkPng = (png, size) => {
    const image = nativeImage.createFromBuffer(png)
    if (image.isEmpty()) return null
    const { width, height } = image.getSize()
    const side = Math.min(width, height)
    return image
        .crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
        .resize({ width: size, height: size, quality: 'best' })
        .toPNG()
}
function botListing(workspaces: Workspace[], homeWorkspacePaths = botHomeWorkspaceFinder(workspaces)) {
    return {
        sessions: botSessionsIn(workspaces),
        itemCounts: botItemCounter(() => checklists.items({ open: true })),
        homeWorkspacePaths
    }
}
const botService: BotService = new BotService({
    root: localBotsRoot,
    shrinkPicture,
    sessions: () => botSessionsIn(storedWorkspaces()),
    itemCounts: (name) => botItemCounter(() => checklists.items({ assignee: { kind: 'bot', name }, open: true }))(name),
    listing: () => botListing(storedWorkspaces()),
    send: async (sessionId, text, client, caller, guard) => {
        const result = await controlApiService.sendInput(sessionId, {
            text,
            submit: true,
            client,
            ...(caller ? { caller } : {}),
            refuseDraft: true,
            botPreamble: true,
            ...guard
        })
        return result.submitted !== false
    },
    open: async (input) => {
        const homeRegistered = ((store.get('workspaces') as Workspace[] | undefined) ?? []).some((w) => samePlace(w.path, input.path))
        const result = await controlApiService.openSession({
            path: input.path,
            command: input.command,
            name: input.name,
            ...(input.prompt ? { prompt: input.prompt } : {}),
            bot: input.bot,
            ...(input.preamble ? { botPreamble: true } : {}),
            role: 'lead',
            // a home is drawn in the sidebar's Bots section only, so it is filed in no workspace folder
            ...(homeRegistered ? {} : { folder: '' }),
            focus: false,
            client: input.client,
            ...(input.caller ? { caller: input.caller } : {}),
            promptGuard: { refuseDraft: true, ...input.guard }
        })
        // a resume: its conversation is stored once the terminal has started (its resume command already typed), so the
        // Chat reads it at once instead of after the registry sync finds the agent
        if (input.conversation && result.terminalStarted) {
            persistDetectedSession({ terminalId: result.session.id, cliSessionId: input.conversation.id, cliToolName: input.conversation.agent, baseCommand: input.conversation.command, claudeConfigDir: claudeHomeOf(input.conversation) })
        }
        return {
            sessionId: result.session.id,
            terminalStarted: result.terminalStarted,
            promptSent: result.promptSent,
            note: result.note,
            ...(result.promptRefused ? { promptRefused: result.promptRefused } : {})
        }
    },
    resumeCommand: async (agent, id, command, claudeConfigDir) => {
        const resume = botResumeCommand(agent, id, command ?? agent)
        return agent === 'claude' ? inClaudeHome(resume, claudeHomeOf({ claudeConfigDir }), (name) => cliSessionTracker.resolveAlias(name)) : resume
    },
    homeWorkspacePaths: (home) => botHomeWorkspaceFinder(storedWorkspaces())(home),
    assign: (sessionId, bot) => {
        controlApiService.assignSessionBot(sessionId, bot)
        if (bot === null) sessionRelations.unnoteBotSession(sessionId)
    },
    parkBotChildren: (sessionId) => sessionRelations.forget(sessionId, { present: presentSessionIds() }),
    sessionStarted: (bot, sessionId) => {
        if (sessionById(sessionId)?.bot !== bot) return
        sessionRelations.noteBotSession(sessionId, localBotKey(bot), presentSessionIds())
    },
    exited: (sessionId) => terminalMirror.hasExited(sessionId),
    close: (sessionId) => void controlApiService.closeSession(sessionId),
    endWaiting: (bot) => endedSessions.finishWhere((session) => session.bot === bot),
    ensureWindow: () => ensureMainWindowForCron()
})

// Observe a local Claude resume independently of the open or wake that requested it.
terminalManager.events.on('startCommandTyped', async (id, command) => {
    const resume = command?.match(/(?:^|\s)--resume\s+([a-f0-9-]{36})(?=\s|$)/i)?.[1]
    if (!resume) return
    const session = sessionById(id)
    if (!session?.bot || session.remote || session.botPreamble || (session.cliToolName && session.cliToolName !== 'claude')) return
    const rejected = () => terminalMirror.logicalTail(id, 12).some(line => line.trim() === `No conversation found with session ID: ${resume}`)
    if (rejected()) return
    let seen = false, stopped = false
    const stop = (key: string) => { if (key === id) stopped = true }
    const off = terminalMirror.onParsed(key => {
        if (key !== id) return
        if (terminalMirror.showsComposer(id)) stop(id)
        else seen ||= rejected()
    })
    terminalManager.events.on('replaced', stop)
    try {
        const until = Date.now() + 60_000
        while (!stopped && Date.now() < until && terminalManager.isAlive(id)) {
            await new Promise(resolve => setTimeout(resolve, 250))
            if (!seen || stopped || !(await controlApiService.onlyShellLeft(id))) continue
            if (!stopped && terminalManager.isAlive(id) && botService.retireMissingConversation(session.bot, id, resume)) {
                broadcast('session-restore-blocked', { sessionId: id, message: 'Claude could not find the previous conversation. Open the bot again to start a new one.' })
            }
            break
        }
    } catch { console.warn('[bots] Could not archive a missing conversation.') }
    finally {
        off()
        terminalManager.events.off('replaced', stop)
    }
})

const botWebhooks = new BotWebhooks({
    dir: join(app.getPath('userData'), 'bot-webhooks'),
    root: localBotsRoot,
    reservedPorts: () => {
        const settings = store.get('settings') as UserSettings | undefined
        return [settings?.controlApi?.port ?? DEFAULT_CONTROL_API.port, settings?.phone?.port ?? DEFAULT_PHONE.port]
    },
    wake: async (bot, text, stillWanted) => (await botService.wake(bot, text, 'webhook', { client: 'webhook' }, { stillWanted })).promptSent,
    changed: () => broadcast('bot-webhooks-changed', null)
})
const OPENED_SHELL_LOOK_MS = 5000
/** In a session another one gave work to. A look that fails or takes too long is «cannot tell». */
const onlyShellLeftThere = (id: string): Promise<boolean> =>
    Promise.race([controlApiService.onlyShellLeft(id).catch(() => false), delay(OPENED_SHELL_LOOK_MS, false, { ref: false })])
/** A hidden Autocron session that can be closed: its conversation can be resumed, and nothing in it waits on the person. */
const closableCronSession = (sessionId: string): { found: TerminalSession; agent: CronRunConversation['agent']; id: string } | null => {
    const found = ((store.get('workspaces') as Workspace[] | undefined) ?? [])
        .flatMap((w) => w.sessions ?? []).find((s) => s.id === sessionId)
    const agent = found?.cliToolName
    if (!found?.cliSessionId || (agent !== 'claude' && agent !== 'codex') || !CONVERSATION_ID.test(found.cliSessionId)) return null
    return controlApiService.hasDraft(sessionId, agent) || controlApiService.waitsOnPerson(sessionId) ? null : { found, agent, id: found.cliSessionId }
}
const cronService: CronService = new CronService({
    store: cronStore,
    hasFolder: (folder) => {
        try {
            return statSync(folder, { throwIfNoEntry: false })?.isDirectory() === true
        } catch {
            return true
        }
    },
    bots: {
        wake: (name, prompt) => botService.wake(name, prompt, 'autocron', { client: 'autocron' }),
        exists: (name) => botService.exists(name),
        lookup: () => botService.lookup(),
        tidy: {
            print: (name) => botService.tidyDraftPrint(name),
            prompt: (name) => botService.tidyPrompt(name),
            state: (name, since, before) => botService.tidyRunState(name, since, before),
            apply: (name, input) => botService.tidyMemory(name, input)
        }
    },
    openSession: async (input) => {
        const result = await controlApiService.openSession({ ...input, focus: false, client: 'autocron' })
        return { sessionId: result.session.id, terminalStarted: result.terminalStarted, promptSent: result.promptSent, note: result.note }
    },
    background: {
        hiddenSessionIds: () => controlApiService.hiddenSessionIds(),
        recentTurns: async (sessionId) => (await conversationService.getConversation(sessionId, FINISHED_ANSWER_TURNS)).turns,
        state: (sessionId) => {
            if (!terminalMirror.has(sessionId)) return { kind: 'gone' }
            if (terminalMirror.hasExited(sessionId)) return { kind: 'idle', since: terminalMirror.lastOutputAt(sessionId) }
            // nobody sees a background session: one whose old screen was read could wait unheard, or be closed while it works
            const behindSince = terminalMirror.behindSince(sessionId)
            if (behindSince !== null) return Date.now() - behindSince < UNREAD_SCREEN_ASK_MS ? { kind: 'working' } : { kind: 'question', question: 'its screen cannot be read — look in its Terminal' }
            const screen = terminalMirror.screenStatus(sessionId)
            if (screen.busy) return { kind: 'working' }
            if (screen.question) return { kind: 'question', question: screen.question }
            // a background shell or agent the screen counts is still work in progress
            if (screenBackground(terminalMirror.screen(sessionId))) return { kind: 'working' }
            // a finished line being typed is half in its box: not words the person left
            if (conversationService.isTyping(sessionId)) return { kind: 'working' }
            return { kind: 'idle', since: terminalMirror.lastScreenChangeAt(sessionId) ?? terminalMirror.lastOutputAt(sessionId) }
        },
        discard: async (sessionId) => conversationService.hasConversation(sessionId) !== true && controlApiService.closeIfUntouched(sessionId),
        reveal: (sessionId) => void controlApiService.revealSession(sessionId),
        hasDelegatedWork: async (sessionId) => {
            if (!finishedSessions || !closableCronSession(sessionId) || terminalMirror.hasExited(sessionId)) return false
            const ended = await finishedSessions.delegatedToEnded(sessionId, onlyShellLeftThere)
            const opened = sessionRelations.list().filter((r) => r.from === sessionId && r.kind === 'opened' && !r.anchor && !r.fromReplyThread && !r.standIn)
            return finishedSessions.delegatedTo(sessionId).some((id) => !ended.includes(id))
                || finishedSessions.openedWorkGoesOn(opened.map((r) => r.to), onlyShellLeftThere)
        },
        agentStillThere: async (sessionId) => (await terminalManager.foregroundKind(sessionId)).kind !== 'shell',
        close: (sessionId) => {
            const closable = closableCronSession(sessionId)
            const asked = inbox.list({ unreadOnly: true }).some((r) => r.sessionId === sessionId && r.client !== 'autocron' && (r.kind === 'login' || r.kind === 'question'))
            if (!closable || asked) return null
            const { found, agent, id } = closable
            const conversation: CronRunConversation = {
                agent, id, cwd: found.cwd, name: found.name,
                ...(found.cliCommand ? { command: savedCommandOf(found) ?? found.cliCommand } : {}),
                ...(claudeHomeOf(found) ? { claudeConfigDir: claudeHomeOf(found) } : {})
            }
            controlApiService.closeSession(sessionId)
            return conversation
        },
        resume: async (conversation, quiet) => {
            await ensureMainWindowForCron()
            const result = await controlApiService.openSession({
                path: conversation.cwd,
                command: await agentResumeCommand(conversation.agent, conversation.id, conversation.command, claudeHomeOf(conversation)),
                name: conversation.name,
                focus: !quiet,
                focusByPerson: true,
                client: 'autocron'
            })
            if (!quiet) bringMainWindowForward()
            return result.session.id
        },
        askPerson: (sessionId, text) => {
            inbox.add({ sessionId, kind: 'question', text, client: 'autocron' })
        }
    },
    ...(process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_CRON_TIMING
        ? { timing: (() => {
            const [tickMs, idleCloseMs] = process.env.CLIMANAGER_TEST_CRON_TIMING.split(',').map(Number)
            return { tickMs: tickMs > 0 ? tickMs : undefined, idleCloseMs: idleCloseMs >= 0 ? idleCloseMs : undefined }
        })() }
        : {}),
    loops: () => loopManager.getState(),
    loopGeneration: (id) => controlApiService.controlGeneration(id),
    typeIntoLoop: (terminalId, text, pty, generation) =>
        controlApiService.typeIntoLoop(terminalId, text, loopManager.getState().sessions.find((s) => s.terminalId === terminalId)?.cliToolName, pty, generation),
    hasTerminal: (terminalId) => terminalManager.hasTerminal(terminalId),
    attachedPty: (terminalId) => terminalManager.attachedPty(terminalId),
    loopRefusal: async (terminalId) => {
        if (terminalMirror.hasExited(terminalId)) return 'the shell in the loop terminal has exited'
        // null = the shell itself is in front; 'unknown' (ps could not answer) is let through
        if ((await terminalManager.foregroundProgram(terminalId)) === null) {
            return 'the agent in the loop has exited — only the shell is left, so the prompt was not typed'
        }
        if (!(await terminalMirror.flush(terminalId))) return LOOP_TYPE_NOTES.behind
        if (terminalMirror.showsAwaitingInput(terminalId)) {
            return 'the loop is showing a question or menu, where Enter would pick the highlighted option — answer it in the Loop tab'
        }
        return null
    },
    // New sessions are spawned by the main window's renderer, so it has to exist — hidden: a
    // scheduled run must not pull a window the person closed in front of them (the dock icon
    // shows it, see 'activate'). Runs that start together share one load; a load that fails or
    // hangs rejects, so that run fails instead of holding the shared tick.
    ensureMainWindow: () => ensureMainWindowForCron(),
    apiOn: () => getControlApiSettings().enabled,
    notify: (title, body) => {
        if (isTestHeadless || !Notification.isSupported()) return
        new Notification({ title, body }).show()
    },
    focusSession: (sessionId, terminal) => {
        if (loopManager.getState().sessions.some((s) => s.terminalId === sessionId)) {
            // the Loop tab, on that loop's terminal (it was the Loop window)
            return showLoopPage(sessionId)
        }
        try {
            controlApiService.focusSession(sessionId, 'autocron', undefined, { byPerson: true, ...(terminal ? { terminal } : {}) })
            bringMainWindowForward()
            return true
        } catch {
            return false
        }
    }
})

const controlApiServer = new ControlApiServer({
    service: controlApiService,
    crons: cronService,
    queues: statusService,
    store,
    appVersion: app.getVersion(),
    terminalHostLogin: () => terminalHostLogin.state
})

// Chat dictation (the mic button): the Swift helper built by scripts/build-dictation.cjs.
// Tests point CLIMANAGER_DICTATION_HELPER at a fake one — honored only outside a packaged release.
const dictationHelperPath = (): string | null => {
    const override = process.env.CLIMANAGER_DICTATION_HELPER
    if (override && (!app.isPackaged || process.env.CLIMANGER_TEST_USERDATA)) return override
    return app.isPackaged
        ? path.join(process.resourcesPath, 'dictation', 'climanager-dictation')
        : path.join(app.getAppPath(), 'native', 'dictation', 'bin', 'climanager-dictation')
}
// Settings › Chat view › Keep dictation log (default off, decision 0012): this Mac only, never in a report.
const dictationLog = new DictationLog({
    dir: path.join(app.getPath('userData'), 'dictation-log'),
    settings: () => {
        const chat = (store.get('settings') as UserSettings | undefined)?.chat
        const enabled = chat?.dictationLog === true
        return { enabled, audio: enabled && chat?.dictationLogAudio === true }
    },
    homeDir: os.homedir()
})
const dictation = new DictationService({
    helperPath: dictationHelperPath,
    recorder: dictationLog,
    locale: () => (store.get('settings') as UserSettings | undefined)?.chat?.dictationLocale,
    send: (owner, event) => {
        const target = webContents.fromId(owner)
        if (target && !target.isDestroyed()) target.send('dictation-event', event)
    }
})

// Chat view: a session's conversation read from the agent's own transcript file, plus
// what its screen says (working, a question menu). Watches only sessions a view is open on.
const claudeConfigDir = (): string => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
const codexHome = (): string => process.env.CODEX_HOME || path.join(os.homedir(), '.codex')
/** Antigravity CLI's data folder — ANTIGRAVITY_APP_DATA_DIR is agy's own override (as ovis reads it) */
const agyHome = (): string => process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity-cli')
/** The ledger a stored agy conversation reads from (TranscriptReader.locateAgy). */
const agyConversationExists = (id: string): boolean =>
    /^[0-9a-f-]{36}$/i.test(id) && existsSync(path.join(agyHome(), 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'))
/** OpenCode's store, as OpenCode resolves it from the app's environment (OPENCODE_DB · XDG_DATA_HOME). */
const opencodeStore = (): string | null => opencodeDatabasePath(process.env, os.homedir())
const remoteFiles = new RemoteFiles({
    dir: path.join(app.getPath('userData'), 'remote-files'),
    controlDir: remoteSshControlDir,
    ...(process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_SSH ? { sshBinary: process.env.CLIMANAGER_TEST_SSH } : {}),
    session: (sessionId) => controlApiService.remoteFileSession(sessionId),
    mentioned: (sessionId, cwd) => conversationService.remoteMentionedPaths(sessionId, cwd)
})

let liveClaudeConversation: (terminalId: string) => string | null = () => null
let knownClaudeHomes = (): string[] => [claudeConfigDir()]
/** …of a session the Claude sessions in memory hold (`claudeSessionFor`). */
const claudeConfigDirFor = (sessionId?: string): string => claudeHomeOf(sessionId === undefined ? undefined : claudeSessionFor(sessionId)) ?? claudeConfigDir()

const remoteCommandOptions = (id: string): RemoteCommandsOptions | undefined => {
    const remote = sessionById(id)?.remote
    const conversation = remote?.conversation
    if (conversation?.agent === 'opencode') return { cwd: remote?.cwd }
    if (conversation?.agent !== 'codex') return undefined
    const copy = remoteTranscripts.fileFor(conversation.id, id)
    const cwd = remoteTranscripts.codexCwdOf(id) ?? (copy && codexRolloutCwd(copy)) ?? remote?.cwd
    return { agent: 'codex', cwd, codexHome: remoteTranscripts.codexHomeOf(id) }
}

const chatReader: TranscriptReader = new TranscriptReader({ claudeConfigDir: claudeConfigDirFor, codexHome, agyHome, opencodeStore, pinnedFile: (id, key) => remoteTranscripts.fileFor(id, key) })

const conversationService: ConversationService = new ConversationService({
    planFolder: (id) => path.join(claudeConfigDirFor(id), 'plans'),
    liveConversation: (id) => liveClaudeConversation(id),
    session: (id) => {
        const workspaces = (store.get('workspaces') as Workspace[] | undefined) ?? []
        for (const workspace of workspaces) {
            const session = workspace.sessions?.find((s) => s.id === id)
            if (session?.remote) {
                // its agent and transcript are on the host: the conversation found there, read from the copy
                const conversation = session.remote.conversation
                return { remoteHost: session.remote.host, name: session.name, ...(conversation ? { cliToolName: conversation.agent, cliSessionId: conversation.id } : {}) }
            }
            if (session) {
                return {
                    cwd: session.cwd || workspace.path,
                    cliSessionId: session.cliSessionId,
                    cliToolName: sessionAgentName(session),
                    cliCommand: savedCommandOf(session),
                    claudeConfigDir: claudeHomeOf(session),
                    name: session.name,
                    ...(session.bot ? { bot: session.bot } : {})
                }
            }
        }
        return null
    },
    reader: chatReader,
    listCommands: createChatCommandLister({ home: os.homedir(), xdgConfigHome: process.env.XDG_CONFIG_HOME, claudeConfigDir, codexHome, agyHome }, (asked) => folderReads.commands(asked)),
    remoteCommands: {
        read: (id) => {
            const host = sessionById(id)?.remote?.host
            if (!host) return Promise.resolve({ commands: [] })
            return remoteSessions.states()[id] === 'connected'
                ? remoteCommands.forHost(host, remoteCommandOptions(id))
                : Promise.resolve(RemoteCommands.notConnected(host))
        },
        cached: (id) => {
            const host = sessionById(id)?.remote?.host
            return host ? remoteCommands.peek(host, remoteCommandOptions(id)) : []
        },
        key: (id) => {
            const host = sessionById(id)?.remote?.host
            return host && RemoteCommands.keyOf(host, remoteCommandOptions(id))
        }
    },
    home: os.homedir(),
    mirror: terminalMirror,
    hasTerminal: (id) => terminalManager.hasTerminal(id),
    awaitsNewShell: (id) => terminalManager.awaitsNewShell(id),
    // words for the agent wait for no shell that is still starting
    writeInput: (id, data) => terminalManager.hasTerminal(id) && terminalManager.writeInput(id, data),
    get typing() { return controlApiService.typing },
    get cardAnsweredAt() { return controlApiService.cardAnsweredAt },
    attachedPty: (id) => terminalManager.attachedPty(id),
    inputRefusal: (id) => remoteRefusal(id),
    catchingUpWith: (id) => {
        const remote = remoteTranscripts.behind(id) ? sessionById(id)?.remote : undefined
        // a host out of reach has its own words over the Chat
        if (!remote || hostCatalog.inputRefusal(remote) || remoteSessions.inputRefusal(id)) return undefined
        return remoteHostLabel(remote.host)
    },
    remoteBotName: (id) => {
        const remote = sessionById(id)?.remote
        return remote?.hostOwned ? remoteBots.botOf(remote.host, id) : undefined
    },
    type: async (id, text, allowed, agent, options) => {
        // another Mac's bot on a new conversation (decision 0027, 2026-12-19): its first message goes through that
        // Mac's wake, so its BotService puts the preamble in front and keeps the conversation as the bot's last
        const remote = sessionById(id)?.remote
        const owed = remote?.hostOwned ? remoteBots.owedPreamble(remote.host, id) : null
        if (!owed) return controlApiService.typeForChat(id, text, allowed, agent, options)
        if (options?.allowedBeforeWrite?.() === false) throw new ControlApiError(409, 'superseded', 'This notice no longer applies.')
        if (allowed && !allowed()) throw new ControlApiError(401, 'revoked', 'This device was disconnected from the Mac.')
        try {
            return await remoteBots.sendOwed(owed, id, text)
        } catch (error) {
            if (error instanceof RemoteApiError) throw new ControlApiError(error.status, error.code, error.message, error.details)
            throw error
        }
    },
    // a queued message goes only to the program it was queued for (F03). A remote session's front
    // program here is the ssh launcher for as long as it lives: the agent is the host's, one id for it
    agentProcess: (id) => (sessionById(id)?.remote ? Promise.resolve('remote') : terminalManager.foregroundProgram(id)),
    agentAgeSeconds: (id, group) => (sessionById(id)?.remote ? Promise.resolve(null) : processAgeSeconds(group)),
    shellAgeSeconds: (id) => {
        const pid = sessionById(id)?.remote ? undefined : terminalManager.shellPid(id)
        return pid === undefined ? Promise.resolve(null) : processAgeSeconds(String(pid))
    },
    resolveAlias: (name) => cliSessionTracker.resolveAlias(name),
    openFork: (input) => controlApiService.openFork(input),
    markApiTurns: (sessionId, turns, agent) => apiInputs.mark(sessionId, turns, sessionNameOf, agent, hostApiInputs.entriesFor(sessionId, turns)),
    hostApiInputsKnown: (sessionId) => hostApiInputs.known(sessionId),
    retryHostApiInputs: (sessionId) => hostApiInputs.retryFailed(sessionId),
    markApiTurnsForSnapshot: async (sessionId, turns, agent) =>
        apiInputs.mark(sessionId, turns, sessionNameOf, agent, await hostApiInputs.entriesBeforeShowing(sessionId, turns)),
    // a reply thread (threadSessionIds' rule): its first Chat message gets the work-session brief (fb-1204 a71d6af7)
    threadForkedAt: (id) => sessionRelations.list().find((r) => r.to === id && !r.dismissed && r.kind === 'opened' && r.anchor)?.at ?? null,
    onChange: (sessionId, revision) => {
        broadcast('conversation-changed', { sessionId, revision })
        phoneConversationListeners.emit(sessionId, revision)
    }
})
noticeDelivery = new NoticeDelivery({
    store: notices,
    sessions: noticeSessionInfos,
    macs: () => noticeShare?.macs() ?? [],
    attempt: (sessionId, text, quietMs, allowedBeforeWrite) => conversationService.deliverNotice(sessionId, text, quietMs, { allowedBeforeWrite }),
    holding: () => quitPhase === 'ending' || quitPhase === 'ended',
    // the Chat shows the line as a notice, not as something the person typed there
    onTyped: (sessionId, text, at, notice) => {
        const windowNotice = !notice.origin && !notice.createdBy && notice.windowVersion === notice.updatedAt
        const callerId = !notice.origin && notice.createdAt === notice.updatedAt ? notice.createdBy : undefined
        if (!windowNotice) controlApiService.noteWorkInput(sessionId, callerId)
        noteApiInput(sessionId, text, { client: 'notice', callerId, ...(windowNotice ? { windowNotice: true } : {}) }, at)
    },
    ...(process.env.CLIMANGER_TEST_USERDATA && Number(process.env.CLIMANAGER_TEST_NOTICE_TICK_MS) > 0
        ? { tickMs: Number(process.env.CLIMANAGER_TEST_NOTICE_TICK_MS) }
        : {})
})

const FINISHED_ANSWER_TURNS = 20
/** How old a process list may be for a screen that has not changed since. */
const SHELLS_LOOK_MS = 30_000
const openConversation = (id: string): string | undefined => liveClaudeConversation(id) ?? sessionById(id)?.cliSessionId
const finishedActivity = (id: string): FinishedActivity => {
    if (terminalMirror.hasExited(id)) return 'exited'
    if (!terminalManager.hasTerminal(id) || agentStarts.awaitsFirstPrompt(id)) return 'starting'
    const screen = terminalMirror.screenStatus(id)
    const hook = shownHookStatus(id)
    if (screen.question !== null || hook?.awaitingInput) return 'asking'
    const idleBox = terminalMirror.showsIdleInputBox(id)
    if (screen.busy || hookSaysRunning(hook, { idleBox }, Date.now())) return 'busy'
    return screenBackground(terminalMirror.screen(id)) ? 'busy' : 'resting'
}
const testFinishedMs = (name: string): number | undefined =>
    (process.env.CLIMANGER_TEST_USERDATA && Number(process.env[name]) > 0 ? Number(process.env[name]) : undefined)
finishedSessions = new FinishedSessions({
    store,
    enabled: () => tellsParentWhenDone(store.get('settings') as UserSettings | undefined),
    session: (id) => {
        const session = sessionById(id)
        return session && {
            name: session.name,
            agent: chatAgentOf(sessionAgentName(session)) !== null,
            local: !session.remote && !session.fromOtherMac
        }
    },
    related: (parent, child) => sessionRelations.list().some((r) => r.from === parent && r.to === child && !r.anchor && !r.fromReplyThread),
    settle: (id) => terminalMirror.flush(id),
    activity: (id) => ({ state: finishedActivity(id), changedAt: terminalMirror.lastScreenChangeAt(id) ?? terminalMirror.lastOutputAt(id) }),
    waitsForAgents: (id) => terminalMirror.showsRunningAgents(id),
    queued: (id) => conversationService.hasQueuedWork(id),
    hostLost: (id) => terminalManager.awaitsNewShell(id),
    agentGone: async (id, changedAt) => (await terminalManager.shellsLeft(Math.min(SHELLS_LOOK_MS, Date.now() - changedAt))).has(id),
    conversation: openConversation,
    lastWords: async (id, since, givenIn) => {
        const { turns, conversationId, unavailable } = await conversationService.getConversation(id, FINISHED_ANSWER_TURNS)
        const current = !!conversationId && conversationId === openConversation(id) && !unavailable
        const answer = finishedAnswer(turns, since, !!givenIn && current && conversationId !== givenIn)
        const said = maskSecretLines([answer?.byApp ? answer.text : firstAnswerLine(answer?.text ?? '')], { homeDir: os.homedir(), username: currentUsername() }).lines.join(' ')
        const tool = sessionById(id)?.cliToolName
        const taskRuns = (tool === 'agy' && listsAgyTasks(terminalMirror.screen(id))) || (tool === 'codex' && listsCodexTasks(terminalMirror.screen(id)))
        return { text: said, ...(answer?.older && current ? { older: true } : answer?.error ? { error: true } : {}), ...(answer?.byApp ? { byApp: true } : {}), ...(taskRuns ? { taskRuns } : {}) }
    },
    attempt: (sessionId, text, quietMs, allowedBeforeWrite) => conversationService.deliverNotice(sessionId, text, quietMs, { appLine: true, allowedBeforeWrite }),
    onTyped: (parent, text, children, at) => {
        const only = children.length === 1 ? children[0] : undefined
        noteApiInput(parent, text, { ...(only ? { callerId: only, callerName: sessionNameOf(only) } : {}), client: FINISHED_CLIENT }, at)
    },
    tickMs: testFinishedMs('CLIMANAGER_TEST_FINISHED_TICK_MS'),
    quietMs: testFinishedMs('CLIMANAGER_TEST_FINISHED_QUIET_MS'),
    restoreGraceMs: testFinishedMs('CLIMANAGER_TEST_FINISHED_GRACE_MS')
})

// First-run checklist: its own store key, not `settings` (the welcome screen and Settings write that back whole)
const gettingStarted = new GettingStarted({
    load: () => store.get('gettingStarted'),
    save: (state) => store.set('gettingStarted', state),
    workspaces: () => (store.get('workspaces') as Workspace[] | undefined) ?? [],
    foregroundAgents: () => terminalManager.foregroundAgentKinds(),
    agentStarted: () => codexAwaitingFirstMessage.size > 0 || ((store.get('workspaces') as Workspace[] | undefined) ?? [])
        .some((w) => (w.sessions ?? []).some((s) => s.cliToolName === 'claude' || s.cliToolName === 'codex')),
    hasConversation: (id) => conversationService.hasConversation(id),
    controlApiRunning: () => controlApiServer.state().running,
    skillInstalled: () => isSkillInstalled()
})
const onboardingStore = new OnboardingStore({
    load: () => store.get('onboarding'),
    save: (state) => store.set('onboarding', state)
})
onboardingStore.noteExistingUser((store.get('settings') as UserSettings | undefined)?.hasCompletedOnboarding === true)
const skillInstaller = new SkillInstaller({
    shell: process.env.SHELL || '/bin/zsh',
    testMode: !!process.env.CLIMANGER_TEST_USERDATA,
    fake: process.env.CLIMANGER_TEST_USERDATA ? process.env.CLIMANAGER_SKILL_INSTALL_FAKE : undefined
})
// Tests never ask the person's shell: CLIMANAGER_AGENT_CLI_FAKE answers instead, and without it the answer is unknown
const agentCliChecker = new AgentCliChecker(process.env.CLIMANGER_TEST_USERDATA
    ? async () => parseAgentCliFake(process.env.CLIMANAGER_AGENT_CLI_FAKE ?? '')
    : () => checkAgentClis(process.env.SHELL || '/bin/zsh'))

// The same connection checks serve desktop IPC and the authenticated Control API.
const agentConversations = new AgentConversations({
    sessions: () => ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((w) =>
        w.sessions.map((s) => ({ ...s, cwd: s.cwd || w.path }))),
    foreground: (id) => terminalManager.foregroundAgent(id),
    resolveAlias: (name) => cliSessionTracker.resolveAlias(name),
    beforeConnect: (id) => {
        if (pendingSessionRestores.has(id)) throw new AgentConversationError(409, 'input_busy', 'Session restoration is still preparing. Wait before connecting.')
    },
    beforeLink: (conversationId) => endedSessions.finishWhere((session) => session.cliSessionId?.toLowerCase() === conversationId.toLowerCase()),
    beforeResume: async (id) => {
        if (!(await terminalMirror.flush(id))) throw new AgentConversationError(409, SCREEN_BEHIND_CODE, "This app's copy of the screen has not caught up with the terminal, so nothing was typed. Look at the Terminal and resume the conversation there.")
        if (terminalMirror.showsAwaitingInput(id)) throw new AgentConversationError(409, 'awaiting_input', 'Answer the question in Terminal before resuming a conversation.')
        const pending = cliSessionTracker.getPendingInput(id)
        const continued = terminalMirror.hasContinuationPrompt(id)
        if (pending.text || pending.uncertain || continued) throw new AgentConversationError(409, 'input_busy', 'Terminal input is not empty or was edited. Finish or cancel it with Enter or Ctrl+C before connecting.')
    },
    beforeInput: (id) => {
        const pending = cliSessionTracker.getPendingInput(id)
        if (pending.text || pending.uncertain) throw new AgentConversationError(409, 'input_busy', 'Terminal input is not empty or was edited. Finish or cancel it with Enter or Ctrl+C before connecting.')
    },
    waitForAgent: async (id, agent, conversationId) => {
        const until = Date.now() + 3000
        while (Date.now() < until) {
            const front = await terminalManager.foregroundAgent(id)
            if (front.kind === agent && (front.runningId?.toLowerCase() === conversationId.toLowerCase() || (front.argv ?? '').split(/\s+/).some((token) => token.toLowerCase() === conversationId.toLowerCase()))) return true
            if (front.kind === 'none' || (front.kind === 'claude' || front.kind === 'codex') && front.kind !== agent) return false
            await new Promise((resolve) => setTimeout(resolve, 100))
        }
        return false
    },
    update: (id, info) => {
        stopCodexCapture(id)
        persistDetectedSession({ terminalId: id, cliSessionId: info.cliSessionId, cliToolName: info.cliToolName, baseCommand: info.cliCommand, pinnedAt: Date.now(), claudeConfigDir: info.claudeConfigDir })
    },
    write: (id, data) => terminalManager.writeInput(id, data),
    commandOfRunning: (id, { startedAt, argv }, commands) => cliSessionTracker.commandOfFoundClaude(id, { startedAt: startedAt ?? 0, argv: argv ?? '', sameProcess: false }, ...commands),
    forget: (id) => forgetClaudeSession(id),
    codexHome,
    claudeConfigDir
})

function persistDetectedSession(info: { terminalId: string; cliSessionId: string; cliToolName: string; baseCommand: string; pinnedAt?: number; claudeConfigDir?: string; claudeProcess?: string }): void {
    const workspaces = store.get('workspaces') as Workspace[]
    for (const ws of workspaces) {
        const session = ws.sessions.find((s) => s.id === info.terminalId)
        if (!session) continue
        // `claude` typed into a remote session runs on the host: its conversation is found there (remote.conversation)
        if (session.remote) return
        session.cliSessionId = info.cliSessionId
        session.cliSessionPinnedAt = info.pinnedAt
        session.cliToolName = info.cliToolName
        if (info.claudeConfigDir) session.claudeConfigDir = info.claudeConfigDir
        else delete session.claudeConfigDir
        if (info.claudeProcess) session.claudeProcess = info.claudeProcess
        else delete session.claudeProcess
        if (info.cliToolName === 'agy' || info.cliToolName === 'opencode') {
            // AgySessionSync / OpencodeSessionSync hand over the command without its session flags (resumableCommand)
            session.cliCommand = info.baseCommand
        } else {
            const agent = info.cliToolName === 'claude' ? 'claude' : 'codex'
            const decision = decideAgentCommand(info.baseCommand, agent, (name) => cliSessionTracker.resolveAlias(name))
            if (decision.recognized) session.cliCommand = decision.storedCommand
        }
        store.set('workspaces', workspaces)
        botService.noteSession(session)
        starredMessages.conversationOpened(conversationOf(session))
        broadcast('cli-session-detected', {
            workspaceId: ws.id, sessionId: info.terminalId,
            cliSessionId: info.cliSessionId, cliToolName: info.cliToolName, cliCommand: session.cliCommand
        })
        return
    }
}

// read by the folder a star keeps, not by a session
const starTranscripts = new TranscriptReader({ claudeConfigDir: (home) => home ?? claudeConfigDir(), codexHome, agyHome, opencodeStore })
const isFolder = (dir: string): boolean => {
    try {
        return statSync(dir).isDirectory()
    } catch {
        return false
    }
}
// Starred messages: made in the Chat view, listed in the sidebar. A phone reads them (phoneStars.ts) — no Control API.
const starredMessages = new StarredMessages({
    store: new StarStore(path.join(app.getPath('userData'), 'starred-messages.json')),
    conversation: (sessionId, ref) => conversationService.turnToStar(sessionId, ref),
    turns: (sessionId, conversationId) => conversationService.turnsToStar(sessionId, conversationId),
    mayBeBehind: (sessionId) => {
        const remote = sessionById(sessionId)?.remote
        if (!remote) return false
        return !remoteTranscripts.isCurrent(sessionId) || hostCatalog.inputRefusal(remote) !== null || remoteSessions.inputRefusal(sessionId, true) !== null
    },
    session: (sessionId) => {
        const workspace = storedWorkspaces().find((w) => w.sessions?.some((s) => s.id === sessionId))
        const session = workspace?.sessions.find((s) => s.id === sessionId)
        if (!workspace || !session) return null
        const place = session.remote ? { remoteHost: session.remote.host } : { cwd: session.cwd || workspace.path, command: savedCommandOf(session), claudeConfigDir: claudeHomeOf(session) }
        return { name: session.name, workspaceName: workspace.name, workspaceId: workspace.id, ...place }
    },
    openSession: (conversation) => storedWorkspaces().flatMap((w) => w.sessions ?? []).find((s) => {
        const held = conversationOf(s)
        return held !== undefined && isSameConversation(held, conversation)
    })?.id,
    hasRecord: (star) => starTranscripts.locate(star.agent, star.conversationId, star.cwd, claudeHomeOf(star)).length > 0,
    folderExists: isFolder,
    resume: async (star) => {
        const command = await conversationResumeCommand(star.agent, star.conversationId, star.command, claudeHomeOf(star))
        if (!command || !star.cwd) throw new Error('This conversation cannot be resumed.')
        endedSessions.finishWhere((session) => session.cliSessionId === star.conversationId)
        const { cwd } = star
        const { session, terminalStarted } = await closedMemos.openWith(star, (readMemo) => controlApiService.openSession({
            path: cwd,
            command,
            readMemo,
            name: star.sessionName,
            focus: true,
            aiMark: false,
            byPerson: true,
            client: 'app'
        }))
        if (!terminalStarted) throw new Error('The session was added, but its terminal did not start.')
        // its resume command is typed: linked now, the Chat reads the conversation without waiting for the agent to be seen
        persistDetectedSession({ terminalId: session.id, cliSessionId: star.conversationId, cliToolName: star.agent, baseCommand: star.command ?? star.agent, claudeConfigDir: claudeHomeOf(star) })
        return session.id
    },
    changed: () => broadcast('stars-changed', starredMessages.list())
})

function noteStarsOfClosing(sessionId: string): void {
    const workspace = storedWorkspaces().find((w) => w.sessions?.some((s) => s.id === sessionId))
    const session = workspace?.sessions.find((s) => s.id === sessionId)
    if (!workspace || !session) return
    const waited = waitedInList.get(sessionId)
    starredMessages.sessionClosing({ id: sessionId, conversation: conversationOf(session) }, () => (waited !== undefined ? waited : isPhoneRow(sessionId) ? workspace.id : null))
}

function sidebarSource() {
    return { workspaces: storedWorkspaces(), settings: store.get('settings') as UserSettings | undefined, folders: (store.get('folders') || []) as WorkspaceFolder[] }
}

function isPhoneRow(sessionId: string): boolean {
    return phoneListed(sidebarSource(), sessionRelations.list()).some((entry) => entry.session.id === sessionId)
}

// Phone connection (Settings › Phone): a second server, off by default, set up once the app is ready.
const PHONE_END_SCREEN_MS = 2500
let phone: PhoneSetup | null = null

// Sidebar status dots read from the screen mirrors (Settings > Sidebar). Off by default;
// when off there is no timer at all.
const apiErrorTails = new ApiErrorTails()
const apiErrorMisses = new Map<string, { at: number; outputCount: number }>()
const API_ERROR_MISS_RETRY_MS = 30_000
/** Sessions whose last turn failed: is a program (the agent) in front of the shell — and when that was read. */
const agentInFront = new Map<string, { agent: boolean; at: number; reading: boolean }>()
const AGENT_IN_FRONT_TTL_MS = 3_000
const apiErrorReader = new TranscriptReader({ claudeConfigDir: claudeConfigDirFor, codexHome })
/**
 * Claude sessions by id for the red dot, kept in memory until the saved workspaces change (a `store.get` parses
 * config.json — 0.9–1.8ms, too much for every idle session every second).
 */
let claudeSessions: Map<string, { cliSessionId: string; cwd: string; claudeConfigDir?: string }> | null = null
const worktreeEdits = new WorktreeEdits(id => {
    const parent = storedWorkspaces().find(w => w.id === id)
    if (parent) void syncWorktreeWorkspaces(parent.path)
})
store.onDidChange('workspaces', (rows?: Workspace[], before?: Workspace[]) => {
    worktreeEdits.changed(rows ?? [], before ?? [])
    claudeSessions = null
    textHooks.sessionsChanged()
})
function claudeSessionFor(id: string): { cliSessionId: string; cwd: string; claudeConfigDir?: string } | undefined {
    if (!claudeSessions) {
        claudeSessions = new Map()
        for (const workspace of (store.get('workspaces') as Workspace[] | undefined) ?? []) {
            for (const session of workspace.sessions ?? []) {
                if (session.cliToolName === 'claude' && session.cliSessionId) claudeSessions.set(session.id, { cliSessionId: session.cliSessionId, cwd: session.cwd || workspace.path, claudeConfigDir: session.claudeConfigDir })
            }
        }
    }
    return claudeSessions.get(id)
}
// a red dot after a turn that ended on an API error (fb-1123 3239a243): from the Claude transcript's last turn.
// The sidebar's poller and the phone's (its list's dot and alerts) ask the same function.
const lastTurnApiError = (terminalId: string, notBefore = 0): string | null => {
    const session = claudeSessionFor(terminalId)
    if (!session) return null
    const miss = apiErrorMisses.get(session.cliSessionId)
    const outputCount = terminalMirror.outputCount(terminalId)
    const backingOff = miss !== undefined && Date.now() - miss.at < API_ERROR_MISS_RETRY_MS
    if (backingOff && outputCount === miss.outputCount) return null
    const file = backingOff
        ? apiErrorReader.claudeFileAt(session.cliSessionId, session.cwd, terminalId)
        : apiErrorReader.locate('claude', session.cliSessionId, session.cwd, terminalId)[0]
    if (!file) {
        apiErrorMisses.set(session.cliSessionId, { at: backingOff ? miss.at : Date.now(), outputCount })
        return null
    }
    if (!backingOff) apiErrorMisses.delete(session.cliSessionId)
    const error = apiErrorTails.read(file)
    if (error && apiErrorTails.failedAt(file) < notBefore) return null
    // back at the shell (Ctrl+C, /exit): the agent is not there to be retried — no red dot. A program in front
    // (the agent, resumed after a restart too) keeps it. A synchronous look at the pty, only when there is an error.
    if (!error) {
        agentInFront.delete(terminalId)
        return null
    }
    // back at the shell (Ctrl+C, /exit): the agent is not there to be retried — no red dot. Read with `ps`
    // (node-pty's foreground name gives the shell's path on macOS while a program runs), only while there is
    // an error, at most every few seconds; until the first answer, no dot
    const front = agentInFront.get(terminalId)
    if (!front || Date.now() - front.at >= AGENT_IN_FRONT_TTL_MS) {
        if (!front?.reading) {
            agentInFront.set(terminalId, { ...(front ?? { agent: false, at: 0 }), reading: true })
            void terminalManager.foregroundProgram(terminalId).then((group) => {
                agentInFront.set(terminalId, { agent: group !== null, at: Date.now(), reading: false })
            })
        }
    }
    return front && front.at > 0 && front.agent ? error : null
}
const sizeHandover = new SizeHandover({
    terminals: terminalManager,
    personHere: () => (process.env.CLIMANGER_TEST_USERDATA ? (globalThis as { __atDesk?: boolean }).__atDesk ?? true : personAtDesk()),
    askHost: (sessionId, size) => {
        const remote = sessionById(sessionId)?.remote
        const host = remote?.hostOwned && hostSessionsHosts(remoteHostStore.list()).find((entry) => entry.target === remote.host)
        if (!host) return null
        return remoteControlApi.forward(host.target, host.name, {
            method: 'POST', path: `/v1/sessions/${encodeURIComponent(sessionId)}/size`, body: Buffer.from(JSON.stringify(size)),
            contentType: 'application/json', client: 'host-size'
        }).then((answer) => ({ status: answer.status, body: answer.body.toString() }))
    }
})
sizeHandover.registerIpc()
// "Finished — not viewed yet": seen = the main window is focused, the person is at the Mac (main/atDesk.ts, the same
// idle rule as the phone's alerts), and the session is on its screen. Test windows are never shown, so they can never
// be focused: tests set both by hand (main only, test builds) — `__mainWindowFocused`, and `__atDesk` (default true)
// for the idle clock.
const mainWindowSees = (): boolean => {
    const test = process.env.CLIMANGER_TEST_USERDATA ? globalThis as { __mainWindowFocused?: boolean; __atDesk?: boolean } : null
    const focused = test?.__mainWindowFocused ?? (mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isFocused())
    if (!focused) return false
    // tests do not follow the real idle clock of the machine running them: at the desk unless a test says not
    return test ? (test.__atDesk ?? true) : personAtDesk()
}
const unseenDone = new UnseenDone(mainWindowSees)
const yourTurn = new YourTurnStore(join(app.getPath('userData'), 'your-turn.json'), (marks) => broadcast(YOUR_TURN_CHANNEL, marks))
if (process.env.CLIMANGER_TEST_USERDATA) (globalThis as { __yourTurn?: YourTurnStore }).__yourTurn = yourTurn
/** The phone server while it is on: its list, its alerts and «Your turn» go by the one judgement of how a turn ended. */
let phoneFollowsStatus: ((changes: SessionScreenStatusMessage['changes']) => void) | null = null
const sessionScreenStatus = new SessionScreenStatusPoller({
    mirror: terminalMirror,
    claudeInFront: (id) => terminalManager.claudeInFront(id),
    agentsRunThere: (id) => hostCatalog.agentsRun(id),
    hookStatus: shownHookStatus,
    lastTurnError: lastTurnApiError,
    lastTurnDone: (id) => conversationService.lastTurnDone(id),
    unseenDone,
    publish: (message) => {
        yourTurn.note(message.changes)
        phoneFollowsStatus?.(message.changes)
        broadcast(SESSION_SCREEN_STATUS_CHANNEL, message)
    },
    // Tests read tick timings from main (window.__termDebug has no view of main).
    onTick: process.env.CLIMANGER_TERM_DEBUG === '1'
        ? (ms, sessions) => {
            const ticks = ((globalThis as { __sessionScreenStatusTicks?: Array<{ ms: number; sessions: number }> }).__sessionScreenStatusTicks ??= [])
            ticks.push({ ms, sessions })
        }
        : undefined
})

/** Test windows never put an alert on the person's screen: tests read these instead. */
interface TestApprovalAlert extends ApprovalAlert { sessionId: string; closed: boolean; click(): void }
const testApprovalAlerts: TestApprovalAlert[] = []
if (isTestHeadless) (globalThis as { __approvalAlerts?: TestApprovalAlert[] }).__approvalAlerts = testApprovalAlerts

function showApprovalAlert(sessionId: string, alert: ApprovalAlert): ShownAlert {
    const click = (): void => showSessionForPerson(sessionId)
    if (isTestHeadless) {
        const entry: TestApprovalAlert = { ...alert, sessionId, closed: false, click }
        testApprovalAlerts.push(entry)
        return { close: () => { entry.closed = true } }
    }
    if (!Notification.isSupported()) return { close: () => undefined }
    const notification = new Notification({ ...alert, icon: logoIcon })
    notification.on('click', click)
    notification.show()
    return notification
}

/** The person pressed an alert: their session comes to the front. No AI mark — no AI asked for it. */
function showSessionForPerson(sessionId: string): void {
    const workspace = storedWorkspaces().find((w) => (w.sessions ?? []).some((s) => s.id === sessionId))
    if (loopManager.getState().sessions.some((s) => s.terminalId === sessionId)) {
        showLoopPage(sessionId)
    } else if (workspace) {
        controlApiService.revealSession(sessionId)
        broadcast(CONTROL_API_SESSION_CHANNEL, { type: 'focus', workspaceId: workspace.id, sessionId, byPerson: true } satisfies ControlApiSessionEvent)
    }
    if (isBackgroundMode) showFromBackground()
    else bringMainWindowForward()
}

/**
 * Another Mac may show this session as well: it runs on one, came from one, or lives in this Mac's daemon, which other
 * Macs read. All of them show the banner; only a Mac someone touched in the last two minutes makes the sound.
 */
function mayShowOnAnotherMac(sessionId: string): boolean {
    const session = sessionById(sessionId)
    return session?.remote?.via === 'daemon' || Boolean(session?.fromOtherMac) || terminalManager.ptyOwner(sessionId) === 'daemon'
}

const approvalAlertsWanted = (settings: UserSettings | undefined): boolean => settings?.notifications?.enabled !== false
// kept in memory: a store read parses config.json, too much for every second
let approvalAlertsOn = approvalAlertsWanted(store.get('settings') as UserSettings | undefined)
store.onDidChange('settings', () => {
    approvalAlertsOn = approvalAlertsWanted(store.get('settings') as UserSettings | undefined)
})

const approvalAlerts = new ApprovalAlerts({
    mirror: terminalMirror,
    sessionName: (id) => sessionNameOf(id) ?? null,
    hookWaits: (id) => shownHookStatus(id)?.awaitingInput === true,
    isSeen: (id) => unseenDone.isSeen(id),
    isSilentHere: (id) => mayShowOnAnotherMac(id) && !personAtDesk(),
    enabled: () => approvalAlertsOn,
    show: showApprovalAlert,
    phone: (id, alert) => phone?.server.approvalWaits(id, alert)
})

// The poller runs for any of its reasons: the sidebar's dots or a Board / Map tab open in the main window
// (agent visualisation ③ ④ — main/statusPollerReasons.ts).
const statusPollerReasons = new StatusPollerReasons()
function applySessionStatusReasons(): void {
    sessionScreenStatus.setSidebarShown(statusPollerReasons.sidebarShown)
    if (statusPollerReasons.running) sessionScreenStatus.start()
    else sessionScreenStatus.stop()
}
function applySessionStatusSetting(settings: UserSettings | undefined): void {
    statusPollerReasons.setSidebar(sessionStatusShown(settings))
    applySessionStatusReasons()
}

/** What Settings › Save does with the settings it is given — also the Control API's `PATCH /v1/settings`. */
function commitSettings(settings: UserSettings): void {
    store.set('settings', settings)
    setOptionalUpdates(settings.optionalUpdates === true)
    appLog.setEnabled(settings.appLog !== false)
    applySessionStatusSetting(settings)
    terminalManager.setDaemonSpawnsNew(Boolean(settings.keepSessionsAcrossRestarts))
    resourceHistory.apply()
    if (settings.keepSessionsAcrossRestarts) claimSingleInstance()
    finishedSessions?.poke()
}

const getControlApiSettings = (): ControlApiSettings => {
    const settings = store.get('settings') as UserSettings | undefined
    return { ...DEFAULT_CONTROL_API, ...(settings?.controlApi ?? {}) }
}

agentHookBridge.on('agent-event', (event) => {
    agentStarts.noteEvent(event)
    agentStatusResolver.applyEvent(event)
})

agentHookBridge.on('claude-statusline', (payload) => {
    usageTracker.ingestClaudeStatusLine(payload)
})

agentStatusResolver.on('status', (update: AgentStatusUpdate) => {
    broadcast('agent-status-update', update)
})

agentStatusResolver.on('ask', ({ terminalId, detail }) => approvalAlerts.hookAsked(terminalId, detail))

usageTracker.on('update', (snapshot: UsageSnapshot) => {
    broadcast('usage-update', snapshot)
    if (!pluginManager?.usageProvider()) sendUsageBar(usageList.bar())
})

usageTracker.on('threshold', (alert: UsageThresholdAlert) => {
    broadcast('usage-threshold', alert)

    if (!Notification.isSupported()) return

    const toolLabel = alert.tool === 'claude' ? 'Claude Code' : 'Codex'
    const windowLabel = alert.label === '5h' ? '5-hour' : 'weekly'
    const resets = alert.resetsAt
        ? ` · resets ${new Date(alert.resetsAt * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
        : ''

    new Notification({
        title: `${toolLabel} usage at ${Math.round(alert.usedPercent)}%`,
        body: `${windowLabel} limit passed your ${alert.threshold}% alert${resets}`,
        icon: logoIcon
    }).show()
})

// Background mode state
let tray: Tray | null = null
/** `asking`: the dialog is up. `ending`: histories are being saved and terminals ended. `ended`: the app may go. */
let quitPhase: 'open' | 'asking' | 'ending' | 'ended' = 'open'
let isBackgroundMode = false  // True when running in background (window hidden)

// Main window reference for IPC communication
let mainWindow: BrowserWindow | null = null

// Grid window reference for split view
let gridWindow: BrowserWindow | null = null

const workspaceReads = new WorkspaceReads(
    (folder, retry, treesDone) => broadcast('workspace-read-delay', { folder, retry, treesDone }),
    testNumber('CLIMANAGER_TEST_FOLDER_TIMEOUT_MS'),
    testNumber('CLIMANAGER_TEST_FOLDER_RETRY_MS'),
    testNumber('CLIMANAGER_TEST_FOLDER_KILL_MS'),
    probeFolder
)
const folderReads = new FolderReads({ entry: path.join(__dirname, 'folderHelper.js') })

let checkedHome: { folder: string; exists: boolean } | undefined

function pendingHomePath(): string | undefined {
    const settings = store.get('settings') as UserSettings | undefined
    const requested = settings?.homeWorkspacePath
    if (requested?.trim() && checkedHome?.folder !== requested && homeWorkspaceShown(settings, storedWorkspaces().find(w => w.isHome))) return requested
}

function ensureHomeWorkspace(checked?: { folder: string; exists: boolean }): Workspace | null {
    try {
        const settings = store.get('settings') as UserSettings | undefined
        const workspaces = store.get('workspaces') as Workspace[]
        const existingHome = workspaces.find((w: Workspace) => w.isHome)

        if (!homeWorkspaceShown(settings, existingHome)) {
            if (!existingHome) return null
            if (endedSessions.holdsWorkspace(existingHome.id)) return existingHome
            store.set('workspaces', workspaces.filter(w => w.id !== existingHome.id))
            return null
        }

        const customPath = settings?.homeWorkspacePath
        const confirmed = checked?.folder === customPath ? checked?.exists : undefined
        // The row and its session identities belong to the first snapshot, even if its
        // directory has not answered. Never overwrite a saved cwd with a guess.
        if (customPath?.trim() && confirmed === undefined && existingHome) return existingHome
        const homePath = customPath?.trim() && confirmed !== false ? customPath : os.homedir()

        // Update existing home workspace path if changed
        if (existingHome) {
            if (existingHome.path !== homePath) {
                // Path changed, update it
                existingHome.path = homePath
                // Update session cwd as well
                existingHome.sessions = existingHome.sessions.map(s => ({
                    ...s,
                    cwd: homePath
                }))
                store.set('workspaces', workspaces)
                console.log('[Home Workspace] Path updated:', homePath)
            }
            return existingHome
        }

        // Create home workspace with terminal-style name
        let username = 'user'
        let hostname = 'local'

        try {
            username = os.userInfo().username || 'user'
        } catch {
            console.warn('[Home Workspace] Could not get username')
        }

        try {
            hostname = os.hostname() || 'local'
        } catch {
            console.warn('[Home Workspace] Could not get hostname')
        }

        // Format: username@hostname (like terminal prompt)
        const homeName = `${username}@${hostname}`

        const homeWorkspace: Workspace = {
            id: uuidv4(),
            name: homeName,
            path: homePath,
            sessions: [
                {
                    id: uuidv4(),
                    name: 'Main',
                    cwd: homePath,
                    createdAt: Date.now(),
                    terminalStarted: false,
                    type: 'regular'
                }
            ],
            createdAt: Date.now(),
            isHome: true
        }

        // Add home workspace at the beginning
        store.set('workspaces', [homeWorkspace, ...workspaces])
        console.log('[Home Workspace] Created:', homeName, 'at', homePath)

        return homeWorkspace
    } catch (error) {
        console.error('[Home Workspace] Unexpected error:', error)
        return null
    }
}

interface ParsedWorktree {
    path: string
    available: boolean
    branchName?: string
}

interface WorktreeSyncSummary {
    pending?: boolean
    imported: number
    removed: number
    updated: number
}

function parseWorktreeListPorcelain(output: string): ParsedWorktree[] {
    const parsed: ParsedWorktree[] = []
    const entries = output.split('\n\n')

    for (const entry of entries) {
        const lines = entry.split('\n').map(line => line.trim()).filter(Boolean)
        if (lines.length === 0) continue

        let worktreePath: string | undefined
        let branchName: string | undefined

        for (const line of lines) {
            if (line.startsWith('worktree ')) {
                worktreePath = line.slice('worktree '.length).trim()
                continue
            }
            if (line.startsWith('branch refs/heads/')) {
                branchName = line.slice('branch refs/heads/'.length).trim()
            }
        }

        if (worktreePath && (branchName || lines.includes('detached'))) {
            parsed.push({
                path: path.resolve(worktreePath),
                available: !lines.some(line => /^(prunable|locked)( |$)/.test(line)),
                branchName
            })
        }
    }

    return parsed
}

// Keep a large sidebar from launching a process for every path at once.
async function eachWorkspace<T>(rows: T[], visit: (row: T) => Promise<void>, timeoutMs?: number): Promise<void> {
    let next = 0
    const workers = Promise.all(Array.from({ length: Math.min(8, rows.length) }, async () => {
        while (next < rows.length) await visit(rows[next++])
    }))
    if (timeoutMs === undefined) {
        await workers
        return
    }
    // Stop scheduling rows at the shared deadline. In-flight reads can still serve other callers.
    let timer: NodeJS.Timeout
    const deadline = new Promise<void>(resolve => {
        timer = setTimeout(() => {
            next = rows.length
            resolve()
        }, timeoutMs)
    })
    try {
        await Promise.race([workers, deadline])
    } finally {
        clearTimeout(timer!)
    }
}

// null is a confirmed absence. A timeout or other failure leaves the identity unknown.
async function folderIdentity(folder: string): Promise<string | null | undefined> {
    return workspaceReads.read(folder, 'identity', async () => {
        try {
            return (await realpath(folder)).normalize()
        } catch (error) {
            if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null
            throw error
        }
    }).catch(() => undefined)
}

async function worktreeFile(folder: string): Promise<WorktreeFile | null | undefined> {
    return workspaceReads.read(folder, 'worktreeFile', async () => {
        const file = await lstat(path.join(folder, '.git'), { bigint: true })
        if (!file.isFile()) return null
        return { id: `${file.ino}:${file.birthtimeNs}`, changedAt: Number(file.ctimeMs) }
    }, false).catch(() => undefined)
}

function worktreeMatch(row: Workspace, branch: string | undefined, file: WorktreeFile | null | undefined) {
    const name = branch?.normalize()
    const onSavedBranch = !!name && row.branchName?.normalize() === name && row.name.normalize() === name
    const sameTree = !!file && row.worktreeFileId === file.id
    const legacyMatch = row.worktreeFileId === undefined && onSavedBranch
        && !!file && file.changedAt > 0 && file.changedAt < row.createdAt
    return { onSavedBranch, sameTree, legacyMatch }
}

// Share the reconciliation too, but release the Git read before waiting for other
// folders' identities. Two parents can each have an alias in the other's list.
const readWorktrees = async (folder: string, apply: (output: string) => Promise<boolean>, reload: boolean) => {
    const answer = await workspaceReads.read(folder, 'worktrees', async (signal, inside) => {
        const output = await worktreeEdits.watch(() => listWorktrees(folder, signal, inside))
        signal.throwIfAborted()
        if (output === null) return true
        const applied = worktreeEdits.watch(() => apply(output)).catch(() => false)
        return { applied, reload }
    })
    if (typeof answer !== 'object') return answer
    const applied = await answer.applied
    if (applied && reload && !answer.reload) return 'reload'
    return applied
}

async function syncWorktreeWorkspaces(onlyFolder?: string, mode: 'saved' | 'reload' = 'saved'): Promise<WorktreeSyncSummary> {
    const reload = mode === 'reload'
    const summary: WorktreeSyncSummary = { imported: 0, removed: 0, updated: 0 }
    const saved = storedWorkspaces()
    // Check parents with saved children first so the sidebar can reuse the listing.
    const withChildren = new Set(saved.map(w => w.parentWorkspaceId))
    const parents = saved.filter(w => !w.parentWorkspaceId && !w.isPlayground && !w.isHome
        && (reload || withChildren.has(w.id))
        && (onlyFolder === undefined || w.path === onlyFolder))
        .sort((a, b) => Number(withChildren.has(b.id)) - Number(withChildren.has(a.id)))

    // The common case already has a row at every Git path. Resolve aliases only
    // for unmatched entries, sharing the work across this round of discovery.
    const identities = new Map<string, ReturnType<typeof folderIdentity>>()
    const identify = (folder: string) => {
        if (!identities.has(folder)) identities.set(folder, folderIdentity(folder))
        return identities.get(folder)!
    }
    const scan = async (parent: Workspace): Promise<void> => {
        const version = worktreeEdits.version(parent.id)
        if (version === undefined) {
            summary.pending = true
            return
        }
        try {
            const answer = await readWorktrees(parent.path, async output => {
                const items = parseWorktreeListPorcelain(output)
                const before = storedWorkspaces()
                const paths = new Set(before.map(w => path.resolve(w.path).normalize()))
                const places = new Map<string, string | null | undefined>()
                const listed = new Set(items.map(item => item.path.normalize()))
                const importing = reload && !parent.branchName && items.some(item => item.branchName && !paths.has(item.path.normalize()))
                const candidates = before.filter(w => (importing || w.parentWorkspaceId === parent.id)
                    && !listed.has(path.resolve(w.path).normalize())
                    && (w.id === parent.id || !workspaceReads.listing(w.path)))
                await eachWorkspace(candidates, async w => {
                    places.set(w.path, await identify(w.path))
                })
                const place = (w: Workspace) => places.get(w.path) ?? path.resolve(w.path).normalize()
                const legacyPaths = new Set(before.filter(w => w.parentWorkspaceId === parent.id && w.worktreeFileId === undefined).map(place))
                const files = new Map<string, WorktreeFile>()
                const toCheck = items.filter(item => item.branchName && (legacyPaths.has(item.path.normalize())
                    || (importing && item.available && !paths.has(item.path.normalize()))))
                await eachWorkspace(toCheck, async item => {
                    const file = await worktreeFile(item.path)
                    if (file) files.set(item.path.normalize(), file)
                })
                const rows = storedWorkspaces()
                const current = rows.find(w => w.id === parent.id)
                if (!current) return true
                if (worktreeEdits.version(parent.id) !== version || current.path !== parent.path) {
                    worktreeEdits.retry(parent.id)
                    return false
                }
                const found = new Map<string, string | undefined>()
                for (const item of items) {
                    if (item.path.normalize() === place(parent)) continue
                    if (item.available) workspaceReads.listedWorktree(item.path)
                    found.set(item.path.normalize(), item.branchName)
                }
                const changes: WorktreeChanges = { added: [], removed: [], updated: [] }
                const next: Workspace[] = []
                let backfilled = false
                for (const row of rows) {
                    let updated = row
                    if (row.parentWorkspaceId === parent.id) {
                        const folder = place(row)
                        const unknown = places.has(row.path) && places.get(row.path) === undefined
                        if (!unknown && !found.has(folder) && !row.sessions?.length) {
                            changes.removed.push(row.id)
                            continue
                        }
                        const branchName = found.get(folder)
                        if (branchName && row.branchName !== branchName) {
                            changes.updated.push({ id: row.id, branchName })
                            updated = { ...row, branchName }
                        }
                        const file = files.get(folder)
                        if (file && worktreeMatch(row, branchName, file).legacyMatch) {
                            updated = { ...updated, worktreeFileId: file.id }
                            backfilled = true
                        }
                    }
                    next.push(updated)
                }
                if (importing) {
                    const registered = new Set(rows.map(place))
                    for (const { path: folder, branchName } of items) {
                        if (!branchName || registered.has(folder.normalize())) continue
                        changes.added.push({
                            id: uuidv4(), name: branchName, path: folder, sessions: [],
                            createdAt: Date.now(), parentWorkspaceId: parent.id, branchName, worktreeFileId: files.get(folder.normalize())?.id ?? null
                        })
                    }
                }
                if (!changes.added.length && !changes.removed.length && !changes.updated.length) {
                    if (backfilled) store.set('workspaces', next)
                    return true
                }
                store.set('workspaces', [...next, ...changes.added])
                summary.imported += changes.added.length
                summary.removed += changes.removed.length
                summary.updated += changes.updated.length
                broadcast('worktrees-changed', changes)
                return true
            }, reload)
            if (answer === 'reload') return scan(parent)
            if (!answer) summary.pending = true
        } catch (error) {
            summary.pending = true
            console.error('[sync-worktree-workspaces] Failed to scan parent workspace:', parent.path, error)
        }
    }

    let next = 0
    await Promise.all(Array.from({ length: Math.min(4, parents.length) }, async () => {
        while (next < parents.length) await scan(parents[next++])
    }))
    return summary
}

// Cmd on macOS, Ctrl elsewhere. On macOS Ctrl+- is readline's undo (C-_) and must reach the terminal.
function isPrimaryModifier(input: Electron.Input): boolean {
    return process.platform === 'darwin' ? input.meta : input.control
}

/** At most this many automatic reloads after a renderer crash within the window below. */
const RENDERER_RELOAD_LIMIT = 3
const RENDERER_RELOAD_WINDOW_MS = 60_000

/**
 * Where the main window's traffic lights sit (macOS). The renderer keeps their spot free on the left of
 * the header row (TRAFFIC_LIGHTS_CLEAR_X in renderer utils/platform.ts) and the lights are centred in
 * that row: 40px tall from y 8 normally (h-10), 24px in split view (h-6). The buttons are ~13px tall.
 */
const MAIN_TRAFFIC_LIGHTS = {
    full: { x: 15, y: 21 },
    compact: { x: 15, y: 13 }
}

/** `hidden`: created for background work (Autocron) — stays hidden until the person asks for it. */
function createWindow(options: { hidden?: boolean } = {}): void {
    // Create the browser window.
    mainWindow = new BrowserWindow({
        width: 1200,
        height: 800,
        show: false,
        autoHideMenuBar: true,
        titleBarStyle: 'hiddenInset', // Mac-style title bar
        vibrancy: 'under-window', // Glass effect
        visualEffectState: 'active',
        // Centred in the header row (91fce7bf r2); split view moves them up (window-header-compact)
        trafficLightPosition: MAIN_TRAFFIC_LIGHTS.full,
        icon,
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
            contextIsolation: true,
            nodeIntegration: false,
            // the Browser tab (decision 0026); main's will-attach-webview decides what each <webview> may be
            webviewTag: true,
            zoomFactor: 1,  // 줌 팩터를 1로 고정
            backgroundThrottling: !isTestHeadless
        }
    })

    mainWindow.on('ready-to-show', () => {
        if (!isTestHeadless && !options.hidden) {
            mainWindow?.show()
        }
    })

    // A renderer that dies (memory pressure, a GPU fault) leaves a white
    // window while every pty keeps running. Reloading brings the UI back, and
    // terminal history comes back from the main-process mirror.
    const window = mainWindow
    const reloads: number[] = []
    // Its page tabs die with it (a closed window, a dead renderer): they no longer keep the status poller running.
    const clearPageTabReasons = (): void => {
        if (window !== mainWindow) return
        loopPageActive = false
        // the page that would have typed them is gone; the next one types nothing into a shell that runs
        awaitingStartCommand.clear()
        if (statusPollerReasons.clearTabs()) applySessionStatusReasons()
    }
    window.on('closed', clearPageTabReasons)
    window.webContents.on('did-navigate', clearPageTabReasons)
    window.on('ready-to-show', syncUsageBar)
    window.on('show', syncUsageBar)
    window.on('hide', syncUsageBar)
    window.on('minimize', syncUsageBar)
    window.on('restore', syncUsageBar)
    window.on('closed', syncUsageBar)
    // «Seen» follows the main window's focus: judge the green dots at once, not on the next tick (#235 review)
    window.on('focus', () => sessionScreenStatus.nudge())
    window.on('blur', () => sessionScreenStatus.nudge())
    window.webContents.on('render-process-gone', (_event, details) => {
        clearPageTabReasons()
        console.error(`[renderer] gone: ${details.reason} (exit code ${details.exitCode})`)
        if (details.reason === 'clean-exit' || window.isDestroyed()) return
        terminalEventLog.recordApp('renderer-gone', `${details.reason} (exit code ${details.exitCode})`)
        if (terminalManager.startsNoMore) return
        const now = Date.now()
        while (reloads.length > 0 && now - reloads[0] > RENDERER_RELOAD_WINDOW_MS) reloads.shift()
        if (reloads.length >= RENDERER_RELOAD_LIMIT) {
            // Crashing on every load: reloading again would only loop.
            console.error('[renderer] crashed repeatedly; not reloading again')
            terminalEventLog.recordApp('renderer-reload-stopped', `${RENDERER_RELOAD_LIMIT} reloads within ${RENDERER_RELOAD_WINDOW_MS / 1000}s`)
            return
        }
        reloads.push(now)
        window.webContents.reload()
        terminalEventLog.recordApp('renderer-reloaded')
    })

    // Cmd+/- 기본 줌 완전 비활성화 (터미널 폰트만 조정)
    // 줌 레벨을 1로 고정하여 전체 UI 줌 방지
    mainWindow.webContents.setZoomFactor(1)
    mainWindow.webContents.setZoomLevel(0)
    mainWindow.webContents.setVisualZoomLevelLimits(1, 1)

    // before-input-event로 Cmd+/-/0 키를 가로채서 터미널 폰트 조정
    mainWindow.webContents.on('before-input-event', (event, input) => {
        const isModifier = isPrimaryModifier(input)

        if (isModifier && (input.key === '=' || input.key === '+' || input.key === '-' || input.key === '0')) {
            // 기본 줌 동작 방지
            event.preventDefault()
            // 렌더러로 IPC 전송 (터미널 폰트 크기 조정)
            mainWindow?.webContents.send('terminal-zoom', input.key)
        }
        // the key by its place (KeyW): with a Korean input source the letter is 'ㅈ'. Option is not checked — a real ⌘W
        // from System Events arrived with alt set (11-30 hand check), and ⌥⌘W has no other use in a plugin frame
        if (isModifier && input.type === 'keyDown' && (input.code === 'KeyW' || input.key.toLowerCase() === 'w') && !input.shift && mainWindow && pluginFrameFocused(mainWindow.webContents)) {
            event.preventDefault()
            sendPluginFrameClose(mainWindow.webContents, 'key')
            return
        }
        if (mainWindow && !event.defaultPrevented) sendPluginFrameShortcut(event, mainWindow.webContents, input)
    })

    mainWindow.webContents.setWindowOpenHandler((details) => {
        shell.openExternal(details.url)
        return { action: 'deny' }
    })
    guardDocPreviewFrames(mainWindow.webContents)

    // HMR for renderer base on electron-vite cli.
    // Load the remote URL for development or the local html file for production.
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
        mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
    } else {
        mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
    }
}

// Create fullscreen terminal window for split view
function createFullscreenTerminalWindow(sessionIds: string[]): void {
    // Close existing grid window if any
    if (gridWindow && !gridWindow.isDestroyed()) {
        gridWindow.close()
    }

    const fullscreenWindow = new BrowserWindow({
        width: 1600,
        height: 900,
        show: false,
        autoHideMenuBar: true,
        titleBarStyle: 'hiddenInset',
        vibrancy: 'under-window',
        visualEffectState: 'active',
        trafficLightPosition: { x: 15, y: 10 },
        icon,
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
            contextIsolation: true,
            nodeIntegration: false,
            zoomFactor: 1,
            backgroundThrottling: !isTestHeadless
        }
    })

    // Store reference for sync
    gridWindow = fullscreenWindow

    fullscreenWindow.on('ready-to-show', () => {
        if (!isTestHeadless) {
            fullscreenWindow.show()
        }
        // Notify main window that grid view is open
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('grid-view-state-changed', true, sessionIds)
        }
    })

    // Clear reference when closed
    fullscreenWindow.on('closed', () => {
        gridWindow = null
        // Notify main window that grid view is closed
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('grid-view-state-changed', false, [])
        }
    })

    // Disable zoom for fullscreen window
    fullscreenWindow.webContents.setZoomFactor(1)
    fullscreenWindow.webContents.setZoomLevel(0)
    fullscreenWindow.webContents.setVisualZoomLevelLimits(1, 1)

    // Handle terminal zoom for this window
    fullscreenWindow.webContents.on('before-input-event', (event, input) => {
        const isModifier = isPrimaryModifier(input)
        if (isModifier && (input.key === '=' || input.key === '+' || input.key === '-' || input.key === '0')) {
            event.preventDefault()
            fullscreenWindow.webContents.send('terminal-zoom', input.key)
        }
    })

    // Load with fullscreen mode query parameters
    const sessionIdsParam = sessionIds.join(',')
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
        fullscreenWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}?mode=fullscreen&sessions=${sessionIdsParam}`)
    } else {
        fullscreenWindow.loadFile(join(__dirname, '../renderer/index.html'), {
            query: { mode: 'fullscreen', sessions: sessionIdsParam }
        })
    }
}

// Validate cliSessionIds on startup against Claude's actual session storage.
// If the JSONL file doesn't exist, the session was never saved — clear the stale ID.
/** True when it cannot be told: a storage that cannot be read proves nothing. */
function claudeConversationExists(id: string, home = claudeConfigDir()): boolean {
    const projects = path.join(home, 'projects')
    try {
        return readdirSync(projects).some((project) => existsSync(path.join(projects, project, `${id}.jsonl`)))
    } catch {
        return true
    }
}

function validateCliSessionIds(): void {
    console.log('[validateCliSessionIds] Starting validation...')
    const projectsDir = path.join(claudeConfigDir(), 'projects')

    // Codex validation must still run when this machine has no Claude projects.

    // Collect all existing session IDs from Claude's storage
    const existingSessionIds = new Set<string>()
    /** Those that are links into another configuration folder. */
    const linkedHomes = new Map<string, string>()
    let claudeStorageKnown = false
    try {
        const projectDirs = readdirSync(projectsDir, { withFileTypes: true })
        claudeStorageKnown = true
        for (const dir of projectDirs) {
            if (!dir.isDirectory()) continue
            const dirPath = path.join(projectsDir, dir.name)
            try {
                const files = readdirSync(dirPath, { withFileTypes: true })
                for (const file of files) {
                    if (!file.name.endsWith('.jsonl')) continue
                    const id = file.name.replace('.jsonl', '')
                    existingSessionIds.add(id)
                    const home = file.isSymbolicLink() ? linkedClaudeHome(path.join(dirPath, file.name), 3) : undefined
                    if (home && home !== path.resolve(claudeConfigDir())) linkedHomes.set(id, home)
                }
            } catch { /* A disappearing/unreadable child does not make the projects root unknown. */ }
        }
    } catch {
        console.warn('[validateCliSessionIds] Claude storage unavailable; preserving Claude ids')
    }

    console.log(`[validateCliSessionIds] Found ${existingSessionIds.size} session(s) in Claude storage`)

    const workspaces = store.get('workspaces') as Workspace[]
    let modified = false
    for (const ws of workspaces) {
        for (const session of ws.sessions) {
            // OpenCode bindings are kept: the shell's OPENCODE_DB / XDG_DATA_HOME may name another store than the
            // app's (Finder) environment, so «not in the store» proves nothing here, and a store that cannot be read
            // must not stop the start. A resumed id OpenCode no longer has opens its home screen.
            if (session.cliToolName === 'opencode') continue
            const id = session.cliToolName === 'claude' ? session.cliSessionId : undefined
            const kept = claudeHomeOf(session)
            // a version that knows no folder went on in the usual one and left this behind
            const isLeftBehind = kept && id && existingSessionIds.has(id) && !claudeConversationExists(id, kept)
            const home = kept && !isLeftBehind ? kept : id ? linkedHomes.get(id) : undefined
            if (session.claudeConfigDir !== home) {
                if (home) session.claudeConfigDir = home
                else delete session.claudeConfigDir
                modified = true
            }
            if (session.cliSessionId && session.cliToolName === 'agy') {
                if (agyConversationExists(session.cliSessionId)) continue
                console.log(`[validateCliSessionIds] CLEAR stale agy conversation ${session.cliSessionId} (no ledger)`)
                delete session.cliSessionId
                delete session.cliToolName
                delete session.cliCommand
                delete session.claudeProcess
                modified = true
                continue
            }
            if (session.cliSessionId) {
                const agent = session.cliToolName === 'codex' ? 'codex' : 'claude'
                if (agent === 'claude' && !home && !claudeStorageKnown) continue
                // Codex keeps its own conversations; only Claude's are in the set above.
                const exists = session.cliToolName === 'codex'
                    ? codexSessionLocator.exists(session.cliSessionId)
                    : home ? claudeConversationExists(session.cliSessionId, home) : existingSessionIds.has(session.cliSessionId)
                if (exists) {
                    console.log(`[validateCliSessionIds] KEEP session ${session.cliSessionId} (file exists)`)
                } else {
                    console.log(`[validateCliSessionIds] CLEAR stale session ${session.cliSessionId} (no file)`)
                    delete session.cliSessionId
                    delete session.claudeConfigDir
                    delete session.claudeProcess
                    delete session.cliToolName
                    delete session.cliCommand
                    modified = true
                }
            }
        }
    }
    if (modified) {
        store.set('workspaces', workspaces)
    }
}

// The Mac's document frame (decision 0013): a privileged scheme is read once, before ready.
registerDocPreviewScheme()

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(async () => {
    // Fix PATH for packaged app (must be first!)
    await fixPath()
    hostCatalog.loadId()
    macGroup.load()
    textHooks.load()
    quickReplySource.start()
    setupDocPreview()
    browserService = setupBrowser({
        mainContents: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null),
        sessionName: sessionNameOf
    })
    // plugins (decision 0016): nothing runs unless Settings › Plugins is on
    pluginManager = setupPlugins(store as unknown as { get(key: string): unknown; set(key: string, value: unknown): void }, pluginSessionOf, syncUsageBar, () => browserService?.privateVisible === true, {
        ...groupPeers,
        nameOf: id => id === hostCatalog.me.id ? hostCatalog.me.name : hostCatalog.nameOf(id) ?? macGroup.group?.rows.find(row => row.id === id)?.name
    })

    // Headless test mode: keep the app out of the macOS dock
    if (isTestHeadless && process.platform === 'darwin') {
        app.dock?.hide()
    }

    // The first window never waits for an interactive profile. Resume-specific checks await this separately.
    void ensureShellAliases()
    validateCliSessionIds()
    checklists.settleInterruptedAnswers()
    // each bot's own session noted, so what hangs under it follows the bot when it closes (decision 0027, 2026-12-20)
    void botService.releaseStrayMarks().then(() => {
        const present = presentSessionIds()
        for (const { bot, sessionId } of botService.ownSessions()) sessionRelations.noteBotSession(sessionId, localBotKey(bot), present)
    })
    for (const ws of (store.get('workspaces') as Workspace[])) {
        for (const session of ws.sessions) if ((session.cliSessionId && (session.cliToolName === 'codex' || session.cliToolName === 'claude' || session.cliToolName === 'agy' || session.cliToolName === 'opencode')) || (session.initialCommand && !session.remote)) pendingSessionRestores.add(session.id)
    }

    // Histories of sessions deleted since the last run; then keep saving.
    scrollbackStore.prune()
    scrollbackStore.start()

    // Set app user model id for windows
    electronApp.setAppUserModelId('com.climanager.app')

    // Custom application menu without Reload (Cmd+R) to avoid conflict with session rename shortcut
    const appMenu = Menu.buildFromTemplate([
        {
            label: app.name,
            submenu: [
                { role: 'about' },
                { type: 'separator' },
                { role: 'services' },
                { type: 'separator' },
                { role: 'hide' },
                { role: 'hideOthers' },
                { role: 'unhide' },
                { type: 'separator' },
                { role: 'quit' }
            ]
        },
        {
            label: 'Edit',
            submenu: [
                { role: 'undo' },
                { role: 'redo' },
                { type: 'separator' },
                { role: 'cut' },
                { role: 'copy' },
                { role: 'paste' },
                { role: 'selectAll' }
            ]
        },
        {
            label: 'Window',
            submenu: [
                { role: 'minimize' },
                // Close (⌘W) as our own item, not `role: 'close'`: with the keys inside a plugin's frame the renderer never
                // sees ⌘W (the frame is another process) and macOS hands it to this menu — `before-input-event`'s
                // preventDefault does not stop that (team-lead hand check 11-30: the window closed 4 ms later). So the menu
                // asks the renderer to close the plugin's tab instead; anywhere else it closes the window as before.
                {
                    id: 'window-close',
                    label: 'Close Window',
                    accelerator: 'CmdOrCtrl+W',
                    click: (_item, focusedWindow) => {
                        const kind = focusedWindow instanceof BrowserWindow ? 'browser' : focusedWindow ? 'other' : 'none'
                        const frameUrl = focusedWindow instanceof BrowserWindow && !focusedWindow.isDestroyed() ? (focusedWindow.webContents.focusedFrame?.url ?? '-') : '-'
                        console.log(`[window-close] menu click · window ${kind} · focused frame ${frameUrl.slice(0, 40)}`)
                        if (!focusedWindow) {
                            // no focused window by Electron's count (seen with the keys in a frame): the main window's
                            // plugin frame still asks for its tab; anything else is what role 'close' did — macOS closes
                            // the key window
                            if (mainWindow && !mainWindow.isDestroyed() && pluginFrameFocused(mainWindow.webContents)) {
                                sendPluginFrameClose(mainWindow.webContents, 'menu')
                                return
                            }
                            if (process.platform === 'darwin') Menu.sendActionToFirstResponder('performClose:')
                            return
                        }
                        if (!(focusedWindow instanceof BrowserWindow) || focusedWindow.isDestroyed()) {
                            focusedWindow.close()
                            return
                        }
                        if (pluginFrameFocused(focusedWindow.webContents)) {
                            // the key already asked (before-input-event); the menu bar's Close with the mouse asks here
                            sendPluginFrameClose(focusedWindow.webContents, 'menu')
                            return
                        }
                        focusedWindow.close()
                    }
                },
                { role: 'togglefullscreen' }
            ]
        }
    ])
    Menu.setApplicationMenu(appMenu)

    // Set dock icon for macOS (built app uses icon.icns automatically)
    if (process.platform === 'darwin' && app.dock) {
        try {
            app.dock.setIcon(icon)
        } catch (e) {
            // Icon loading may fail in packaged app, but icon.icns is used automatically
            console.log('Dock icon set via icon.icns')
        }
    }

    // 자동 업데이트 체크 (프로덕션 환경에서만)
    if (!is.dev) {
        if (includeOptional) void checkForUpdate()
        else autoUpdater.checkForUpdatesAndNotify()
    }

    // Custom shortcut handling instead of optimizer.watchWindowShortcuts
    // We do NOT block Cmd+R in production because it's used for session rename
    app.on('browser-window-created', (_, window) => {
        window.webContents.on('before-input-event', (event, input) => {
            // Allow F12 to toggle DevTools in development only
            if (input.key === 'F12') {
                if (is.dev) {
                    window.webContents.toggleDevTools()
                }
                event.preventDefault()
            }
        })
    })

    // IPC Handlers

    // Open fullscreen terminal window
    ipcMain.handle('open-fullscreen-terminal', (_event, sessionIds: string[]) => {
        if (sessionIds && sessionIds.length > 0) {
            createFullscreenTerminalWindow(sessionIds)
            return true
        }
        return false
    })

    // Sync grid window sessions (main ↔ grid, both windows stay in sync)
    ipcMain.handle('sync-grid-sessions', (_event, sessionIds: string[]) => {
        if (gridWindow && !gridWindow.isDestroyed()) {
            gridWindow.webContents.send('grid-sessions-updated', sessionIds)
            // Also update main window's gridViewSessionIds to stay in sync
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('grid-view-state-changed', true, sessionIds)
            }
            return true
        }
        return false
    })

    // ============================================
    // Autocron IPC Handlers (Loop tab › Autocron)
    // ============================================

    const cronResult = <T>(fn: () => T): IPCResult<T> => {
        try {
            return { success: true, data: fn() }
        } catch (e: any) {
            return { success: false, error: e.message }
        }
    }
    ipcMain.handle(CRON_CHANNELS.list, () => cronResult(() => cronService.state()))
    ipcMain.handle(CRON_CHANNELS.create, (_, input: CronInput) => cronResult(() => {
        const made = cronService.create(input, CRON_MADE_IN_WINDOW)
        if (!made.ok) throw new Error(made.message)
        return made.cron
    }))
    ipcMain.handle(CRON_CHANNELS.update, (_, { id, input, seen }: { id: string; input: CronInput; seen?: CronView }): CronSaveResult => {
        const updated = cronResult(() => cronService.update(id, input, seen))
        if (!updated.data) return { success: false, error: updated.error }
        const { data } = updated
        return data.ok ? { success: true, data: data.cron } : { success: false, error: data.message, ...(data.changed ? { changed: data.changed } : {}) }
    })
    ipcMain.handle(CRON_CHANNELS.remove, (_, { id }: { id: string }) => cronResult(() => cronService.remove(id)))
    ipcMain.handle(CRON_CHANNELS.run, async (_, { id }: { id: string }) => {
        try {
            return { success: true, data: await cronService.runNow(id) }
        } catch (e: any) {
            return { success: false, error: e.message }
        }
    })
    ipcMain.handle(CRON_CHANNELS.openSession, async (_, { sessionId, terminal }: { sessionId: string; terminal?: CronOpenTerminal }): Promise<IPCResult<boolean>> => {
        try {
            return { success: true, data: await cronService.openSession(sessionId, terminal && typeof terminal === 'object'
                ? { command: typeof terminal.command === 'string' ? terminal.command.slice(0, 200) : undefined }
                : undefined) }
        } catch (e: any) {
            return { success: false, error: e.message }
        }
    })

    // ============================================
    // Loop Dashboard IPC Handlers
    // ============================================

    // The main window's Loop tab came to the front or went behind (fb-1204 6a5d4ff2 — the Loop window is gone).
    ipcMain.on(LOOP_CHANNELS.pageActive, (event, active: unknown) => {
        if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return
        loopPageActive = active === true
    })

    // Get current LoopState snapshot.
    ipcMain.handle(LOOP_CHANNELS.list, (): IPCResult<LoopState> => {
        try {
            return { success: true, data: loopManager.getState() }
        } catch (e: any) {
            console.error('[loop-list] ERROR:', e)
            return { success: false, error: e.message }
        }
    })

    // Promote a workspace to a LoopProject.
    // Preload sends a wrapped payload ({ workspaceId }); destructure it here.
    ipcMain.handle(LOOP_CHANNELS.promote, (_, { workspaceId }: PromoteToLoopRequest): IPCResult<LoopState> => {
        try {
            return { success: true, data: loopManager.promote(workspaceId) }
        } catch (e: any) {
            console.error('[loop-promote] ERROR:', e)
            return { success: false, error: e.message }
        }
    })

    // Create (or return existing) LoopSession for a LoopProject.
    ipcMain.handle(LOOP_CHANNELS.openTerminal, (_, { loopProjectId }: OpenLoopTerminalRequest): IPCResult<LoopSession | null> => {
        try {
            return { success: true, data: loopManager.openTerminal(loopProjectId) }
        } catch (e: any) {
            console.error('[loop-open-terminal] ERROR:', e)
            return { success: false, error: e.message }
        }
    })

    // Restart a stopped loop session.
    ipcMain.handle(LOOP_CHANNELS.restart, (_, { loopSessionId }: RestartLoopRequest): IPCResult<LoopSession | null> => {
        try {
            return { success: true, data: loopManager.restart(loopSessionId) }
        } catch (e: any) {
            console.error('[loop-restart] ERROR:', e)
            return { success: false, error: e.message }
        }
    })

    // Remove a LoopProject and its sessions.
    ipcMain.handle(LOOP_CHANNELS.remove, (_, { loopProjectId }: RemoveLoopProjectRequest): IPCResult<LoopState> => {
        try {
            return { success: true, data: loopManager.remove(loopProjectId) }
        } catch (e: any) {
            console.error('[loop-remove] ERROR:', e)
            return { success: false, error: e.message }
        }
    })

    // Get LoopDetectionConfig.
    ipcMain.handle(LOOP_CHANNELS.getConfig, (): IPCResult<LoopDetectionConfig> => {
        try {
            return { success: true, data: loopManager.getConfig() }
        } catch (e: any) {
            console.error('[loop-get-config] ERROR:', e)
            return { success: false, error: e.message }
        }
    })

    // Set LoopDetectionConfig.
    ipcMain.handle(LOOP_CHANNELS.setConfig, (_, config: LoopDetectionConfig): IPCResult<LoopDetectionConfig> => {
        try {
            return { success: true, data: loopManager.setConfig(config) }
        } catch (e: any) {
            console.error('[loop-set-config] ERROR:', e)
            return { success: false, error: e.message }
        }
    })

    /**
     * Codex picks its own conversation id, so after a terminal starts Codex we
     * watch for the rollout it writes and record the id — the restart then
     * resumes that conversation instead of opening a blank one.
     */
    /** `startedAt`: when that Codex started, if it was not just now (a pty taken over from the daemon — R3). */
    const startCodexCapture = (terminalId: string, baseCommand: string, startedAt = Date.now()): void => {
        const workspaces = store.get('workspaces') as Workspace[]
        const owner = workspaces.find((w) => w.sessions.some((s: TerminalSession) => s.id === terminalId))
        const session = owner?.sessions.find((s: TerminalSession) => s.id === terminalId)
        if (!owner || !session || session.remote) return
        stopCodexCapture(terminalId)
        const shellPid = [...terminalManager.listPtyPids()].find(([, id]) => id === terminalId)?.[0]
        const stop = codexSessionLocator.watch(session.cwd || owner.path, startedAt, (cliSessionId) => {
            codexCaptureStops.delete(terminalId)
            console.log(`[codex-session] ${terminalId} → ${cliSessionId}`)
            persistDetectedSession({ terminalId, cliSessionId, cliToolName: 'codex', baseCommand })
            setCodexAwaitingFirstMessage(terminalId, false)
        }, { terminalId, shellPid })
        codexCaptureStops.set(terminalId, stop)
        // the Chat is there from the start; its first message makes the rollout this watch finds
        setCodexAwaitingFirstMessage(terminalId, true)
    }
    cliSessionTracker.onCodexStarted = startCodexCapture
    watchCodexStart = startCodexCapture
    // A pty the terminal daemon kept (decision 0023) comes back without what the previous app held in memory: a Codex
    // still before its first message had a watch for its rollout. Re-arm it from what is running (cross review R3).
    terminalManager.events.on('adopted', (id: string) => {
        void (async () => {
            const session = ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((w) => w.sessions).find((s) => s.id === id)
            if (!session || session.remote || (session.cliToolName === 'codex' && session.cliSessionId)) return
            const front = await terminalManager.foregroundAgent(id).catch(() => null)
            if (front?.kind !== 'codex' || codexCaptureStops.has(id)) return
            // Its rollout is stamped with when it started (before the restart), not with now.
            startCodexCapture(id, session.cliToolName === 'codex' && session.cliCommand ? session.cliCommand : 'codex', front.startedAt ?? Date.now())
        })()
    })
    const resumeChecks = new Map<string, symbol>()
    cliSessionTracker.onCodexResumed = (terminalId, cliSessionId, baseCommand) => {
        const token = Symbol()
        resumeChecks.set(terminalId, token)
        // Keystrokes and pasted commands are only hints. The running process must confirm them.
        void (async () => {
            const until = Date.now() + 4000
            while (Date.now() < until && resumeChecks.get(terminalId) === token) {
                const front = await terminalManager.foregroundAgent(terminalId)
                if (front.kind === 'codex') {
                    if (codexResumeFromArgv(front.argv ?? '')?.toLowerCase() === cliSessionId.toLowerCase()) {
                        const session = (store.get('workspaces') as Workspace[]).flatMap((w) => w.sessions).find((s) => s.id === terminalId)
                        // A prepared fallback command must not replace the original stored options.
                        if (session?.cliToolName === 'codex' && session.cliSessionId?.toLowerCase() === cliSessionId.toLowerCase()) return
                        await agentConversations.connect(terminalId, { agent: 'codex', id: cliSessionId, force: true }, { baseCommand })
                        persistDetectedSession({ terminalId, cliSessionId, cliToolName: 'codex', baseCommand }) // seen running: not a link made by hand
                        return
                    }
                }
                if (front.kind === 'claude' || front.kind === 'none') return
                await new Promise((resolve) => setTimeout(resolve, 100))
            }
        })().catch((error) => console.warn('[codex-session] resume was not linked:', error instanceof AgentConversationError ? error.code : error))
            .finally(() => { if (resumeChecks.get(terminalId) === token) resumeChecks.delete(terminalId) })
    }

    // A remote session's launcher, rewritten from the stored target each time its terminal starts (0018).
    ipcMain.handle('get-remote-launch-command', async (_event, sessionId: string): Promise<string | undefined> => {
        const remote = sessionById(sessionId)?.remote
        if (!remote) return undefined
        // in the host's daemon (decision 0024): the pty is a shell there already — type only its command, and nothing
        // when it did not start (there is no shell on this Mac to type into)
        if (remote.via === 'daemon') {
            if (!terminalManager.remoteDaemonStarted(sessionId)) return undefined
            const start = remoteStarts.get(sessionId)
            if (!start) return undefined
            startRemoteAgent(sessionId, launchStep(start, remote.command, savedRemoteConversation(sessionId)) !== 'type')
            return undefined
        }
        try {
            return remoteSessions.launchCommand(sessionId, remote)
        } catch (error) {
            console.error('[remote] could not write the launcher:', error)
            awaitingStartCommand.delete(sessionId)
            return undefined
        }
    })

    // Settings › Remote hosts «Sessions from other Macs» (decision 0024) — saved at once, like the host list.
    ipcMain.handle('closed-here-list', listClosedHere)
    ipcMain.handle('closed-here-restore', (_event, id: unknown) => typeof id === 'string' && restoreClosedHere(id))
    ipcMain.handle('session-link-targets', sessionLinkTargets)
    ipcMain.handle('sessions-from-other-macs-get', () => foreignSessions.settings())
    ipcMain.handle('sessions-from-other-macs-set', (_e, enabled: unknown) => foreignSessions.setEnabled(enabled === true))
    ipcMain.handle('bot-webhooks-get', () => botWebhooks.view())
    ipcMain.handle('bot-webhooks-change', (event, input) => {
        if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
            throw new Error('Open Settings in the main window to change webhooks.')
        }
        return botWebhooks.change(input)
    })
    ipcMain.handle('local-claude-account-get', () => localClaudeAccount.view())
    ipcMain.handle('local-claude-account-set', (_e, input: unknown) => localClaudeAccount.set(input))

    // Settings › Remote hosts (decision 0021). `list-ssh-hosts` now feeds only «Import from ssh config».
    ipcMain.handle('list-ssh-hosts', (): string[] => importableSshAliases(remoteSessions.hosts(), remoteHostStore.list()))
    ipcMain.handle('remote-hosts-list', () => remoteHostStore.list())
    const hostResult = (result: ReturnType<RemoteHostStore['add']>) =>
        result.ok ? result : { ok: false as const, error: result.error, message: result.error === 'not_found' ? 'That host is no longer in the list.' : REMOTE_HOST_ERROR_TEXT[result.error] }
    ipcMain.handle('chat-macs', () => chatMacs(remoteHostStore.list(), onboardingStore.get()?.mainAgent))
    ipcMain.handle('chat-open-on-mac', (_e, sessionId: unknown, macId: unknown, task: unknown) => {
        if (typeof sessionId !== 'string' || typeof macId !== 'string' || typeof task !== 'string') return { status: 'rejected', message: 'Nothing to send.' }
        return openOnMac(sessionId, macId, task, {
            hosts: () => remoteHostStore.list(),
            mainAgent: () => onboardingStore.get()?.mainAgent,
            workspaceOf: (id) => storedWorkspaces().find((workspace) => workspace.sessions?.some((session) => session.id === id))?.id,
            open: (input) => controlApiService.openSession(input),
            startFailure: (id) => terminalManager.startFailure(id),
            refusal: (id) => remoteRefusal(id),
            close: (id) => void controlApiService.closeSession(id)
        })
    })
    ipcMain.handle('remote-hosts-add', (_e, input: unknown) => hostResult(remoteHostStore.add((input ?? {}) as RemoteHostInput)))
    ipcMain.handle('remote-hosts-update', (_e, id: unknown, input: unknown) =>
        typeof id === 'string' ? hostResult(remoteHostStore.update(id, (input ?? {}) as RemoteHostInput)) : { ok: false, error: 'not_found', message: 'That host is no longer in the list.' })
    ipcMain.handle('remote-hosts-remove', (_e, id: unknown) => typeof id === 'string' && remoteHostStore.remove(id))
    ipcMain.handle('remote-hosts-check', async (_e, id: unknown) => {
        const entry = typeof id === 'string' ? remoteHostStore.list().find((host) => host.id === id) : undefined
        if (!entry) return { connected: false, error: 'That host is no longer in the list.', tookMs: 0 }
        // a host that is off can still be checked: Check is how the person sees whether to turn it back on
        const destination = remoteHostDestination(entry.target)
        return destination ? checkRemoteHost(destination, { sshBinary: remoteSshBinary, productName: remoteHostAppName }) : { connected: false, error: 'Not a valid ssh destination.', tookMs: 0 }
    })
    // Settings › Remote hosts › My Macs (decision 0035): logins are agreed to here only, in the app's own window
    const fromMainWindow = (event: Electron.IpcMainInvokeEvent): void => {
        if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Open Settings in the main window to change your Macs.')
    }
    ipcMain.handle('mac-group-get', () => {
        void readOwnReach().catch((error) => console.warn('[group] could not read how this Mac is reached:', error))
        return macGroup.view()
    })
    ipcMain.handle('mac-group-remove-plan', (_e, macId: unknown) => (typeof macId === 'string' ? macGroup.removePlan(macId) : null))
    ipcMain.handle('mac-group-remove', (event, macId: unknown, shown: unknown) => {
        fromMainWindow(event)
        return macGroup.remove(typeof macId === 'string' ? macId : '', shown && typeof shown === 'object' ? shown : {})
    })
    ipcMain.handle('mac-group-stop-waiting', (event, macId: unknown) => {
        fromMainWindow(event)
        if (typeof macId === 'string') macGroup.stopWaiting(macId)
    })
    ipcMain.handle('mac-add-start', (event, address: unknown, newKey: unknown) => {
        fromMainWindow(event)
        return addMac.start(typeof address === 'string' ? address : '', newKey === true)
    })
    ipcMain.handle('mac-add-sign-in', (event, cols: unknown, rows: unknown) => {
        fromMainWindow(event)
        const size = (value: unknown, fallback: number): number => (typeof value === 'number' && value >= 2 && value <= 500 ? Math.floor(value) : fallback)
        return addMac.signIn({ cols: size(cols, 80), rows: size(rows, 10) })
    })
    // what is typed here can be a password: it goes to ssh's terminal and nowhere else, no log included
    ipcMain.on('mac-add-type', (event, data: unknown) => {
        if (event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame && typeof data === 'string') addMac.type(data)
    })
    ipcMain.handle('mac-add-look', (event) => {
        fromMainWindow(event)
        return addMac.look()
    })
    ipcMain.handle('mac-add-confirm', (event) => {
        fromMainWindow(event)
        return addMac.confirm()
    })
    ipcMain.handle('mac-add-cancel', (event) => {
        fromMainWindow(event)
        addMac.cancel()
    })
    ipcMain.handle('mac-group-confirm', (event, macIds: unknown, shown: unknown) => {
        fromMainWindow(event)
        const seen = readGroupShown(shown)
        if (!seen) return { ok: false, message: 'Could not change the group.' }
        return macGroup.confirm(Array.isArray(macIds) ? macIds.filter((id): id is string => typeof id === 'string') : [], undefined, { shown: seen })
    })
    ipcMain.handle('mac-group-make-logins', (event, macId: unknown) => {
        fromMainWindow(event)
        return macGroup.makeLogins(typeof macId === 'string' ? macId : '')
    })
    ipcMain.handle('mac-group-not-now', (event) => {
        fromMainWindow(event)
        macGroup.notNow()
    })
    ipcMain.handle('get-remote-session-states', () => remoteSessions.infos())
    // ④: the person's «Retry now» on a dropped remote session
    ipcMain.handle('remote-retry-now', (_, sessionId: unknown) =>
        typeof sessionId === 'string' && remoteSessions.retryNow(sessionId, ptyPidOf(sessionId), 'person'))
    const otherMac = (macId: unknown): string | null => (typeof macId === 'string' && macId ? macId : null)
    ipcMain.handle('resources-macs', () => ({ here: thisMacName(), others: hostCatalog.otherMacs() }))
    ipcMain.handle('resources-now', (_e, macId: unknown): Promise<ResourceAnswer<ResourcesNow>> | ResourceAnswer<ResourcesNow> => {
        const there = otherMac(macId)
        return there ? otherMacResources.current(there) : { ok: true, value: resourceHistory.current() }
    })
    ipcMain.handle('resources-app-version', (_e, macId: unknown): Promise<string | null> | string => {
        const there = otherMac(macId)
        return there ? otherMacResources.appVersion(there) : app.getVersion()
    })
    ipcMain.handle('resources-history', (_e, macId: unknown, raw: unknown): Promise<ResourceAnswer<ResourceHistoryView>> | ResourceAnswer<ResourceHistoryView> => {
        const asked = readHistoryRequest(raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}, Date.now())
        if (!asked.ok) return asked
        const there = otherMac(macId)
        return there ? otherMacResources.history(there, asked.value.from, asked.value.to, asked.value.points) : { ok: true, value: resourceHistory.history(asked.value) }
    })
    ipcMain.handle('resources-at', (_e, macId: unknown, raw: unknown): Promise<ResourceAnswer<ResourcesAtView>> | ResourceAnswer<ResourcesAtView> => {
        const asked = readAtRequest(raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}, Date.now())
        if (!asked.ok) return asked
        const there = otherMac(macId)
        return there ? otherMacResources.at(there, asked.value.time, asked.value.limit) : { ok: true, value: resourceHistory.at(asked.value.time, asked.value.limit) }
    })
    ipcMain.handle('host-catalog-get', () => hostCatalog.state())
    ipcMain.handle('shared-work-get', (_e, kind: unknown) => ({
        macs: hostCatalog.otherMacs(),
        items: isSharedKind(kind) ? hostCatalog.items(kind).filter((entry) => !entry.own).map(({ owner, item }) => ({ owner, item })) : []
    }))
    ipcMain.handle('shared-loop-act', (_e, macId: unknown, id: unknown, action: unknown, rev: unknown) => sharedLoops.act(macId, id, action, rev))
    ipcMain.handle('shared-loop-create', (_e, macId: unknown, input: unknown) => sharedLoops.create(macId, input))
    ipcMain.handle('shared-checklist-whole', (_e, macId: unknown, id: unknown) => sharedChecklists.whole(macId, id))
    ipcMain.handle('shared-checklist-edit', (_e, macId: unknown, id: unknown, edit: unknown, rev: unknown) => sharedChecklists.edit(macId, id, edit, rev))
    ipcMain.handle('shared-cron-detail', (_e, macId: unknown, cronId: unknown) => sharedCrons.detail(macId, cronId))
    ipcMain.handle('shared-cron-act', (_e, macId: unknown, cronId: unknown, action: unknown, rev: unknown) => sharedCrons.act(macId, cronId, action, rev))
    ipcMain.handle('shared-cron-save', (_e, macId: unknown, cronId: unknown, input: unknown, rev: unknown) => sharedCrons.save(macId, cronId, input, rev))
    ipcMain.handle('shared-cron-choices', (_e, macId: unknown) => sharedCrons.choices(macId))
    ipcMain.handle('shared-cron-open-run', (_e, macId: unknown, cronId: unknown, runId: unknown) => sharedCrons.openRun(macId, cronId, runId))
    // Retry on a host that does not answer (decision 0030): its daemon and its API are asked now, window or not
    ipcMain.handle('host-catalog-retry', async () => {
        await Promise.all([hostCatalog.retry(), hostSessions.tick()])
        hostCatalog.emit()
        return hostCatalog.state()
    })
    // the main window's `online` event: the network came back — launchers waiting between tries go now
    ipcMain.on('remote-network-online', (event) => {
        if (mainWindow && event.sender === mainWindow.webContents) retryRemoteSessions('wake')
    })
    ipcMain.handle('list-remote-tmux-sessions', (_e, host: unknown) =>
        typeof host === 'string' ? remoteSessions.listTmuxSessions(host, remoteTmuxHeld(host)) : { sessions: [], error: 'Not a valid ssh host' })

    ipcMain.handle('startup-repository', (_event, terminalId: string) => {
        const session = ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap(w => w.sessions).find(s => s.id === terminalId)
        if (!session || session.remote || session.fromOtherMac || chatAgentOf(session.cliToolName) !== 'claude') return null
        return startupRepository(session.cwd, os.homedir())
    })

    ipcMain.handle('get-session-resume-command', async (_event, terminalId: string): Promise<string | undefined> => {
        await ensureShellAliases()
        const session = ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((w) => w.sessions).find((s) => s.id === terminalId)
        const agent = chatAgentOf(session?.cliToolName)
        const command = session?.cliSessionId && agent ? await conversationResumeCommand(agent, session.cliSessionId, savedCommandOf(session), claudeHomeOf(session)) : undefined
        if (command === undefined) {
            pendingSessionRestores.delete(terminalId)
            awaitingStartCommand.delete(terminalId)
        }
        return command
    })

    ipcMain.handle('watch-codex-session', (_, sessionId: string, command: string): boolean => {
        const resumed = cliSessionTracker.codexResume(command)
        if (resumed) {
            cliSessionTracker.onCodexResumed?.(sessionId, resumed.id, resumed.baseCommand)
            return true
        }
        if (!cliSessionTracker.isCodexStart(command)) return false
        startCodexCapture(sessionId, command.trim())
        return true
    })

    // CLI Session Tracker: when a CLI tool is detected from manual typing
    cliSessionTracker.onSessionDetected = (info) => {
        persistDetectedSession(info)
        // Additive: notify LoopManager so it can attach the cliSessionId to the
        // matching LoopSession (enables --resume on restart).  No-op if the
        // terminalId does not belong to any LoopSession.
        loopManager.noteCliSession(info)
    }

    // The saved link of every session, so a sync tells again a conversation it reported before when the
    // saved link has moved on since (another tool in between, or cleared on exit — rel-1390).
    const storedLinks = (): Map<string, TerminalSession> =>
        new Map(((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((w) => w.sessions ?? []).map((s) => [s.id, s]))
    // Follow the conversation Claude is actually on (it changes on /resume),
    // so a restart resumes that one rather than the id injected at start.
    const claudeSessionSync = new ClaudeSessionSync({
        storedLinks,
        configDir: claudeConfigDir,
        ptyPids: () => terminalManager.listPtyPids(),
        lineEnteredAt: (terminalId) => terminalManager.lineEnteredAt(terminalId),
        intervalMs: Number(process.env.CLIMANAGER_CLAUDE_SYNC_MS) || undefined,
        onConversation: (terminalId, cliSessionId, found) => {
            const workspaces = (store.get('workspaces') as Workspace[] | undefined) ?? []
            const session = workspaces.flatMap((w) => w.sessions ?? []).find((s) => s.id === terminalId)
            const isLinked = session?.cliSessionId === cliSessionId && session.claudeConfigDir === found.home
            // The process says what the saved line is worth, not what an emptied link had: then the words are looked at
            const hasItsLine = session?.cliToolName === 'claude' && Boolean(session.cliCommand)
            const sameProcess = found.home ? hasItsLine && (found.sameProcess || session?.claudeProcess === found.process) : found.sameProcess
            if (!session || (isLinked && (!found.home || sameProcess))) return
            // Its words or the session's cannot be read yet, which is not the same as other words. `ps` prints the bare name in
            // brackets or parentheses for a process whose arguments it cannot get.
            if (found.home && !sameProcess && (!areShellAliasesRead || /^\s*(?:[([].*[)\]])?\s*$/.test(found.argv))) return false
            const resolveAlias = (name: string): string | undefined => cliSessionTracker.resolveAlias(name)
            const baseCommand = cliSessionTracker.commandOfFoundClaude(terminalId, { ...found, sameProcess }, ...claudeCommandsOf(session, found.home, resolveAlias))
            if (isLinked && session.cliCommand) {
                // an alias the app could not read says nothing of its options
                if (!decideAgentCommand(session.cliCommand, 'claude', resolveAlias).recognized) return
                if (decideAgentCommand(baseCommand, 'claude', resolveAlias).storedCommand === session.cliCommand) {
                    session.claudeProcess = found.process
                    store.set('workspaces', workspaces)
                    return
                }
            }
            console.log(`[claude-session] ${terminalId} → ${cliSessionId} (was ${session.cliSessionId ?? 'none'})`)
            persistDetectedSession({
                terminalId,
                cliSessionId,
                cliToolName: 'claude',
                // Keep the recorded command, or the original preparation when no command was captured.
                baseCommand,
                claudeConfigDir: found.home,
                claudeProcess: found.process
            })
        }
    })
    // The Antigravity CLI conversation each terminal shows (the lock its agy holds), the same way.
    const agySessionSync = new AgySessionSync({
        storedLinks,
        dataDir: agyHome,
        ptyPids: () => terminalManager.listPtyPids(),
        intervalMs: Number(process.env.CLIMANAGER_AGY_SYNC_MS) || undefined,
        onConversation: (terminalId, cliSessionId, command) => {
            const workspaces = (store.get('workspaces') as Workspace[] | undefined) ?? []
            const session = workspaces.flatMap((w) => w.sessions ?? []).find((s) => s.id === terminalId)
            if (!session || (session.cliToolName === 'agy' && session.cliSessionId === cliSessionId)) return
            console.log(`[agy-session] ${terminalId} → ${cliSessionId} (was ${session.cliSessionId ?? 'none'})`)
            persistDetectedSession({ terminalId, cliSessionId, cliToolName: 'agy', baseCommand: command })
        }
    })
    // The OpenCode session each terminal shows (its command line, or its folder and terminal title), the same way.
    const opencodeSessionSync = new OpencodeSessionSync({
        storedLinks,
        defaultStore: opencodeStore,
        ptyPids: () => terminalManager.listPtyPids(),
        title: (terminalId) => terminalMirror.title(terminalId),
        intervalMs: Number(process.env.CLIMANAGER_OPENCODE_SYNC_MS) || undefined,
        screen: (id) => terminalMirror.screen(id),
        onUnbound: (terminalId, previousId) => {
            const workspaces = storedWorkspaces()
            for (const workspace of workspaces) {
                const session = workspace.sessions.find(s => s.id === terminalId)
                if (!session || session.remote || session.cliToolName !== 'opencode' || session.cliSessionId !== previousId) continue
                delete session.cliSessionId
                session.initialCommand = opencodeInitialAfterNew(session.initialCommand, session.cliCommand)
                store.set('workspaces', workspaces)
                broadcast('cli-session-detected', {
                    workspaceId: workspace.id, sessionId: terminalId, cliToolName: session.cliToolName, cliCommand: session.cliCommand
                })
                break
            }
        },
        onSession: (terminalId, cliSessionId, command) => {
            const workspaces = (store.get('workspaces') as Workspace[] | undefined) ?? []
            const session = workspaces.flatMap((w) => w.sessions ?? []).find((s) => s.id === terminalId)
            if (!session || (session.cliToolName === 'opencode' && session.cliSessionId === cliSessionId)) return
            console.log(`[opencode-session] ${terminalId} → ${cliSessionId} (was ${session.cliSessionId ?? 'none'})`)
            persistDetectedSession({ terminalId, cliSessionId, cliToolName: 'opencode', baseCommand: command })
        }
    })
    forgetClaudeSession = (id) => {
        claudeSessionSync.forget(id)
        agySessionSync.forget(id)
        opencodeSessionSync.forget(id)
    }
    firstPromptFiles.clear()
    liveClaudeConversation = (id) => claudeSessionSync.conversationOf(id)
    isDetachedClaude = (id, conversation) => claudeSessionSync.isDetachedFrom(id, conversation)
    knownClaudeHomes = () => claudeSessionSync.knownHomes()
    claudeSessionSync.start()
    agySessionSync.start()
    terminalManager.events.on('created', id => opencodeSessionSync.forget(id))
    terminalMirror.onParsed(id => opencodeSessionSync.noteScreen(id))
    opencodeSessionSync.start()
    setInterval(() => {
        const linked = (): CodexLink[] => {
            const shells = new Map([...terminalManager.listPtyPids()].map(([pid, id]) => [id, pid]))
            return storedWorkspaces().flatMap((w) => w.sessions.flatMap((s) => s.cliToolName === 'codex' && s.cliSessionId && !s.remote && !codexCaptureStops.has(s.id) && shells.has(s.id)
                ? [{ terminalId: s.id, shellPid: shells.get(s.id)!, cwd: s.cwd || w.path, id: s.cliSessionId, pinnedAt: s.cliSessionPinnedAt }] : []))
        }
        void codexSessionLocator.follow(linked, (terminalId, cliSessionId) => {
            persistDetectedSession({ terminalId, cliSessionId, cliToolName: 'codex', baseCommand: storedLinks().get(terminalId)?.cliCommand ?? 'codex' })
        }).catch((error) => console.warn('[codex-session] follow failed:', error))
    }, CODEX_FOLLOW_MS).unref()

    // Update CLI session info on a session (from renderer, e.g., template rewrite)
    ipcMain.handle('update-session-cli-info', (_, workspaceId: string, sessionId: string, cliSessionId: string, cliToolName: string, cliCommand?: string): boolean => {
        console.log(`[update-session-cli-info] Persisting cliSessionId=${cliSessionId} for session=${sessionId}`)
        const workspaces = store.get('workspaces') as Workspace[]
        const ws = workspaces.find((w: Workspace) => w.id === workspaceId)
        if (!ws) return false
        const session = ws.sessions.find((s: TerminalSession) => s.id === sessionId)
        // a remote session's conversation is found on its host (decision 0018), never resumed here
        if (!session || session.remote) return false
        session.cliSessionId = cliSessionId
        session.cliToolName = cliToolName
        delete session.claudeConfigDir
        if (cliCommand) session.cliCommand = cliCommand
        store.set('workspaces', workspaces)
        botService.noteSession(session)
        starredMessages.conversationOpened(conversationOf(session))
        // The window's own copy of the session learns it too: the Chat button reads it, and a session
        // started from a template (`cldy` …) showed no Chat until the app restarted (fb a0699080 · fcd92be3).
        broadcast('cli-session-detected', { workspaceId, sessionId, cliSessionId, cliToolName, cliCommand: session.cliCommand })
        return true
    })

    // Clear CLI session info (when CLI tool exits)
    ipcMain.handle('clear-session-cli-info', (_, workspaceId: string, sessionId: string): boolean => {
        const workspaces = store.get('workspaces') as Workspace[]
        const ws = workspaces.find((w: Workspace) => w.id === workspaceId)
        if (!ws) return false
        const session = ws.sessions.find((s: TerminalSession) => s.id === sessionId)
        if (!session) return false
        delete session.cliSessionId
        delete session.cliToolName
        delete session.cliCommand
        delete session.claudeConfigDir
        delete session.claudeProcess
        store.set('workspaces', workspaces)
        return true
    })

    // Rewrite a command through CLISessionTracker (for template/initialCommand)
    ipcMain.handle('take-first-prompt', (event, sessionId: unknown): Promise<string> | string =>
        event.sender === mainWindow?.webContents && typeof sessionId === 'string' ? agentStarts.take(sessionId) : '')
    ipcMain.handle('rewrite-cli-command', async (_, command: string): Promise< { command: string; cliSessionId: string; cliToolName: string; baseCommand: string } | null> => {
        await ensureShellAliases()
        const result = cliSessionTracker.rewriteCommand(command)
        console.log(`[rewrite-cli-command] "${command}" → ${result ? `"${result.command}" (id=${result.cliSessionId})` : 'null (not a CLI tool)'}`)
        return result
    })

    ipcMain.handle('get-workspaces', async (_, restoring?: boolean) => {
        const settings = store.get('settings') as UserSettings | undefined
        const custom = settings?.homeWorkspacePath
        if (!restoring && custom?.trim() && homeWorkspaceShown(settings, storedWorkspaces().find(w => w.isHome))) {
            const exists = await workspaceReads.read(custom, 'home', () => access(custom).then(() => true, () => false))
            if (exists !== undefined && custom === (store.get('settings') as UserSettings)?.homeWorkspacePath) {
                checkedHome = { folder: custom, exists }
            }
        }
        const home = ensureHomeWorkspace(checkedHome)
        const rows = storedWorkspaces().filter(w => !w.isHome || w.id === home?.id)
        const requested = pendingHomePath()
        if (requested) {
            const row = rows.find(w => w.isHome)
            if (row) row.pendingHomePath = requested // response only
        }
        if (restoring) {
            const defaultView = remoteChatDefaults()
            for (const session of rows.flatMap(row => row.sessions ?? [])) {
                if (session.remote?.conversation && remoteTranscripts.hasReadableCopy(session.id)) {
                    session.remoteChatDefault = defaultView(session)
                }
            }
        }
        return workspacesInLoadOrder(rows)
    })

    ipcMain.handle('sync-worktree-workspaces', async (_, onlyFolder?: string, mode?: 'saved' | 'reload'): Promise<IPCResult<WorktreeSyncSummary>> => {
        try {
            const result = await syncWorktreeWorkspaces(onlyFolder, mode)
            if (result.pending) return { success: false, error: 'Some worktrees could not be checked. Their saved rows were kept. Try Reload Worktrees again.' }
            return { success: true, data: result }
        } catch (e: any) {
            console.error('[sync-worktree-workspaces] ERROR:', e)
            return { success: false, error: e.message, errorType: 'UNKNOWN_ERROR' }
        }
    })

    ipcMain.handle('add-workspace', async (): Promise<IPCResult<Workspace> | null> => {
        const result = await dialog.showOpenDialog({
            properties: ['openDirectory']
        })

        if (result.canceled || result.filePaths.length === 0) {
            return null
        }

        const dirPath = result.filePaths[0]
        const name = dirPath.split('/').pop() || 'Untitled'

        const newWorkspace: Workspace = {
            id: uuidv4(),
            name,
            path: dirPath,
            sessions: [
                {
                    id: uuidv4(),
                    name: 'Main',
                    cwd: dirPath,
                    createdAt: Date.now(),
                    terminalStarted: false,
                    type: 'regular'
                }
            ],
            createdAt: Date.now()
        }

        store.set('workspaces', [...storedWorkspaces(), newWorkspace])
        return { success: true, data: newWorkspace }
    })

    ipcMain.handle('remote-code-preview', (_, workspaceId: string) => {
        const workspace = storedWorkspaces().find(row => row.id === workspaceId)
        return workspace ? remoteCodePreview(workspace.path) : null
    })

    const dialogUploads = new Map<string, AbortController>()
    ipcMain.on('remote-code-cancel', ({ sender }, id: unknown) => {
        if (validCodeId(id)) dialogUploads.get(`${sender.id}:${id}`)?.abort()
    })

    ipcMain.handle('add-session', async ({ sender }, workspaceId: string, type: 'regular' | 'worktree', branchName?: string, initialCommand?: string, sessionName?: string, templateId?: string, remoteRequest?: unknown): Promise<IPCResult<TerminalSession> | null> => {
        if (!(store.get('workspaces') as Workspace[]).some((w: Workspace) => w.id === workspaceId)) return null

        // A remote session (decision 0018): the template's command runs on the host, so it moves into the
        // target and nothing is typed locally but the launcher.
        let remote: TerminalSession['remote']
        if (remoteRequest !== undefined && remoteRequest !== null) {
            // Settings › Remote hosts (0021): an entry id gives its destination; an entry that is off opens nothing
            const request = remoteRequest as { hostId?: unknown; host?: unknown; sendCode?: unknown }
            const resolved = resolveNewSessionHost(remoteHostStore.list(), request)
            if (!resolved.ok) {
                return { success: false, error: resolved.error === 'host_disabled' ? 'That host is turned off in Settings › Remote hosts' : 'That host is not in Settings › Remote hosts', errorType: 'UNKNOWN_ERROR' }
            }
            // the account is the entry's to decide, never the renderer's
            const target = normalizeRemoteTarget({ ...(remoteRequest as object), host: resolved.host, hostId: resolved.hostId, command: initialCommand, claudeAccount: undefined, via: resolved.via })
            if (!target) return { success: false, error: 'Not a valid ssh host or remote folder', errorType: 'UNKNOWN_ERROR' }
            // attaching (④): never to a tmux session another stored session shows — two windows fight over its size
            if (target.tmux && remoteTmuxHeld(target.host).some((ref) => ref.socket === target.tmux!.socket && ref.name === target.tmux!.name)) {
                return { success: false, error: 'Another session already shows that tmux session', errorType: 'UNKNOWN_ERROR' }
            }
            remote = target
            const id = (request.sendCode as { id?: unknown } | undefined)?.id
            const key = validCodeId(id) ? `${sender.id}:${id}` : ''
            const upload = request.sendCode === undefined ? undefined : new AbortController()
            if (upload) {
                if (!key || dialogUploads.has(key) || type !== 'regular') return null
                dialogUploads.set(key, upload)
            }
            try {
                if (!target.tmux) {
                    const account = await remoteClaudeAccountFor(resolved.claudeAccount)
                    if (account) target.claudeAccount = account
                }
                if (upload) {
                    await ensureShellAliases()
                    const workspace = storedWorkspaces().find(row => row.id === workspaceId)
                    if (!workspace) return null
                    remote = await sendRemoteCode(remoteSshBinary, workspace.path, target, request.sendCode, { signal: upload.signal })
                }
            } catch (error) {
                if (!upload) throw error
                return { success: false, error: error instanceof RemoteCodeError ? error.message : 'Could not send this commit.', errorType: 'UNKNOWN_ERROR' }
            } finally {
                if (upload) dialogUploads.delete(key)
            }
        }

        // Worktree is now created as a separate workspace, not a session
        if (type === 'worktree') {
            console.warn('Use add-worktree-workspace instead')
            return null
        }

        // aliases decide whether a template command is an agent (cld → claude) for the open-in-Chat flag below
        if (!remote?.code) await ensureShellAliases()
        // Only a template that exists is remembered — the Related dialog's "plain terminal" choice
        // has an id of its own that is not a template.
        const templates = (store.get('customTemplates') as TerminalTemplate[] | undefined) ?? []
        // the + menu's built-in Claude Code / Codex rows count as templates too (no logo — the plain icon)
        const knownTemplateId = typeof templateId === 'string' && (templates.some(t => t.id === templateId) || BUILTIN_AGENT_TEMPLATES.some(t => t.id === templateId)) ? templateId : undefined

        // Read after every await above (agent-swap for «Follow aswap», the shell aliases): a session made meanwhile is
        // in the store, and a list read before the wait would be saved over it (independent review 2026-12-03)
        const workspaces = store.get('workspaces') as Workspace[]
        const workspace = workspaces.find((w: Workspace) => w.id === workspaceId)
        if (!workspace) return null

        const newSession: TerminalSession = {
            createdAt: Date.now(),
            terminalStarted: false,
            id: uuidv4(),
            name: sessionName || 'Terminal',
            cwd: workspace.path,
            type,
            ...(remote ? { remote } : { initialCommand }),
            ...(knownTemplateId ? { templateId: knownTemplateId } : {}),
            // the renderer switches this new session to Chat once (fbe10f54)
            ...(newSessionOpensInChat({
                command: initialCommand,
                templateOpenIn: templates.find(t => t.id === knownTemplateId)?.openIn,
                appView: (store.get('settings') as UserSettings | undefined)?.newSessionView,
                remote: Boolean(remote),
                resolveAlias: (name) => cliSessionTracker.resolveAlias(name)
            }) ? { openInChat: true } : {})
        }

        workspace.sessions.push(newSession)

        // Update workspace in store
        store.set('workspaces', workspaces)

        return { success: true, data: newSession }
    })

    // The renderer switched a session to Chat once (fbe10f54): the hint is spent, so a Terminal choice made later
    // can never be undone by it — not even when the renderer's own storage is empty after a restart.
    ipcMain.handle('clear-open-in-chat', async (_, sessionId: string): Promise<boolean> => {
        const workspaces = store.get('workspaces') as Workspace[]
        let cleared = false
        for (const workspace of workspaces) {
            const session = workspace.sessions.find(s => s.id === sessionId)
            if (session?.openInChat) {
                delete session.openInChat
                cleared = true
            }
        }
        if (cleared) store.set('workspaces', workspaces)
        return cleared
    })

    // A session opened on Chat whose agent never started goes back to its terminal: only the shell is in front.
    ipcMain.handle('session-shell-in-front', async (_, sessionId: string): Promise<boolean> =>
        (await terminalManager.foregroundAgent(sessionId).catch(() => null))?.kind === 'shell')

    // Create worktree as a separate workspace
    ipcMain.handle('add-worktree-workspace', async (_, parentWorkspaceId: string, branchName: string): Promise<IPCResult<Workspace>> => {
        const workspaces = store.get('workspaces') as Workspace[]
        const parentWorkspace = workspaces.find((w: Workspace) => w.id === parentWorkspaceId)

        if (!parentWorkspace) {
            return { success: false, error: 'Parent workspace not found', errorType: 'UNKNOWN_ERROR' }
        }

        const git = simpleGit(parentWorkspace.path)
        const settings = store.get('settings') as UserSettings

        // Replace slashes in branch name with hyphens
        const sanitizedBranchName = branchName.replace(/\//g, '-')

        // Determine worktree path: use custom path if set, otherwise default
        let worktreePath: string
        if (settings?.worktreePath) {
            // Custom path: {worktreePath}/{workspace-name}/{branch-name}
            worktreePath = path.join(settings.worktreePath, parentWorkspace.name, sanitizedBranchName)
        } else {
            // Default path: {workspace}/../{name}-worktrees/{branch}
            worktreePath = path.join(
                path.dirname(parentWorkspace.path),
                `${parentWorkspace.name}-worktrees`,
                sanitizedBranchName
            )
        }

        // Create worktree directory parent if it doesn't exist
        const worktreesDir = path.dirname(worktreePath)
        if (!existsSync(worktreesDir)) {
            mkdirSync(worktreesDir, { recursive: true })
        }

        const finish = worktreeEdits.begin(parentWorkspaceId)
        try {
            // Check if it's a git repository
            const isRepo = await git.checkIsRepo()
            if (!isRepo) {
                return { success: false, error: 'Not a git repository', errorType: 'NOT_A_REPO' }
            }

            // Check if branch already exists
            const branches = await git.branch()
            if (branches.all.includes(branchName)) {
                return { success: false, error: `Branch '${branchName}' already exists`, errorType: 'BRANCH_EXISTS' }
            }

            // Check if worktree path already exists
            if (existsSync(worktreePath)) {
                return { success: false, error: `Worktree path '${worktreePath}' already exists`, errorType: 'WORKTREE_EXISTS' }
            }

            // git worktree add -b <branch> <path>
            await git.raw(['worktree', 'add', '-b', branchName, worktreePath])

            // Create new worktree workspace
            // Save the current branch as baseBranch (the branch we branched from)
            const newWorktreeWorkspace: Workspace = {
                id: uuidv4(),
                name: branchName,
                path: worktreePath,
                worktreeFileId: (await worktreeFile(worktreePath))?.id ?? null,
                sessions: [
                    {
                        id: uuidv4(),
                        name: 'Main',
                        cwd: worktreePath,
                        createdAt: Date.now(),
                        terminalStarted: false,
                        type: 'regular'
                    }
                ],
                createdAt: Date.now(),
                parentWorkspaceId: parentWorkspaceId,
                branchName: branchName,
                baseBranch: branches.current || 'main'  // The branch we branched from
            }

            const current = storedWorkspaces()
            if (!current.some((w) => w.id === parentWorkspaceId)) {
                return { success: false, error: 'Parent workspace not found', errorType: 'UNKNOWN_ERROR' }
            }
            store.set('workspaces', [...current, newWorktreeWorkspace])
            return { success: true, data: newWorktreeWorkspace }
        } catch (e: any) {
            console.error('Failed to create worktree:', e)
            return { success: false, error: e.message, errorType: 'UNKNOWN_ERROR' }
        } finally {
            finish()
        }
    })

    ipcMain.handle('remove-workspace', async (_, id: string, deleteBranch: boolean = true) => {
        const workspaces = store.get('workspaces') as Workspace[]
        const workspace = workspaces.find((w: Workspace) => w.id === id)

        if (!workspace) return false
        let kept: { notice: string } | undefined

        // Prevent deletion of home workspace
        if (workspace.isHome) {
            console.log('[remove-workspace] Cannot delete home workspace')
            return false
        }

        const finish = worktreeEdits.begin(workspace.parentWorkspaceId ?? id)
        try {
            const sharedNotice = { notice: 'Only the row was removed. Another workspace uses this folder.' }
            const unconfirmed = { notice: `Only the row was removed: the worktree at ${workspace.path} could not be confirmed as this row's.` }
            if (workspace.parentWorkspaceId && workspace.branchName) {
                const parentWorkspace = workspaces.find((w: Workspace) => w.id === workspace.parentWorkspaceId)

                if (!parentWorkspace) kept = unconfirmed
                else {
                    const git = simpleGit(parentWorkspace.path)

                    const identity = await folderIdentity(workspace.path)
                    const savedPath = path.resolve(workspace.path).normalize()
                    const treePath = identity ?? savedPath
                    const trees = parseWorktreeListPorcelain(await git.raw(['worktree', 'list', '--porcelain']).catch(() => ''))
                    const others = storedWorkspaces().filter(w => w.id !== id)
                    const places = new Map<string, string | null | undefined>()
                    await eachWorkspace(others, async w => {
                        // The parent just answered our own Git query. Check its path with
                        // this operation, without waiting for a background listing of it.
                        const place = w.id === parentWorkspace.id && trees.length
                            ? await workspaceReads.read(workspace.path, 'owner', async () => (await realpath(w.path)).normalize()).catch(() => undefined)
                            : await folderIdentity(w.path)
                        places.set(w.path, place)
                    }, workspaceReads.timeoutMs)
                    const listed = trees.find(tree => tree.path.normalize() === treePath)
                    if (identity === null && listed && await folderIdentity(listed.path) !== null) kept = unconfirmed
                    const file = identity && listed ? await worktreeFile(listed.path) : null
                    const latest = storedWorkspaces()
                    const uncertain = latest.some(w => w.id !== id && places.get(w.path) === undefined)
                    const sharedPath = latest.some(w => {
                        if (w.id === id) return false
                        const other = path.resolve(w.path).normalize()
                        return other === savedPath || other === treePath || places.get(w.path) === treePath
                    })
                    if (sharedPath) kept = sharedNotice
                    else if (identity === undefined || !latest.some(w => w.id === id && w.path === workspace.path)) kept = unconfirmed
                    const branch = listed?.branchName
                    const { onSavedBranch, sameTree, legacyMatch } = worktreeMatch(workspace, branch, file)
                    if (branch && !onSavedBranch) kept = unconfirmed
                    if (identity !== null && !sameTree && !legacyMatch) kept = unconfirmed
                    if (identity === null && listed?.available) kept = unconfirmed
                    if (!kept && listed) {
                        try {
                            const force = !uncertain && (legacyMatch || (sameTree && onSavedBranch && listed.available))
                            if (!force) git.env({ PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C' })
                            await git.raw(['worktree', 'remove', listed.path, ...(force ? ['--force'] : [])])
                            console.log(`Removed worktree: ${workspace.path}`)
                        } catch (error) {
                            if (/modified or untracked files/i.test(String(error))) {
                                return { error: uncertain
                                    ? 'Kept uncommitted changes. Couldn’t check another workspace folder.'
                                    : 'Kept uncommitted changes. Move or discard them, then delete this workspace.' }
                            }
                            // Git drops the registration even when it cannot delete the whole folder: then it names the folder, the reason, and nothing more.
                            const said = String((error as Error).message)
                            const undeleted = `error: failed to delete '${listed.path}'`
                            if (said.startsWith(undeleted) && /^: [^':]+$/.test(said.slice(undeleted.length).trimEnd())) {
                                return { error: `Git removed the worktree’s registration but could not delete all of its folder at ${listed.path}. The branch was kept.` }
                            }
                            return { error: 'Git could not remove the worktree. Its workspace and branch were kept.' }
                        }
                    }

                    // Delete the local branch only if requested and this worktree was still on it.
                    if (!kept && deleteBranch && onSavedBranch) {
                        try {
                            // -D flag for force delete (including unmerged branches)
                            await git.branch(['-D', workspace.branchName])
                            console.log(`Deleted local branch: ${workspace.branchName}`)
                        } catch (e) {
                            console.error('Failed to delete branch:', e)
                            // Continue with workspace deletion even if branch deletion fails
                        }
                    }
                }
            }

            endedSessions.finishWhere((_session, workspaceId) => workspaceId === id)
            // Forget the sessions while they are still stored: a remote session's end (decision 0018) reads its
            // target from the store, and after the filter below it is gone — its tmux session would keep running.
            for (const session of storedWorkspaces().find(w => w.id === id)?.sessions ?? []) {
                if (!session.remote && !session.fromOtherMac) terminalManager.killTerminal(session.id)
                controlApiService.forgetSession(session.id, 'cleanup')
            }
            store.set('workspaces', withoutWorkspace(storedWorkspaces(), id))
            checklists.forgetWorkspace(id)
            return kept ?? true
        } finally {
            finish()
        }
    })

    ipcMain.handle('end-session-with-undo', (_, workspaceId: string, sessionId: string): boolean => {
        if (quitPhase !== 'ending') return endedSessions.end(workspaceId, sessionId)
        // Nobody will be there to undo it, and the window may be gone before its own steps are done: all of it, now.
        controlApiService.closeSession(sessionId, undefined, 'window')
        return true
    })
    ipcMain.handle('undo-session-end', (_, sessionId: string): boolean => endedSessions.undo(sessionId))
    ipcMain.handle('get-ended-sessions', () => endedSessions.rows())
    ipcMain.handle('remove-session', (_, workspaceId: string, sessionId: string) => {
        const workspaces = store.get('workspaces') as Workspace[]
        const workspace = workspaces.find((w: Workspace) => w.id === workspaceId)

        if (!workspace) return false

        controlApiService.forgetSession(sessionId)

        // Remove session from workspace
        workspace.sessions = workspace.sessions.filter(s => s.id !== sessionId)

        // Update store
        store.set('workspaces', workspaces.map(w =>
            w.id === workspaceId ? workspace : w
        ))
        controlApiService.afterSessionClosed(workspace)

        return true
    })

    const sessionEditFailure = (sessionId: string, error: unknown): { error: string } => {
        if (!(error instanceof ControlApiError)) throw error
        const remote = sessionById(sessionId)?.remote
        if (!remote?.hostOwned) return { error: error.message }
        const label = hostSessionsHosts(remoteHostStore.list()).find(h => h.target === remote.host)?.name ?? remoteHostLabel(remote.host)
        switch (error.code) {
            case 'ssh_failed': return { error: `Could not reach ${label}. Check the SSH connection.` }
            case 'remote_timeout': return { error: `${label} did not respond in time. Check the session there before retrying.` }
            case 'remote_api_off': return { error: `Open CLI Manager and enable the Control API on ${label}.` }
            case 'host_unavailable': return { error: `Enable ${label} in Settings → Remote hosts to edit this session.` }
            case 'host_edit_failed': return { error: `${label} did not accept the change (HTTP ${error.status}).` }
            case 'host_read_failed': return { error: `Could not verify the change on ${label}. Check the session there before retrying.` }
            default: return { error: error.message }
        }
    }

    ipcMain.handle('rename-session', async (_, workspaceId: string, sessionId: string, newName: string) => {
        try {
            await controlApiService.renameSession(sessionId, newName, { workspaceId })
            return true
        } catch (error) {
            return sessionEditFailure(sessionId, error)
        }
    })

    // Save session memo. `morePages` (pages 2..n) is left as stored when the caller does not send it.
    ipcMain.handle('update-session-memo', (_, workspaceId: string, sessionId: string, memo: string, morePages?: unknown, seen?: unknown, from?: unknown) => {
        const workspaces = store.get('workspaces') as Workspace[]
        const workspace = workspaces.find((w: Workspace) => w.id === workspaceId)
        const session = workspace?.sessions.find(s => s.id === sessionId)
        const texts = (value: unknown): string[] | undefined => Array.isArray(value) ? value.filter((page): page is string => typeof page === 'string') : undefined
        const pages = [memo, ...(texts(morePages) ?? [])]
        const edit = readMemoEdit(texts(seen), pages, from)
        if (!workspace || !session) {
            return endedSessions.saveMemo(sessionId, memo, texts(morePages), texts(seen), edit) ||
                closedMemos.lateSave(sessionId, pages, edit, Array.isArray(morePages))
        }

        return controlApiService.saveWindowMemo(sessionId, memo, texts(morePages), texts(seen), edit)
    })

    ipcMain.handle('star-memo-page', (_, sessionId: unknown, pages: unknown, index: unknown, on: unknown) => {
        if (typeof sessionId !== 'string' || !isMemoPages(pages) || typeof index !== 'number' || typeof on !== 'boolean') return null
        return controlApiService.starMemoPage(sessionId, pages, index, on) ?? closedMemos.star(sessionId, pages, index, on)
    })

    // 세션 순서 변경 핸들러
    ipcMain.handle('reorder-sessions', (_, workspaceId: string, sessionIds: string[]) => {
        const workspaces = store.get('workspaces') as Workspace[]
        const workspace = workspaces.find((w: Workspace) => w.id === workspaceId)

        if (!workspace) return false

        // sessionIds 순서대로 세션 정렬
        const reorderedSessions = sessionIds
            .map(id => workspace.sessions.find(s => s.id === id))
            .filter((s): s is TerminalSession => s !== undefined)
        // A session the list did not name stays, at the end: an order is never a way to delete one
        // (the sidebar hides reply threads from its rows — 1b965ad1)
        const named = new Set(sessionIds)
        const unnamed = workspace.sessions.filter(s => !named.has(s.id))

        workspace.sessions = [...reorderedSessions, ...unnamed]

        // Update store
        store.set('workspaces', workspaces.map(w =>
            w.id === workspaceId ? workspace : w
        ))

        return true
    })

    // Workspace order change handler
    ipcMain.handle('reorder-workspaces', (_, workspaceIds: string[]) => {
        const workspaces = store.get('workspaces') as Workspace[]

        // Reorder workspaces according to workspaceIds order
        const reorderedWorkspaces = workspaceIds
            .map(id => workspaces.find(w => w.id === id))
            .filter((w): w is Workspace => w !== undefined)

        // Add any workspaces that weren't in the list (Home, Playground, Worktrees)
        const remainingWorkspaces = workspaces.filter(w => !workspaceIds.includes(w.id))
        const finalWorkspaces = [...reorderedWorkspaces, ...remainingWorkspaces]

        store.set('workspaces', finalWorkspaces)
        return true
    })

    ipcMain.handle('toggle-pin-session', (_, workspaceId: string, sessionId: string) => {
        const workspaces = store.get('workspaces') as Workspace[]
        const session = workspaces.find(w => w.id === workspaceId)?.sessions.find(s => s.id === sessionId)
        if (!session) return false

        session.isPinned = !session.isPinned
        // Unpinned sessions carry no flag, the way they did before pinning existed.
        if (!session.isPinned) delete session.isPinned
        store.set('workspaces', workspaces)
        return session.isPinned === true
    })

    // Hidden by a person, or shown again (6781dcc3): only the lists change — the sessions keep running.
    ipcMain.handle('set-sessions-put-away', (_, sessionIds: unknown, group: unknown): string[] => {
        if (!Array.isArray(sessionIds) || (group !== null && typeof group !== 'string')) return []
        const wanted = new Set(sessionIds)
        const workspaces = store.get('workspaces') as Workspace[]
        const changed = workspaces.flatMap((w) => w.sessions ?? []).filter((s) => wanted.has(s.id))
        for (const session of changed) {
            if (group) session.putAway = group
            else delete session.putAway
        }
        if (changed.length > 0) store.set('workspaces', workspaces)
        return changed.map((s) => s.id)
    })

    // Role and tags beside the name (decision 0015). A label change: no AI mark, no relation.
    ipcMain.handle('set-session-labels', async (_, sessionId: string, change: { role?: unknown; tags?: unknown }) => {
        try {
            const { role, tags } = await controlApiService.setSessionLabels(sessionId, change)
            return { role, tags }
        } catch (error) {
            return sessionEditFailure(sessionId, error)
        }
    })

    ipcMain.handle('toggle-pin-workspace', (_, workspaceId: string) => {
        const workspaces = store.get('workspaces') as Workspace[]
        const workspace = workspaces.find(w => w.id === workspaceId)
        if (!workspace) return false

        workspace.isPinned = !workspace.isPinned
        store.set('workspaces', workspaces)

        // Notify renderer to refresh
        BrowserWindow.getAllWindows().forEach(win => {
            win.webContents.send('workspaces-updated')
        })
        return workspace.isPinned
    })

    // ============================================
    // Folder Management
    // ============================================

    ipcMain.handle('get-folders', () => {
        return (store.get('folders') || []) as WorkspaceFolder[]
    })

    ipcMain.handle('create-folder', (_, name: string) => {
        const folders = (store.get('folders') || []) as WorkspaceFolder[]
        const newFolder: WorkspaceFolder = {
            id: uuidv4(),
            name,
            isExpanded: true,
            createdAt: Date.now()
        }
        folders.push(newFolder)
        store.set('folders', folders)
        return newFolder
    })

    ipcMain.handle('rename-folder', (_, folderId: string, newName: string) => {
        const folders = (store.get('folders') || []) as WorkspaceFolder[]
        const folder = folders.find(f => f.id === folderId)
        if (!folder) return false

        folder.name = newName
        store.set('folders', folders)
        return true
    })

    ipcMain.handle('remove-folder', (_, folderId: string) => {
        const folders = (store.get('folders') || []) as WorkspaceFolder[]
        const updatedFolders = folders.filter(f => f.id !== folderId)
        store.set('folders', updatedFolders)

        // Remove folderId from all workspaces in this folder
        const workspaces = store.get('workspaces') as Workspace[]
        workspaces.forEach(w => {
            if (w.folderId === folderId) {
                w.folderId = undefined
            }
        })
        store.set('workspaces', workspaces)
        return true
    })

    ipcMain.handle('toggle-folder-expanded', (_, folderId: string) => {
        const folders = (store.get('folders') || []) as WorkspaceFolder[]
        const folder = folders.find(f => f.id === folderId)
        if (!folder) return false

        folder.isExpanded = !folder.isExpanded
        store.set('folders', folders)
        return folder.isExpanded
    })

    // Sidebar "collapse all / expand all": one store write instead of one toggle per folder
    ipcMain.handle('set-folders-expanded', (_, folderIds: string[], expanded: boolean) => {
        const folders = (store.get('folders') || []) as WorkspaceFolder[]
        const targets = new Set(folderIds)
        folders.forEach(f => {
            if (targets.has(f.id)) f.isExpanded = expanded
        })
        store.set('folders', folders)
        return true
    })

    ipcMain.handle('move-workspace-to-folder', (_, workspaceId: string, folderId: string | null) => {
        const workspaces = store.get('workspaces') as Workspace[]
        const workspace = workspaces.find(w => w.id === workspaceId)
        if (!workspace) return false

        workspace.folderId = folderId || undefined
        store.set('workspaces', workspaces)
        return true
    })

    ipcMain.handle('reorder-folders', (_, folderIds: string[]) => {
        const folders = (store.get('folders') || []) as WorkspaceFolder[]
        const reorderedFolders = folderIds
            .map(id => folders.find(f => f.id === id))
            .filter((f): f is WorkspaceFolder => f !== undefined)

        // Add any folders not in the list
        const remaining = folders.filter(f => !folderIds.includes(f.id))
        store.set('folders', [...reorderedFolders, ...remaining])
        return true
    })

    ipcMain.handle('create-playground', async () => {
        // Create a readable timestamp for the playground name
        const now = new Date()
        const timestamp = `${now.getMonth() + 1}-${now.getDate()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
        const playgroundName = `Playground ${timestamp}`
        const playgroundPath = path.join(app.getPath('downloads'), `playground-${now.getTime()}`)

        if (!existsSync(playgroundPath)) {
            mkdirSync(playgroundPath, { recursive: true })
        }

        const newWorkspace: Workspace = {
            id: uuidv4(),
            name: playgroundName,
            path: playgroundPath,
            sessions: [
                {
                    id: uuidv4(),
                    name: 'Main',
                    cwd: playgroundPath,
                    createdAt: Date.now(),
                    terminalStarted: false,
                    type: 'regular'
                }
            ],
            createdAt: Date.now(),
            isPlayground: true
        }

        const workspaces = store.get('workspaces') as Workspace[]
        store.set('workspaces', [...workspaces, newWorkspace])

        return newWorkspace
    })

    // Settings handlers
    ipcMain.handle('get-settings', () => {
        return store.get('settings')
    })

    ipcMain.handle('add-hide-rule', (_, rule: unknown) => {
        if (!validRule(rule)) return false
        const previous = store.get('settings') as UserSettings
        const hideRules = [...(previous.chat?.hideRules ?? []), rule]
        if (!validRules(hideRules)) return false
        const settings = { ...previous, chat: { ...previous.chat, hideRules } }
        commitSettings(settings)
        broadcast(SETTINGS_CHANGED_CHANNEL, { changed: ['chat'], settings, previous })
        return true
    })

    ipcMain.handle('quick-reply-source-get', () => quickReplySource.view())
    ipcMain.handle('quick-reply-source-choose', (_, macId: string | null) => { if (quickReplySource.choose(macId) !== 'done') throw new Error('not in the group') })

    ipcMain.handle('save-settings', (_, settings: UserSettings) => {
        commitSettings(withLiveSettingsKept(settings, store.get('settings') as UserSettings | undefined))
        return true
    })

    ipcMain.handle('get-session-screen-statuses', () => sessionScreenStatus.snapshot())
    ipcMain.handle('your-turn-get', () => yourTurn.list())
    ipcMain.handle('your-turn-take-over', (_, raw: unknown) => typeof raw === 'string' && yourTurn.takeOver(raw, sessionScreenStatus.snapshot().changes))
    ipcMain.handle('your-turn-check', (_, turns: unknown) => yourTurn.check(parseEndedTurns(turns)))
    // the sessions on the main window's screen, sent when they change — the poller reads it each tick to clear
    // and to skip "Finished — not viewed yet" marks. The Grid window does not count as seeing, nor does a page tab over the sessions (the Loop tab — fb-1204).
    ipcMain.on('on-screen-sessions', (event, ids: unknown) => {
        if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return
        const onScreen = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
        unseenDone.setOnScreen(onScreen)
        sessionScreenStatus.nudge()
    })
    ipcMain.on('chat-drafts', (event, ids: unknown) => {
        if (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents && Array.isArray(ids)) chatDrafts = new Set(ids)
    })
    // The main window says which of its status-drawing page tabs are open (Board, Map) — sent on mount too, so a reload
    // with no tab turns it off. Other windows render the App as well and never count.
    ipcMain.on(APP_PAGE_TAB_OPEN_CHANNEL, (event, tab: unknown, open: unknown) => {
        if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return
        if (statusPollerReasons.setTab(tab, open)) applySessionStatusReasons()
    })

    // Shell Path Validation
    ipcMain.handle('validate-shell-path', async (_, shellPath: string) => {
        try {
            // If it's an absolute path, check if file exists
            if (shellPath.startsWith('/')) {
                if (existsSync(shellPath)) {
                    return { valid: true, resolvedPath: shellPath }
                } else {
                    return { valid: false, error: `Shell not found at path: ${shellPath}` }
                }
            }
            // Otherwise, use 'which' to find the shell in PATH
            const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/zsh'
            const { stdout } = await execAsync(`${shell} -l -c "which ${shellPath}"`)
            const resolvedPath = stdout.trim()
            if (resolvedPath) {
                return { valid: true, resolvedPath }
            } else {
                return { valid: false, error: `Shell '${shellPath}' not found in PATH` }
            }
        } catch {
            return { valid: false, error: `Shell '${shellPath}' not found or not accessible` }
        }
    })

    // Validate editor path/command by actually opening it
    ipcMain.handle('validate-editor-path', async (_, editorPath: string, testDir?: string) => {
        try {
            // If no testDir provided, ask user to select one
            let targetDir = testDir
            if (!targetDir) {
                const result = await dialog.showOpenDialog({
                    properties: ['openDirectory'],
                    title: 'Select a folder to test the editor',
                    buttonLabel: 'Test with this folder'
                })
                if (result.canceled || result.filePaths.length === 0) {
                    return { valid: false, error: 'Test cancelled' }
                }
                targetDir = result.filePaths[0]
            }

            // Test by actually opening the selected directory
            const escapedCommand = editorPath.includes(' ') ? `${editorPath}` : editorPath
            await execWithShell(`${escapedCommand} "${targetDir}"`)
            return { valid: true, resolvedPath: editorPath }
        } catch (e: any) {
            return { valid: false, error: e.message || 'Failed to open editor' }
        }
    })

    // App Version
    ipcMain.handle('get-app-version', () => {
        return app.getVersion()
    })

    // Feedback widget transport — see FeedbackRelay for why it leaves through main
    ipcMain.handle('feedback-relay', (_, request: FeedbackRelayRequest) => relayFeedbackRequest(request))
    // What a feedback report carries about the terminal it is about (see feedbackTerminalContext)
    ipcMain.handle('feedback-terminal-context', (_, sessionId: unknown) => feedbackTerminalContext(sessionId))
    // A shell beside the Board or the Map: its last lines with colours, read from the mirror — never a view on its pty
    const shellMask = { homeDir: os.homedir(), username: currentUsername() }
    const shellLineDeps: ShellLineDeps = {
        terminals: terminalManager,
        mirror: terminalMirror,
        refusal: (id) => remoteRefusal(id),
        inLane: (id, work) => controlApiService.inTypingLane(id, work),
        mask: shellMask
    }
    ipcMain.handle('shell-peek', async (_, sessionId: unknown) => {
        const peek = await buildShellPeek(sessionId, { mirror: terminalMirror, mask: shellMask })
        return typeof sessionId === 'string' && sessionById(sessionId) ? { ...peek, front: await readShellFront(sessionId, shellLineDeps) } : peek
    })
    ipcMain.handle('shell-send-line', (_, sessionId: unknown, request: ShellLineRequest) => {
        if (typeof sessionId !== 'string' || !sessionById(sessionId) || !request?.front) return { status: 'rejected', reason: 'closed', message: 'This session is no longer there.' }
        return sendShellLine(sessionId, request, shellLineDeps)
    })
    ipcMain.handle('shell-interrupt', (_, sessionId: unknown) => typeof sessionId === 'string' && Boolean(sessionById(sessionId)) && interruptShellProgram(sessionId, shellLineDeps))
    // Whether this Mac shows the widget — the renderer knows (build values, password unlock); the
    // phone page asks main through /api/phone/me (see feedbackMode.ts)
    ipcMain.on('feedback-mode', (_, on: unknown) => feedbackMode.report(on))
    // The main window's header row is shorter in split view: keep the traffic lights centred in it (91fce7bf r2)
    ipcMain.on('window-header-compact', (event, compact: unknown) => {
        if (process.platform !== 'darwin' || !mainWindow || mainWindow.isDestroyed()) return
        if (event.sender !== mainWindow.webContents) return
        mainWindow.setWindowButtonPosition(compact === true ? MAIN_TRAFFIC_LIGHTS.compact : MAIN_TRAFFIC_LIGHTS.full)
    })

    // Template handlers
    ipcMain.handle('get-templates', () => {
        return store.get('customTemplates') || []
    })

    ipcMain.handle('save-templates', (_, templates: any[]) => {
        store.set('customTemplates', templates)
        return true
    })

    // Getting started card (fb-1120b): created when the welcome screen is accepted, ticked by what happened
    ipcMain.handle('getting-started-get', () => gettingStarted.get())
    ipcMain.handle('getting-started-begin', () => gettingStarted.begin())
    ipcMain.handle('getting-started-dismiss', () => gettingStarted.dismiss())
    ipcMain.handle('getting-started-check', () => gettingStarted.check())
    // Whether the "+" menu's Claude Code / Codex rows can start — a hint that dims a row, never a gate
    ipcMain.handle('agent-cli-status', () => agentCliChecker.get())

    ipcMain.handle('onboarding-get', () => onboardingStore.get())
    ipcMain.handle('onboarding-finish', async (_e, request: unknown) => {
        const raw = (request ?? {}) as Partial<OnboardingFinish>
        if (raw.mainAgent !== undefined && !isAgentCli(raw.mainAgent)) throw new Error('unknown agent')
        const finish: OnboardingFinish = { mainAgent: raw.mainAgent, skipped: raw.skipped === true }
        const saved = (store.get('settings') as UserSettings | undefined) ?? ({} as UserSettings)
        store.set('settings', { ...saved, hasCompletedOnboarding: true })
        const onboarding = onboardingStore.finish(finish)
        if (finish.skipped) await gettingStarted.begin()
        else if (gettingStartedVisible(gettingStarted.get())) gettingStarted.dismiss()
        return { onboarding, gettingStarted: gettingStarted.get() }
    })
    ipcMain.handle('onboarding-whats-new-seen', (_e, ids: unknown) =>
        onboardingStore.whatsNewSeen(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []))
    ipcMain.handle('onboarding-ai-status', (_e, agent: unknown) => ({
        apiOn: controlApiServer.state().running,
        skillPath: isAgentCli(agent) ? skillInstaller.installedPath(agent) : null
    }))
    ipcMain.handle('onboarding-install-skill', (_e, agent: unknown) =>
        isAgentCli(agent) ? skillInstaller.install(agent) : skillInstallFailure('failed', 'Unknown agent.'))
    ipcMain.handle('onboarding-pick-folder', async (): Promise<string | null> => {
        const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
        return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
    })
    ipcMain.handle('onboarding-add-folder', (_e, dirPath: unknown): IPCResult<{ workspace: Workspace; added: boolean }> => {
        if (typeof dirPath !== 'string' || !dirPath.startsWith('/')) return { success: false, error: 'Not a folder path', errorType: 'UNKNOWN_ERROR' }
        try {
            if (!statSync(dirPath).isDirectory()) return { success: false, error: 'Not a folder', errorType: 'UNKNOWN_ERROR' }
        } catch {
            return { success: false, error: 'That folder does not exist', errorType: 'UNKNOWN_ERROR' }
        }
        const workspaces = store.get('workspaces') as Workspace[]
        const samePath = workspaces.filter((w) => w.path === dirPath && !w.parentWorkspaceId)
        const existing = samePath.find(isProjectFolder) ?? samePath[0]
        if (existing) return { success: true, data: { workspace: existing, added: false } }
        const workspace: Workspace = { id: uuidv4(), name: dirPath.split('/').pop() || 'Untitled', path: dirPath, sessions: [], createdAt: Date.now() }
        store.set('workspaces', [...workspaces, workspace])
        return { success: true, data: { workspace, added: true } }
    })

    ipcMain.handle('check-git-config', async () => {
        try {
            // First, check if git is installed
            try {
                await execWithShell('git --version')
            } catch (e) {
                console.error('Git is not installed:', e)
                return null
            }

            let username = ''
            let email = ''

            // Check username
            try {
                const result = await execWithShell('git config --global user.name')
                username = result.stdout.trim()
            } catch (e) {
                // Username not set - this is okay, we'll return empty string
            }

            // Check email
            try {
                const result = await execWithShell('git config --global user.email')
                email = result.stdout.trim()
            } catch (e) {
                // Email not set - this is okay, we'll return empty string
            }

            // Return null if both are empty (git is installed but not configured)
            if (!username && !email) {
                return null
            }

            return {
                username,
                email
            }
        } catch (e) {
            console.error('Git config check error:', e)
            return null
        }
    })

    // Git handlers
    const gitPathspec = (file: string) => `:(top,literal)${file}`

    ipcMain.handle('get-git-status', async (_, workspacePath: string) => {
        try {
            const git = simpleGit(workspacePath)
            const repo = await git.raw(['rev-parse', '--is-inside-work-tree', '--absolute-git-dir']).catch(error => {
                if (!/not a git repository/i.test(String(error))) console.error('Git status error:', error)
                return ''
            })
            const gitDir = /^true\n(.+)\n$/s.exec(repo)?.[1]
            if (!gitDir) return null

            const status = await git.status()
            const root = (await git.raw(['rev-parse', '--show-toplevel'])).replace(/\n$/, '')

            // Check if MERGE_HEAD exists (merge in progress)
            // This is more reliable than checking conflicted files
            // because conflicts can be resolved but merge not yet committed
            const mergeHeadPath = path.join(gitDir, 'MERGE_HEAD')
            const isMerging = existsSync(mergeHeadPath)

            // Combine staged files with renamed files (git mv creates renamed but not in staged array)
            const renamedFiles = status.renamed.map(r => r.to)
            const allStaged = [...new Set([...status.staged, ...renamedFiles])]

            return {
                ...(root === workspacePath || root === await realpath(workspacePath) ? {} : { root }),
                branch: status.current || 'unknown',
                modified: status.modified,
                staged: allStaged,  // Include renamed files in staged
                untracked: status.not_added,
                conflicted: status.conflicted,  // Merge conflict files
                deleted: status.deleted,        // Deleted files
                renamed: status.renamed.map(r => ({ from: r.from, to: r.to })),  // Renamed/moved files
                created: status.created,        // Newly created files
                ahead: status.ahead,
                behind: status.behind,
                isMerging  // True if MERGE_HEAD exists (merge in progress)
            }
        } catch (e) {
            console.error('Git status error:', e)
            return null
        }
    })

    ipcMain.handle('git-stage', async (_, workspacePath: string, file: string) => {
        try {
            const git = simpleGit(workspacePath)
            await git.add(gitPathspec(file))
            return true
        } catch (e) {
            console.error('Git stage error:', e)
            throw e
        }
    })

    ipcMain.handle('git-stage-all', async (_, workspacePath: string) => {
        try {
            const git = simpleGit(workspacePath)
            await git.add('.')
            return true
        } catch (e) {
            console.error('Git stage all error:', e)
            throw e
        }
    })

    // Stage multiple files at once (avoids index.lock conflicts)
    ipcMain.handle('git-stage-files', async (_, workspacePath: string, files: string[]) => {
        try {
            const git = simpleGit(workspacePath)
            await git.add(files.map(gitPathspec))
            return true
        } catch (e) {
            console.error('Git stage files error:', e)
            throw e
        }
    })

    ipcMain.handle('git-unstage', async (_, workspacePath: string, file: string) => {
        try {
            const git = simpleGit(workspacePath)
            await git.reset(['HEAD', '--', gitPathspec(file)])
            return true
        } catch (e) {
            console.error('Git unstage error:', e)
            throw e
        }
    })

    ipcMain.handle('git-unstage-all', async (_, workspacePath: string) => {
        try {
            const git = simpleGit(workspacePath)
            await git.reset(['HEAD']) // Reset mixed (default) unstages everything
            return true
        } catch (e) {
            console.error('Git unstage all error:', e)
            throw e
        }
    })

    ipcMain.handle('git-commit', async (_, workspacePath: string, message: string) => {
        try {
            const git = simpleGit(workspacePath)
            await git.commit(message)
            return true
        } catch (e) {
            console.error('Git commit error:', e)
            throw e
        }
    })

    ipcMain.handle('git-push', async (_, workspacePath: string) => {
        try {
            const git = simpleGit(workspacePath)

            // Get current branch name
            const status = await git.status()
            const currentBranch = status.current

            // Check if upstream is set
            const tracking = status.tracking

            if (!tracking && currentBranch) {
                // No upstream set - push with --set-upstream
                console.log(`[git-push] No upstream for '${currentBranch}', setting upstream to origin/${currentBranch}`)
                await git.push(['--set-upstream', 'origin', currentBranch])
            } else {
                // Upstream exists - normal push
                await git.push()
            }

            return true
        } catch (e) {
            console.error('Git push error:', e)
            throw e
        }
    })

    ipcMain.handle('git-pull', async (_, workspacePath: string) => {
        try {
            const git = simpleGit(workspacePath)
            await git.pull()
            return true
        } catch (e) {
            console.error('Git pull error:', e)
            throw e
        }
    })

    ipcMain.handle('git-log', async (_, workspacePath: string, limit: number = 20) => {
        try {
            const git = simpleGit(workspacePath)
            const log = await git.log({ maxCount: limit })
            return log.all.map(commit => ({
                hash: commit.hash,
                message: commit.message,
                author: commit.author_name,
                date: commit.date
            }))
        } catch (e) {
            console.error('Git log error:', e)
            throw e
        }
    })

    ipcMain.handle('git-reset', async (_, workspacePath: string, commitHash: string, hard: boolean = false) => {
        try {
            const git = simpleGit(workspacePath)
            if (hard) {
                await git.reset(['--hard', commitHash])
            } else {
                await git.reset(['--soft', commitHash])
            }
            return true
        } catch (e) {
            console.error('Git reset error:', e)
            throw e
        }
    })

    const askGitForBranch = async (folder: string): Promise<string | null> => {
        const git = simpleGit(folder)
        return (await git.checkIsRepo()) ? (await git.branch()).current : null
    }
    const currentBranches = new CurrentBranches({
        reads: workspaceReads,
        fromFiles: (folder, signal) => folderReads.branch(folder, signal),
        askGit: currentGitBranch,
        onError: (e) => console.error('Git current branch error:', e)
    })
    ipcMain.handle('git-current-branches', (_, folders: string[]) =>
        currentBranches.read(folders, (store.get('settings') as UserSettings | undefined)?.showWorktrees !== false))

    // A branch about to be merged: git itself, never a name read earlier
    ipcMain.handle('git-ask-current-branch', async (_, folder: string) => {
        try {
            return await askGitForBranch(folder)
        } catch (e) {
            console.error('Git current branch error:', e)
            throw e
        }
    })

    ipcMain.handle('git-list-branches', async (_, workspacePath: string) => {
        if (!existsSync(workspacePath)) return null
        try {
            const git = simpleGit(workspacePath)
            const isRepo = await git.checkIsRepo()
            if (!isRepo) return null

            const branchSummary = await git.branch()

            // Get worktree branches to mark them as unavailable for checkout
            let worktreeBranches: string[] = []
            try {
                const worktreeOutput = await git.raw(['worktree', 'list', '--porcelain'])
                // Parse worktree output to extract branch names
                // Format: worktree /path\nHEAD abc123\nbranch refs/heads/branch-name\n\n
                const lines = worktreeOutput.split('\n')
                for (const line of lines) {
                    if (line.startsWith('branch refs/heads/')) {
                        const branchName = line.replace('branch refs/heads/', '')
                        worktreeBranches.push(branchName)
                    }
                }
            } catch (worktreeErr) {
                // Worktree command might fail if not supported, ignore
                console.log('Could not get worktree list:', worktreeErr)
            }

            return {
                current: branchSummary.current,
                all: branchSummary.all,
                branches: branchSummary.branches,
                worktreeBranches // Branches that are checked out in worktrees
            }
        } catch (e) {
            console.error('Git list branches error:', e)
            throw e
        }
    })

    ipcMain.handle('git-checkout', async (_, workspacePath: string, branchName: string) => {
        try {
            const git = simpleGit(workspacePath)
            await git.checkout(branchName)
            return true
        } catch (e) {
            console.error('Git checkout error:', e)
            throw e
        }
    })

    // Git merge - merge local branches
    ipcMain.handle('git-merge', async (_, workspacePath: string, branchName: string): Promise<IPCResult<{ merged: boolean; conflicts?: string[]; alreadyUpToDate?: boolean; uncommittedChanges?: string[] }>> => {
        console.log('[git-merge] ========== START ==========')
        console.log('[git-merge] workspacePath:', workspacePath)
        console.log('[git-merge] branchName to merge:', branchName)

        try {
            const git = simpleGit(workspacePath)

            // Log current branch info before merge
            const beforeStatus = await git.status()
            console.log('[git-merge] Current branch:', beforeStatus.current)
            console.log('[git-merge] Is clean:', beforeStatus.isClean())
            console.log('[git-merge] Modified files:', beforeStatus.modified)
            console.log('[git-merge] Staged files:', beforeStatus.staged)

            // Check for uncommitted changes before merge
            if (!beforeStatus.isClean()) {
                const uncommittedFiles = [...beforeStatus.modified, ...beforeStatus.staged, ...beforeStatus.not_added]
                console.log('[git-merge] Uncommitted changes detected:', uncommittedFiles)
                return {
                    success: false,
                    error: `Cannot merge: You have uncommitted changes.\n\nModified files:\n${uncommittedFiles.join('\n')}\n\nPlease commit or stash your changes first.`,
                    errorType: 'UNKNOWN_ERROR',
                    data: { merged: false, uncommittedChanges: uncommittedFiles }
                }
            }

            // Check if branch exists
            const branches = await git.branch()
            console.log('[git-merge] Available branches:', branches.all)
            console.log('[git-merge] Branch exists:', branches.all.includes(branchName))

            // Execute merge
            console.log('[git-merge] Executing: git merge', branchName)
            const result = await git.merge([branchName])
            console.log('[git-merge] Merge result:', JSON.stringify(result, null, 2))

            // Check status after merge
            const afterStatus = await git.status()
            console.log('[git-merge] After merge - current branch:', afterStatus.current)
            console.log('[git-merge] After merge - conflicted:', afterStatus.conflicted)
            console.log('[git-merge] After merge - modified:', afterStatus.modified)

            // Check for conflicts
            if (result.failed) {
                console.log('[git-merge] Merge FAILED - conflicts detected')
                return {
                    success: false,
                    error: 'Merge conflict occurred',
                    errorType: 'UNKNOWN_ERROR',
                    data: { merged: false, conflicts: afterStatus.conflicted }
                }
            }

            // Check if nothing was merged (already up to date)
            const noChanges = result.summary.changes === 0 && result.summary.insertions === 0 && result.summary.deletions === 0
            if (noChanges) {
                console.log('[git-merge] No changes - Already up to date')
                console.log('[git-merge] ========== END ==========')
                return {
                    success: true,
                    data: { merged: true, alreadyUpToDate: true }
                }
            }

            console.log('[git-merge] Merge SUCCESS with changes')
            console.log('[git-merge] ========== END ==========')
            return { success: true, data: { merged: true, alreadyUpToDate: false } }
        } catch (e: any) {
            console.error('[git-merge] ERROR:', e.message)
            console.error('[git-merge] Full error:', e)
            // Handle conflict case
            if (e.message?.includes('CONFLICTS') || e.message?.includes('conflict')) {
                const git = simpleGit(workspacePath)
                const status = await git.status()
                console.log('[git-merge] Conflict detected via exception')
                console.log('[git-merge] Conflicted files:', status.conflicted)
                return {
                    success: false,
                    error: 'Merge conflict occurred',
                    errorType: 'UNKNOWN_ERROR',
                    data: { merged: false, conflicts: status.conflicted }
                }
            }
            return { success: false, error: e.message, errorType: 'UNKNOWN_ERROR' }
        }
    })

    // Git merge abort - cancel merge
    ipcMain.handle('git-merge-abort', async (_, workspacePath: string): Promise<IPCResult<void>> => {
        try {
            const git = simpleGit(workspacePath)
            await git.merge(['--abort'])
            return { success: true }
        } catch (e: any) {
            console.error('Git merge abort error:', e)
            return { success: false, error: e.message, errorType: 'UNKNOWN_ERROR' }
        }
    })

    // Git branch delete - delete local branch
    ipcMain.handle('git-delete-branch', async (_, workspacePath: string, branchName: string, force: boolean = false): Promise<IPCResult<void>> => {
        try {
            const git = simpleGit(workspacePath)
            // -d for merged branches only, -D for force delete
            const flag = force ? '-D' : '-d'
            await git.branch([flag, branchName])
            return { success: true }
        } catch (e: any) {
            console.error('Git delete branch error:', e)
            return { success: false, error: e.message, errorType: 'UNKNOWN_ERROR' }
        }
    })

    // GitHub CLI handlers
    ipcMain.handle('gh-check-auth', async () => {
        try {
            // gh auth status 명령어로 인증 상태 확인
            const { stdout } = await execWithShell('gh auth status')
            return { authenticated: true, message: stdout }
        } catch (e: any) {
            // 인증되지 않은 경우
            return { authenticated: false, message: e.message }
        }
    })

    ipcMain.handle('gh-auth-login', async () => {
        try {
            // gh auth login --web 으로 브라우저 인증
            const { stdout, stderr } = await execWithShell('gh auth login --web')
            return { success: true, message: stdout || stderr }
        } catch (e: any) {
            return { success: false, message: e.message }
        }
    })

    ipcMain.handle('gh-create-pr', async (_, workspacePath: string, title: string, body: string) => {
        try {
            return { success: true, url: await createPullRequest(workspacePath, { title, body }) }
        } catch (e: any) {
            console.error('GitHub PR creation error:', e)
            throw new Error(e.message)
        }
    })

    ipcMain.handle('gh-list-prs', async (_, workspacePath: string) => {
        try {
            const { stdout } = await execWithShell('gh pr list --json number,title,state,author,url', { cwd: workspacePath })
            return JSON.parse(stdout)
        } catch (e: any) {
            console.error('GitHub PR list error:', e)
            throw new Error(e.message)
        }
    })

    ipcMain.handle('gh-repo-view', async (_, workspacePath: string) => {
        try {
            const { stdout } = await execWithShell('gh repo view --json name,owner,url,description,defaultBranchRef', { cwd: workspacePath })
            return JSON.parse(stdout)
        } catch (e: any) {
            console.error('GitHub repo view error:', e)
            return null
        }
    })

    ipcMain.handle('gh-workflow-status', async (_, workspacePath: string) => {
        try {
            const { stdout } = await execWithShell('gh run list --json status,conclusion,name,headBranch,createdAt,url --limit 10', { cwd: workspacePath })
            return { success: true, data: JSON.parse(stdout) }
        } catch (e: any) {
            console.error('GitHub workflow status error:', e)
            return { success: false, error: e.message, errorType: 'UNKNOWN_ERROR' }
        }
    })

    // Worktree용 GitHub 기능
    ipcMain.handle('gh-push-branch', async (_, workspacePath: string, branchName: string): Promise<IPCResult<void>> => {
        try {
            // Check if gh is installed
            try {
                await execWithShell('gh --version')
            } catch {
                return { success: false, error: 'GitHub CLI not found', errorType: 'GH_CLI_NOT_FOUND' }
            }

            // Check auth status
            try {
                await execWithShell('gh auth status')
            } catch {
                return { success: false, error: 'Not authenticated with GitHub', errorType: 'GH_NOT_AUTHENTICATED' }
            }

            const git = simpleGit(workspacePath)
            // Push branch to origin
            await git.push('origin', branchName, ['--set-upstream'])
            return { success: true }
        } catch (e: any) {
            console.error('GitHub push error:', e)
            return { success: false, error: e.message, errorType: 'UNKNOWN_ERROR' }
        }
    })

    ipcMain.handle('gh-merge-pr', async (_, workspacePath: string, prNumber: number) => {
        try {
            const { stdout } = await execWithShell(`gh pr merge ${prNumber} --merge`, { cwd: workspacePath })
            return { success: true, message: stdout }
        } catch (e: any) {
            console.error('GitHub PR merge error:', e)
            throw new Error(e.message)
        }
    })

    ipcMain.handle('gh-create-pr-from-worktree', async (_, workspacePath: string, branchName: string, title: string, body: string): Promise<IPCResult<{ url: string }>> => {
        try {
            // Check if gh is installed
            try {
                await execWithShell('gh --version')
            } catch {
                return { success: false, error: 'GitHub CLI not found', errorType: 'GH_CLI_NOT_FOUND' }
            }

            // Check auth status
            try {
                await execWithShell('gh auth status')
            } catch {
                return { success: false, error: 'Not authenticated with GitHub', errorType: 'GH_NOT_AUTHENTICATED' }
            }

            // First, check if branch is pushed
            const git = simpleGit(workspacePath)
            const status = await git.status()

            if (status.ahead > 0) {
                // Push first
                await git.push('origin', branchName, ['--set-upstream'])
            }

            // Create PR
            return { success: true, data: { url: await createPullRequest(workspacePath, { title, body, head: branchName }) } }
        } catch (e: any) {
            console.error('GitHub PR creation error:', e)
            return { success: false, error: e.message, errorType: 'UNKNOWN_ERROR' }
        }
    })

    // Open in Finder (cross-platform: Finder/Explorer/File Manager)
    // Shows the file selected in its parent folder
    ipcMain.handle('reveal-in-finder', async (_, filePath: string, baseCwd?: string) => {
        let resolvedPath = filePath

        // Expand ~ to home directory
        if (resolvedPath.startsWith('~/')) {
            resolvedPath = path.join(os.homedir(), resolvedPath.slice(2))
        } else if (resolvedPath === '~') {
            resolvedPath = os.homedir()
        }
        // Handle relative paths
        else if (baseCwd && !path.isAbsolute(resolvedPath)) {
            resolvedPath = path.resolve(baseCwd, resolvedPath)
        }

        // Check if file exists
        if (!existsSync(resolvedPath)) {
            console.error('[reveal-in-finder] File not found:', resolvedPath)
            return false
        }

        shell.showItemInFolder(resolvedPath)
        return true
    })

    // Directory selection dialog
    ipcMain.handle('select-directory', async () => {
        const result = await dialog.showOpenDialog({
            properties: ['openDirectory', 'createDirectory']
        })

        if (result.canceled || result.filePaths.length === 0) {
            return null
        }

        return result.filePaths[0]
    })

    // Show native message box with custom icon (defaults to app logo)
    ipcMain.handle('show-message-box', async (_, options: { type: 'info' | 'warning' | 'error' | 'question'; title: string; message: string; detail?: string; buttons: string[]; icon?: string; defaultId?: number; cancelId?: number }) => {
        // Use provided icon or default to app logo
        const iconPath = options.icon ? path.resolve(options.icon) : logoIcon
        console.log('[showMessageBox] Icon path:', iconPath)
        console.log('[showMessageBox] File exists:', existsSync(iconPath))
        const dialogIcon = nativeImage.createFromPath(iconPath)
        console.log('[showMessageBox] Icon isEmpty:', dialogIcon.isEmpty())
        const result = await dialog.showMessageBox({
            type: options.type,
            title: options.title,
            message: options.message,
            detail: options.detail,
            buttons: options.buttons,
            // which button Enter and Esc press — the end dialog's default is "this session only" (fb-1204b e2cc5193)
            ...(typeof options.defaultId === 'number' ? { defaultId: options.defaultId } : {}),
            ...(typeof options.cancelId === 'number' ? { cancelId: options.cancelId } : {}),
            icon: dialogIcon.isEmpty() ? undefined : dialogIcon
        })
        return result
    })

    // Open external URL in browser
    ipcMain.handle('open-external', async (_, url: string) => {
        try {
            await shell.openExternal(url)
            return { success: true }
        } catch (error: any) {
            console.error('[openExternal] Error:', error)
            return { success: false, error: error.message }
        }
    })

    // The search box has one at a time; each search of a Chat's box has a name of its own and is ended by that box.
    const fileSearches = new WindowSearches()
    ipcMain.on('cancel-file-search', (event, name: string) => fileSearches.cancel(event.sender, name))
    ipcMain.handle('search-files', async (event, workspacePath: string, searchQuery: string, name?: string) => {
        const signal = fileSearches.start(event.sender, name)
        try {
            return { success: true, files: await folderReads.filesNamed(workspacePath, searchQuery, signal) }
        } catch (error: any) {
            if (!signal.aborted) console.error('[searchFiles] Error:', error)
            return { success: false, error: error.message, files: [] }
        } finally {
            fileSearches.finish(event.sender, signal, name)
        }
    })

    const contentSearches = new WindowSearches()
    ipcMain.on('cancel-content-search', (event) => contentSearches.cancel(event.sender))

    // Search file contents in workspace (using bundled ripgrep, fallback to system ripgrep, then Node.js)
    ipcMain.handle('search-content', async (event, workspacePath: string, searchQuery: string) => {
        const signal = contentSearches.start(event.sender)
        try {
            const maxResults = 200
            const excludeDirs = ['.git', 'node_modules', '.next', 'dist', 'build', '.turbo', '.cache', 'coverage']

            // Try bundled ripgrep first (fastest, always available)
            const tryRipgrep = async (rgCommand: string, method: string) => {
                const stdout = await ripgrepJson(rgCommand, workspacePath, searchQuery, excludeDirs, signal)

                const results: Array<{
                    path: string
                    relativePath: string
                    line: number
                    column: number
                    text: string
                    matches: Array<{ start: number; end: number }>
                }> = []

                // Parse ripgrep JSON output
                const lines = stdout.trim().split('\n')
                for (const line of lines) {
                    if (!line || results.length >= maxResults) break

                    try {
                        const data = JSON.parse(line)
                        if (data.type === 'match') {
                            const filePath = data.data.path.text
                            const lineNumber = data.data.line_number
                            const lineText = data.data.lines.text
                            const submatches = data.data.submatches || []

                            results.push({
                                path: path.join(workspacePath, filePath),
                                relativePath: filePath,
                                line: lineNumber,
                                column: submatches[0]?.start || 0,
                                text: lineText,  // Don't trim! Submatches use original text positions
                                matches: submatches.map((m: any) => ({
                                    start: m.start,
                                    end: m.end
                                }))
                            })
                        }
                    } catch (e) {
                        // Skip invalid JSON lines
                        continue
                    }
                }

                return { success: true, results, method }
            }

            // 1. Try bundled ripgrep (always available, fastest)
            try {
                const ripgrepPath = getRipgrepPath()
                console.log('[searchContent] Trying ripgrep:', ripgrepPath)
                console.log('[searchContent] File exists:', existsSync(ripgrepPath))
                return await tryRipgrep(ripgrepPath, 'ripgrep (bundled)')
            } catch (bundledError) {
                signal.throwIfAborted()
                console.log('[searchContent] Bundled ripgrep failed:', bundledError)
                console.log('[searchContent] Trying system ripgrep')

                // 2. Try system ripgrep (if installed via brew)
                try {
                    const { stdout: rgVersion } = await execAsync('which rg', { signal })
                    const systemRgPath = rgVersion.trim()
                    console.log('[searchContent] Found system ripgrep:', systemRgPath)
                    return await tryRipgrep(systemRgPath, 'ripgrep (system)')
                } catch (systemError) {
                    signal.throwIfAborted()
                    // 3. Fallback to Node.js implementation
                    console.log('[searchContent] No ripgrep available, using Node.js fallback')

                const results: Array<{
                    path: string
                    relativePath: string
                    line: number
                    column: number
                    text: string
                    matches: Array<{ start: number; end: number }>
                }> = []

                const searchInFile = (filePath: string, basePath: string) => {
                    if (results.length >= maxResults) return

                    try {
                        const content = readFileSync(filePath, 'utf-8')
                        const lines = content.split('\n')
                        const lowerQuery = searchQuery.toLowerCase()

                        for (let i = 0; i < lines.length && results.length < maxResults; i++) {
                            const line = lines[i]
                            const lowerLine = line.toLowerCase()

                            if (lowerLine.includes(lowerQuery)) {
                                const column = lowerLine.indexOf(lowerQuery)
                                const matches = []
                                let pos = 0

                                // Find all occurrences in the line
                                while (pos < lowerLine.length && matches.length < 10) {
                                    const idx = lowerLine.indexOf(lowerQuery, pos)
                                    if (idx === -1) break
                                    matches.push({ start: idx, end: idx + searchQuery.length })
                                    pos = idx + searchQuery.length
                                }

                                results.push({
                                    path: filePath,
                                    relativePath: path.relative(basePath, filePath),
                                    line: i + 1,
                                    column,
                                    text: line.trim(),
                                    matches
                                })
                            }
                        }
                    } catch (e) {
                        // Skip files we can't read (binary, permission denied, etc.)
                        return
                    }
                }

                const searchRecursive = (dir: string, basePath: string) => {
                    if (results.length >= maxResults) return

                    try {
                        const items = readdirSync(dir)

                        for (const item of items) {
                            if (results.length >= maxResults) break

                            const fullPath = path.join(dir, item)

                            try {
                                const stat = statSync(fullPath)

                                if (stat.isDirectory()) {
                                    if (!excludeDirs.includes(item) && !item.startsWith('.')) {
                                        searchRecursive(fullPath, basePath)
                                    }
                                } else if (stat.isFile()) {
                                    // Skip binary files and very large files
                                    if (stat.size > 1024 * 1024) continue  // Skip files > 1MB

                                    // Skip known binary extensions
                                    const ext = path.extname(item).toLowerCase()
                                    const binaryExts = ['.png', '.jpg', '.jpeg', '.gif', '.ico', '.svg', '.woff', '.woff2', '.ttf', '.eot', '.zip', '.tar', '.gz']
                                    if (binaryExts.includes(ext)) continue

                                    searchInFile(fullPath, basePath)
                                }
                            } catch (e) {
                                continue
                            }
                        }
                    } catch (e) {
                        return
                    }
                }

                if (searchQuery) {
                    searchRecursive(workspacePath, workspacePath)
                }

                    return { success: true, results, method: 'nodejs' }
                }
            }
        } catch (error: any) {
            if (signal.aborted) return CANCELLED_SEARCH
            console.error('[searchContent] Error:', error)
            return { success: false, error: error.message, results: [] }
        } finally {
            contentSearches.finish(event.sender, signal)
        }
    })

    ipcMain.handle('check-tools', async () => {
        const tools = {
            git: false,
            gh: false,
            brew: false
        }

        try {
            await execWithShell('git --version')
            tools.git = true
        } catch (e) {
            console.log('Git not found')
        }

        try {
            await execWithShell('gh --version')
            tools.gh = true
        } catch (e) {
            console.log('GitHub CLI not found')
        }

        try {
            await execWithShell('brew --version')
            tools.brew = true
        } catch (e) {
            console.log('Homebrew not found')
        }

        return tools
    })

    // Editor open handler
    ipcMain.handle('open-in-editor', async (_, workspacePath: string, editorType?: string) => {
        try {
            const settings = store.get('settings') as UserSettings
            // Get default editor from settings if not specified
            const editor = editorType || settings?.defaultEditor || 'vscode'

            console.log('[open-in-editor] Editor type:', editor)
            console.log('[open-in-editor] Workspace path:', workspacePath)

            let command: string

            if (editor === 'custom') {
                // Use custom editor path from settings
                const customPath = settings?.customEditorPath
                console.log('[open-in-editor] Custom editor path:', customPath)
                if (!customPath) {
                    throw new Error('Custom editor path not configured')
                }
                // Trim whitespace to prevent issues with extra spaces
                command = customPath.trim()
            } else {
                // Map editor type to command
                const editorCommands: Record<string, string> = {
                    'vscode': 'code',
                    'cursor': 'cursor',
                    'antigravity': 'open -a "Antigravity"'
                }
                command = editorCommands[editor]
                if (!command) {
                    throw new Error(`Unknown editor type: ${editor}`)
                }
            }

            // Execute editor command using login shell (via execWithShell helper)
            // For 'open -a' commands, don't escape (already properly formatted)
            // For other commands, escape if they contain spaces
            const escapedCommand = command.startsWith('open -a')
                ? command
                : (command.includes(' ') ? `"${command}"` : command)

            const fullCommand = `${escapedCommand} .`
            console.log('[open-in-editor] Executing command:', fullCommand)
            console.log('[open-in-editor] Working directory:', workspacePath)

            await execWithShell(fullCommand, { cwd: workspacePath })

            console.log('[open-in-editor] Command executed successfully')
            return { success: true, editor }
        } catch (e: any) {
            console.error('[open-in-editor] ERROR:', e.message)
            console.error('[open-in-editor] Full error:', e)
            return { success: false, error: e.message }
        }
    })

    const isThere = async (target: string): Promise<boolean> => (await namedFiles.kind(target)) !== 'missing'

    // Read file content for preview
    ipcMain.handle('read-file-content', async (
        _,
        filePath: string,
        maxSize: number = 500000  // 500KB limit
    ): Promise<{ success: boolean; content?: string; error?: string; size?: number }> => {
        try {
            if (!(await isThere(filePath))) return { success: false, error: 'File not found' }
            const file = await namedFiles.read({ path: filePath, most: maxSize, links: true })
            if (file.kind === 'other') return { success: false, error: 'Not a file' }
            if (file.kind === 'too_large') return { success: false, error: `File too large (${Math.round(file.size / 1024)}KB)`, size: file.size }
            return { success: true, content: file.bytes.toString('utf-8'), size: file.size }
        } catch (error) {
            return { success: false, error: (error as Error).message }
        }
    })

    // Read image file as base64 for preview
    ipcMain.handle('read-image-as-base64', async (
        _,
        filePath: string,
        maxSize: number = 10000000  // 10MB limit for images
    ): Promise<{ success: boolean; data?: string; mimeType?: string; error?: string; size?: number }> => {
        try {
            if (!(await isThere(filePath))) return { success: false, error: 'File not found' }
            const file = await namedFiles.read({ path: filePath, most: maxSize, links: true })
            if (file.kind === 'other') return { success: false, error: 'Not a file' }
            if (file.kind === 'too_large') return { success: false, error: `Image too large (${Math.round(file.size / 1024 / 1024)}MB)`, size: file.size }

            // Determine MIME type from extension
            const ext = path.extname(filePath).toLowerCase().slice(1)
            const mimeTypes: Record<string, string> = {
                'png': 'image/png',
                'jpg': 'image/jpeg',
                'jpeg': 'image/jpeg',
                'gif': 'image/gif',
                'webp': 'image/webp',
                'svg': 'image/svg+xml',
                'ico': 'image/x-icon',
                'bmp': 'image/bmp'
            }
            const mimeType = mimeTypes[ext] || 'image/png'

            return { success: true, data: file.bytes.toString('base64'), mimeType, size: file.size }
        } catch (error) {
            return { success: false, error: (error as Error).message }
        }
    })

    /** A path as a terminal or a tool prints it: `~/…`, absolute, project-root (`/src/x.ts` under the workspace) or relative. */
    async function resolveOpenTarget(filePath: string, baseCwd: string): Promise<string | null> {
        let target = filePath
        if (target.startsWith('~/')) target = path.join(os.homedir(), target.slice(2))
        else if (target === '~') target = os.homedir()
        if (!path.isAbsolute(target)) {
            const relative = path.resolve(baseCwd, target)
            return (await isThere(relative)) ? relative : null
        }
        if (await isThere(target)) return target
        const underProject = path.join(baseCwd, target)
        return (await isThere(underProject)) ? underProject : null
    }

    /** The file or folder to hand to the Mac's own app, or null when it is not what its name says (a link or an alias leads anywhere). */
    async function fileItself(target: string): Promise<string | null> {
        const real = await namedFiles.realpath(target)
        if (!isWhatItsNameSays(target, real)) return null
        const head = await namedFiles.read({ path: real, most: FINDER_ALIAS_HEAD_BYTES, links: false, headOnly: true })
        return head.kind === 'file' && isFinderAlias(head.bytes) ? null : real
    }

    /** ⌘-click on a path in the terminal: pictures and documents in the Mac's own app, everything else in the editor. */
    ipcMain.handle('open-terminal-file-link', async (
        _e,
        filePath: unknown,
        baseCwd: unknown,
        line?: unknown,
        column?: unknown
    ): Promise<{ success: boolean; error?: string }> => {
        if (typeof filePath !== 'string' || typeof baseCwd !== 'string') return { success: false, error: 'Bad path' }
        const lineNumber = typeof line === 'number' && Number.isSafeInteger(line) && line > 0 ? line : undefined
        const columnNumber = typeof column === 'number' && Number.isSafeInteger(column) && column > 0 ? column : undefined
        if (lineNumber !== undefined || !opensInOwnApp(filePath)) {
            return openFileInEditor(filePath, baseCwd, lineNumber, columnNumber)
        }
        let itself: string | null
        try {
            const target = await resolveOpenTarget(filePath, baseCwd)
            if (!target) return { success: false, error: `File not found: ${filePath}` }
            if ((await namedFiles.kind(target)) !== 'file') return { success: false, error: `Not a file: ${filePath}` }
            itself = await fileItself(target)
        } catch (e) {
            return { success: false, error: (e as Error).message }
        }
        if (!itself) return openFileInEditor(filePath, baseCwd)
        const error = await shell.openPath(itself)
        return error ? { success: false, error } : { success: true }
    })

    /** Opens a file in the person's editor, at a line and column when given. */
    async function openFileInEditor(
        filePath: string,
        baseCwd: string,
        line?: number,
        column?: number
    ): Promise<{ success: boolean; error?: string }> {
        console.log('[open-file-in-editor] ===== START =====')
        console.log('[open-file-in-editor] Input:', { filePath, baseCwd, line, column })

        try {
            const settings = store.get('settings') as UserSettings
            const editor = settings?.defaultEditor || 'vscode'

            const absolutePath = await resolveOpenTarget(filePath, baseCwd)
            if (!absolutePath) {
                console.log('[open-file-in-editor] ✗ File not found!')
                return { success: false, error: `File not found: ${filePath}` }
            }

            console.log('[open-file-in-editor] Final absolutePath:', absolutePath)

            // Get editor command
            let command: string
            if (editor === 'custom') {
                const customPath = settings?.customEditorPath
                if (!customPath) {
                    return { success: false, error: 'Custom editor path not configured' }
                }
                command = customPath
            } else {
                const editorCommands: Record<string, string> = {
                    'vscode': 'code',
                    'cursor': 'cursor',
                    'antigravity': 'antigravity'
                }
                command = editorCommands[editor]
                if (!command) {
                    return { success: false, error: `Unknown editor: ${editor}` }
                }
            }

            // Build command with project folder + file
            // VSCode, Cursor support: code /project -g file:line:column
            const escapedPath = absolutePath.replace(/'/g, "'\\''")
            const escapedCwd = baseCwd.replace(/'/g, "'\\''")

            let fullCommand: string
            if (!command.startsWith('open -a')) {
                // Editors like VSCode/Cursor: open project folder + goto file:line
                if (line) {
                    const location = column
                        ? `${absolutePath}:${line}:${column}`
                        : `${absolutePath}:${line}`
                    const escapedLocation = location.replace(/'/g, "'\\''")
                    fullCommand = `${command} '${escapedCwd}' -g '${escapedLocation}'`
                } else {
                    fullCommand = `${command} '${escapedCwd}' '${escapedPath}'`
                }
            } else {
                // For 'open -a' commands: open project folder, then file
                fullCommand = `${command} '${escapedCwd}' '${escapedPath}'`
            }

            console.log('[open-file-in-editor] Executing:', fullCommand)
            await execWithShell(fullCommand)

            return { success: true }
        } catch (e: any) {
            console.error('[open-file-in-editor] Error:', e.message)
            return { success: false, error: e.message }
        }
    }

    ipcMain.handle('open-file-in-editor', (_e, filePath: string, baseCwd: string, line?: number, column?: number) =>
        openFileInEditor(filePath, baseCwd, line, column)
    )

    // ---------------------------------------------------------------------
    // Agent integration IPC
    // ---------------------------------------------------------------------

    ipcMain.handle('get-usage-list', () => usageList.read())
    ipcMain.handle('get-usage-bar', () => usageList.bar())
    ipcMain.handle('get-usage-snapshot', (): UsageSnapshot => usageTracker.getSnapshot())

    ipcMain.handle('get-agent-status-snapshot', (): AgentStatusUpdate[] => agentStatusResolver.snapshot())

    /**
     * Reports a status the renderer derived itself (screen heuristic today, and
     * terminal-title parsing alongside it). The resolver decides whether it is
     * allowed to win — a fresh hook event always outranks it.
     */
    ipcMain.on('agent-status-observed', (_e, terminalId: string, status: SessionStatus, source: AgentStatusSource) => {
        agentStatusResolver.applyObservedStatus(terminalId, status, source)
    })

    ipcMain.handle('get-hook-state', (): HookInstallState => hookInstaller.verify())

    /**
     * Applies a new integration configuration. Enabling installs, disabling
     * fully uninstalls and restores whatever we displaced — leaving dead hooks
     * behind would slow the user's CLI forever.
     */
    ipcMain.handle('set-hook-integration', async (_e, next: HookIntegrationSettings): Promise<IPCResult<HookInstallState>> => {
        try {
            const settings = (store.get('settings') as UserSettings) || ({} as UserSettings)
            store.set('settings', { ...settings, agentHooks: next })

            if (!next.enabled) {
                const state = hookInstaller.uninstall()
                return { success: true, data: state }
            }

            // Uninstall first so a target that was just switched off is removed
            // rather than silently left in place.
            const state = hookInstaller.change(next)
            return { success: true, data: state }
        } catch (e: any) {
            return { success: false, error: e.message, errorType: 'UNKNOWN_ERROR' }
        }
    })

    ipcMain.handle('set-usage-alerts', (_e, next: UsageAlertSettings): boolean => {
        const settings = (store.get('settings') as UserSettings) || ({} as UserSettings)
        store.set('settings', { ...settings, usageAlerts: next })
        usageTracker.setAlertSettings(next)
        return true
    })

    // ---------------------------------------------------------------------
    // Diff review IPC
    // ---------------------------------------------------------------------

    const GIT_MAX_BUFFER = 64 * 1024 * 1024
    const diffArgs = ['diff', '--no-ext-diff', '--no-color', '--relative']

    const runGit = async (cwd: string, args: string[]): Promise<string> => {
        const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: GIT_MAX_BUFFER })
        return stdout
    }

    /**
     * Resolves what the working tree should be compared against.
     *
     * For a worktree workspace the useful comparison is "everything this branch
     * changed", which is the merge base with the branch it forked from — not
     * `HEAD`, because an agent's work is usually still uncommitted, and not
     * `base..HEAD`, because that hides the uncommitted part.
     */
    const resolveDiffRange = async (
        workspace: Workspace,
        base: DiffBase
    ): Promise<{ range: string; label: string }> => {
        if (base === 'base-branch' && workspace.baseBranch) {
            try {
                const mergeBase = (await runGit(workspace.path, ['merge-base', workspace.baseBranch, 'HEAD'])).trim()
                if (mergeBase) {
                    return { range: mergeBase, label: `${workspace.baseBranch}...${workspace.branchName ?? 'HEAD'}` }
                }
            } catch {
                // Base branch missing (deleted or never fetched): fall through
                // to the HEAD comparison rather than failing the whole panel.
            }
        }
        return { range: 'HEAD', label: 'uncommitted vs HEAD' }
    }

    const findWorkspace = (workspaceId: string): Workspace | undefined => {
        const workspaces = (store.get('workspaces') as Workspace[]) || []
        return workspaces.find((w) => w.id === workspaceId)
    }

    /** Untracked files are invisible to `git diff`, but they are exactly what an agent just created. */
    const listUntracked = async (cwd: string): Promise<string[]> => {
        try {
            const out = await runGit(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])
            return out.split('\0').filter((p) => p.length > 0)
        } catch {
            return []
        }
    }

    const countOutside = async (cwd: string, range: string): Promise<number> => {
        const prefix = (await runGit(cwd, ['rev-parse', '--show-prefix'])).trimEnd()
        if (!prefix) return 0
        const outside = ['--', ':/', ':(top,exclude,literal)' + prefix]
        const [tracked, untracked] = await Promise.all([
            runGit(cwd, ['diff', '--no-ext-diff', '--no-color', '--no-relative', '--name-only', '-z', range, ...outside]),
            runGit(cwd, ['ls-files', '--others', '--exclude-standard', '-z', ...outside])
        ])
        return (tracked + untracked).split('\0').length - 1
    }

    ipcMain.handle('git-diff-summary', async (_e, workspaceId: string, base: DiffBase): Promise<IPCResult<DiffSummary>> => {
        try {
            const workspace = findWorkspace(workspaceId)
            if (!workspace) return { success: false, error: 'Workspace not found' }

            const { range, label } = await resolveDiffRange(workspace, base)

            const [numstat, nameStatus, untracked, outsideCount] = await Promise.all([
                runGit(workspace.path, [...diffArgs, '--numstat', '-z', range]),
                runGit(workspace.path, [...diffArgs, '--name-status', '-z', range]),
                listUntracked(workspace.path),
                countOutside(workspace.path, range).catch(() => null)
            ])

            const files = parseDiffSummary(numstat, nameStatus)

            const added = untracked.filter((file) => !files.some((f) => f.path === file))
            // Unreadable (permissions, vanished mid-scan, not opening): still list it.
            const lines = await folderReads.newFileLines(workspace.path, added).catch(() => [])
            added.forEach((file, at) => files.push({ path: file, status: 'added', deletions: 0, ...(lines[at] ?? { additions: 0, binary: false }) }))

            files.sort((a, b) => a.path.localeCompare(b.path))

            return {
                success: true,
                data: {
                    base,
                    baseLabel: label,
                    outsideCount,
                    files,
                    totalAdditions: files.reduce((sum, f) => sum + f.additions, 0),
                    totalDeletions: files.reduce((sum, f) => sum + f.deletions, 0)
                }
            }
        } catch (e: any) {
            return { success: false, error: e.message, errorType: 'UNKNOWN_ERROR' }
        }
    })

    ipcMain.handle(
        'git-file-diff',
        async (_e, workspaceId: string, filePath: string, base: DiffBase): Promise<IPCResult<FileDiff>> => {
            try {
                const workspace = findWorkspace(workspaceId)
                if (!workspace) return { success: false, error: 'Workspace not found' }

                const { range } = await resolveDiffRange(workspace, base)

                let raw: string
                let status: FileDiff['status'] = 'modified'

                const untracked = await listUntracked(workspace.path)
                if (untracked.includes(filePath)) {
                    status = 'added'
                    // --no-index exits 1 when the files differ, which is the
                    // normal case here, so the non-zero exit is not an error.
                    try {
                        raw = await runGit(workspace.path, ['diff', '--no-ext-diff', '--no-color', '--no-index', '--unified=3', '--', '/dev/null', filePath])
                    } catch (e: any) {
                        raw = e?.stdout ?? ''
                    }
                } else {
                    raw = await runGit(workspace.path, [...diffArgs, '--unified=3', range, '--', `:(literal)${filePath}`])
                    if (!raw.trim()) {
                        // Renames with no content change produce empty output.
                        raw = await runGit(workspace.path, [...diffArgs, '--unified=3', '--find-renames', range, '--', `:(literal)${filePath}`])
                    }
                }

                return { success: true, data: parseFileDiff(raw, filePath, status) }
            } catch (e: any) {
                return { success: false, error: e.message, errorType: 'UNKNOWN_ERROR' }
            }
        }
    )

    /**
     * Types review feedback into an agent's terminal.
     *
     * The text is written without a trailing newline on purpose: the reviewer
     * gets to read what is about to be sent, and presses Enter themselves.
     * Auto-submitting would make a misdirected comment unrecoverable.
     */
    // ---------------------------------------------------------------------
    // AI Control API IPC
    // ---------------------------------------------------------------------

    ipcMain.handle('get-control-api-state', (): ControlApiState => controlApiServer.state())

    /** Applies immediately, like the hook toggle: the verified server state is the only honest answer. */
    ipcMain.handle('set-control-api', async (_e, next: ControlApiSettings): Promise<ControlApiState> => {
        const settings = (store.get('settings') as UserSettings) || ({} as UserSettings)
        const previous = getControlApiSettings()
        const merged = { ...DEFAULT_CONTROL_API, ...next }
        store.set('settings', { ...settings, controlApi: merged })
        // The folder name is read per request. Restarting the server for it
        // would cut every wait in flight.
        const running = controlApiServer.state().running
        // API-made Autocron jobs run only while the API is on: the Autocron tab shows why they wait
        if (merged.enabled !== previous.enabled) sendCronState()
        if (merged.enabled === previous.enabled && merged.port === previous.port && running === merged.enabled) {
            return controlApiServer.state()
        }
        if (!merged.enabled) remoteControlApi.clear()
        return controlApiServer.apply(merged)
    })

    ipcMain.handle('regenerate-control-api-token', (): ControlApiState => controlApiServer.regenerateToken())


    // Takes the AI mark off. No window calls it since the sidebar's "Disconnect AI" item went (2026-11-28,
    // report 2ea599ad); kept for a later way to do it by hand. The API's `release` does the same.
    ipcMain.handle('control-api-release-session', (_e, sessionId: string): boolean =>
        controlApiService.clearAiControl(sessionId)
    )

    // Session folders of the sidebar's All sessions view (SessionFolders). The windows change them here;
    // the Control API changes them in ControlApiService and announces it on SESSION_FOLDERS_CHANNEL
    // (window-made changes are not echoed back).
    ipcMain.handle('get-session-folders', () => sessionFolders.list())
    ipcMain.handle('create-session-folder', (_e, name: string) => sessionFolders.create(name))
    ipcMain.handle('rename-session-folder', (_e, folderId: string, name: string): boolean => sessionFolders.rename(folderId, name))
    ipcMain.handle('remove-session-folder', (_e, folderId: string): boolean => sessionFolders.remove(folderId))
    ipcMain.handle('set-session-folders-expanded', (_e, folderIds: unknown, expanded: boolean): boolean =>
        Array.isArray(folderIds) && sessionFolders.setExpanded(folderIds.filter((id): id is string => typeof id === 'string'), expanded === true))
    ipcMain.handle('reorder-session-folders', (_e, folderIds: unknown): boolean =>
        Array.isArray(folderIds) && sessionFolders.reorder(folderIds.filter((id): id is string => typeof id === 'string')))
    ipcMain.handle('move-session-to-session-folder', (_e, sessionId: string, folderId: string | null): boolean =>
        sessionFolders.moveSession(sessionId, typeof folderId === 'string' ? folderId : null))

    // Related sessions (the Map tab's Around · List, decision 0017). Recorded automatically by the Control API
    // (ControlApiService), added and removed by hand here.
    ipcMain.handle('get-session-relations', () => sessionRelations.all())
    ipcMain.handle('add-session-relation', (_e, from: string, to: string): boolean => sessionRelations.add(from, to))
    ipcMain.handle('remove-session-relation', (_e, a: string, b: string): boolean => {
        const source = sidebarSource()
        const present = new Set(source.workspaces.flatMap(w => w.sessions.map(s => s.id)))
        if (a === b || !present.has(a) || !present.has(b)) return false
        return sessionRelations.remove(a, b, stored => withHostParents(stored, phoneListed(source, stored), hostCatalog.state().hosts))
    })
    // Recently viewed sessions (sidebar All sessions order, the Related dialog's sort): the renderer reports each session the user switches to.
    ipcMain.handle('get-recent-sessions', () => recentSessions.list())
    ipcMain.handle('push-recent-session', (_e, sessionId: string): void => {
        if (typeof sessionId !== 'string' || !sessionId) return
        recentSessions.push(sessionId)
        // a person looked at it (search, an inbox request, a session link): Autocron no longer hides or closes it
        controlApiService.revealSession(sessionId)
    })
    // The tab row at the top of the main area: the renderer owns the order and saves the whole list.
    ipcMain.handle('get-session-tabs', () => sessionTabs.get())
    ipcMain.handle('set-session-tabs', (_e, state: unknown): void => sessionTabs.set(state))
    // The order the sidebar draws sessions in. Its workspace order lives in the renderer (a drag
    // reorders it there; a restart loads Home, then by createdAt), so the phone's list takes it from here.
    ipcMain.on('sidebar-session-order', (_e, sessionIds: unknown) => {
        if (Array.isArray(sessionIds)) sidebarSessionOrder = sessionIds.filter((id): id is string => typeof id === 'string')
    })
    // Inbox: requests sessions sent through the Control API (InboxStore). The renderer reads
    // them here and marks one read only when the user checks it off, or all with "Mark all read"
    // (report b165acc4: opening a session must not clear what it asked for).
    ipcMain.handle('get-inbox', () => everyInbox())
    // the session runs on that Mac: shown here once it is in the list
    ipcMain.handle('shared-inbox-open', async (_e, macId: unknown, sessionId: unknown): Promise<OwnerAnswer<string>> => {
        if (typeof macId !== 'string' || typeof sessionId !== 'string') return { ok: false, message: 'Not a request.' }
        const name = hostCatalog.nameOf(macId) || 'that Mac'
        return (await showOwnerSession(macId, sessionId))
            ? { ok: true, value: sessionId }
            : { ok: false, message: `That session runs on ${name} and cannot be shown here now. Open it there.` }
    })
    ipcMain.handle('mark-inbox-read', (_e, id: string): void => {
        if (typeof id === 'string') markInboxRead(id)
    })
    ipcMain.handle('mark-inbox-all-read', () => markInboxAllRead())
    ipcMain.handle('clear-inbox-read', () => clearInboxRead())
    // Session notices (NoticeStore): the Notices tab reads views and edits through the same checks as the Control API
    ipcMain.handle('get-notices', (): NoticeView[] => {
        noticeShare?.lookedAt()
        return noticeViews()
    })
    ipcMain.handle('get-notice-macs', () => (noticeShare?.macs() ?? []).flatMap((mac) => (mac.id && !mac.outside ? [{ id: mac.id, name: mac.name }] : [])))
    const noticeCall = (work: () => unknown): { ok: true } | { ok: false; message: string; changed?: true } => {
        try {
            work()
            return { ok: true }
        } catch (error) {
            return error instanceof ControlApiError ? { ok: false, message: error.message, ...(error.code === ITEM_CHANGED_CODE ? { changed: true as const } : {}) } : { ok: false, message: String(error) }
        }
    }
    const noticeBody = (draft: unknown): Record<string, unknown> => {
        const d = (draft && typeof draft === 'object' ? draft : {}) as Partial<NoticeDraft>
        return { text: d.text, requestReply: d.requestReply, to: d.target, ...(d.macs !== undefined ? { macs: d.macs } : {}), ...(d.until === null ? { untilReleased: true } : { until: d.until }) }
    }
    ipcMain.handle('create-notice', (_e, draft: unknown) => noticeCall(() => controlApiService.createNotice(noticeBody(draft), 'app', undefined, true)))
    const changeNotice = async (...change: Parameters<ControlApiService['changeNotice']>): Promise<{ ok: true } | { ok: false; message: string }> =>
        controlApiService.changeNotice(change[0], change[1], change[2], true).then(() => ({ ok: true as const }), (error) => ({ ok: false as const, message: error instanceof Error ? error.message : String(error) }))
    ipcMain.handle('update-notice', (_e, id: unknown, draft: unknown) => changeNotice(String(id), 'update', noticeBody(draft)))
    ipcMain.handle('release-notice', (_e, id: unknown, sessions: unknown, text: unknown) =>
        changeNotice(String(id), 'release', { sessions, text }))
    ipcMain.handle('stop-notice-here', (_e, id: unknown) => changeNotice(String(id), 'release', { here: true }))
    ipcMain.handle('remove-notice', (_e, id: unknown) => changeNotice(String(id), 'remove'))
    // Text hooks (decision 0040): Settings › Hooks edits here, the Control API the same store
    ipcMain.handle('get-text-hooks', (): Promise<TextHooksState> => textHooks.stateWithFiles())
    ipcMain.handle('get-other-mac-text-hooks', (_e, macId: unknown): Promise<OtherMacTextHooksAnswer> => otherMacTextHooks.list(String(macId)))
    const invalidHook = (): TextHookResult => ({ ok: false, message: 'Invalid hook request.' })
    const validHookId = (value: unknown): value is string => typeof value === 'string' && !!value
    const optionalHookId = (value: unknown): value is string | undefined => value === undefined || validHookId(value)
    ipcMain.handle('save-text-hook', (_e, id: unknown, input: unknown, ownerId: unknown, rev: unknown) => {
        if ((id !== null && !validHookId(id)) || !optionalHookId(ownerId) || !optionalHookId(rev)) return invalidHook()
        if (!input || typeof input !== 'object' || Array.isArray(input)) return invalidHook()
        return hookShare.change({ change: id === null ? 'create' : 'update', id: id ?? undefined, input: input as Record<string, unknown>, ownerId, rev }, { via: 'app' })
    })
    for (const change of ['remove', 'undo'] as const) {
        ipcMain.handle(`${change}-text-hook`, (_e, id: unknown, ownerId: unknown, rev: unknown) => {
            if (!validHookId(id) || !optionalHookId(ownerId) || !optionalHookId(rev)) return invalidHook()
            return hookShare.change({ change, id, ownerId, rev, input: {} }, { via: 'app' })
        })
    }
    ipcMain.handle('mute-text-hook', (_e, id: unknown, ownerId: unknown, muted: unknown) =>
        validHookId(id) && validHookId(ownerId) && typeof muted === 'boolean'
            ? hookShare.change({ change: 'mute', id, ownerId, input: { muted } }, { via: 'app' }) : invalidHook())
    ipcMain.handle('receive-text-hooks', (_e, receiving: unknown) =>
        typeof receiving === 'boolean' ? hookShare.change({ change: 'receive', input: { receiving } }, { via: 'app' }) : invalidHook())
    ipcMain.handle('recover-text-hooks', (_e, token: unknown) =>
        validHookId(token) ? hookShare.change({ change: 'recover', input: { token } }, { via: 'app' }) : invalidHook())
    ipcMain.handle('suggest-text-hook-files', (_e, typed: unknown): Promise<string[]> => textHooks.suggestFiles(String(typed)))
    ipcMain.handle('pick-text-hook-file', async (event): Promise<string | null> => {
        const window = BrowserWindow.fromWebContents(event.sender)
        const options: Electron.OpenDialogOptions = { properties: ['openFile', 'showHiddenFiles'], defaultPath: os.homedir() }
        const { filePaths } = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options))
        return filePaths[0] ? textHooks.shorten(filePaths[0]) : null
    })
    // Header checklists (ChecklistStore): the panel edits here, the Control API edits the same
    // store, and every change is broadcast on CHECKLISTS_CHANNEL.
    ipcMain.handle('get-checklists', () => checklists.list())
    ipcMain.handle('create-checklist', (_e, title: unknown, workspaceId: unknown): string | null => {
        const check = checkChecklistInput({ title }, { requireTitle: true })
        if (!check.ok) return null
        const workspace = typeof workspaceId === 'string' && workspaceId ? workspaceId : undefined
        return checklists.create({ title: check.title!, ...(workspace ? { workspaceId: workspace } : {}), client: 'app' })?.checklist.id ?? null
    })
    ipcMain.handle('update-checklist', (_e, id: unknown, patch: unknown): boolean => {
        if (typeof id !== 'string' || !patch || typeof patch !== 'object') return false
        const input = patch as Record<string, unknown>
        const check = checkChecklistInput(input, { requireTitle: false })
        if (!check.ok) return false
        const { ok: _ok, ...valid } = check
        const workspaceId = input.workspaceId === null || typeof input.workspaceId === 'string' ? (input.workspaceId || null) : undefined
        return checklists.update(id, { ...valid, ...(workspaceId !== undefined ? { workspaceId } : {}) }) !== null
    })
    ipcMain.handle('remove-checklist', (_e, id: unknown): boolean => typeof id === 'string' && checklists.remove(id))
    ipcMain.handle('add-checklist-item', (_e, id: unknown, text: unknown): boolean => {
        const items = checkItemTexts(text)
        if (typeof id !== 'string' || !items.ok || items.texts.length === 0) return false
        return checklists.addItems(id, items.texts) !== null
    })
    ipcMain.handle('update-checklist-item', (_e, id: unknown, itemId: unknown, patch: unknown): boolean => {
        if (typeof id !== 'string' || typeof itemId !== 'string' || !patch || typeof patch !== 'object') return false
        const input = patch as Record<string, unknown>
        const valid: { text?: string; done?: boolean } = {}
        if (typeof input.text === 'string' && cleanText(input.text)) valid.text = cleanText(input.text)
        if (typeof input.done === 'boolean') valid.done = input.done
        return checklists.updateItem(id, itemId, valid) !== null
    })
    ipcMain.handle('remove-checklist-item', (_e, id: unknown, itemId: unknown): boolean =>
        typeof id === 'string' && typeof itemId === 'string' && checklists.removeItem(id, itemId) !== null
    )
    // Work fields and answers go through the Control API service: the same checks (bot names, a
    // session that exists, limits) whether the panel or an agent sends them.
    ipcMain.handle('set-checklist-item-work', (_e, id: unknown, itemId: unknown, patch: unknown) => {
        const input = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>
        const dueSeen = typeof input.dueSeen === 'string' || input.dueSeen === null ? input.dueSeen : undefined
        return noticeCall(() =>
            controlApiService.updateChecklistItem(String(id), String(itemId), { assignee: input.assignee, status: input.status, due: input.due }, undefined, dueSeen)
        )
    })
    ipcMain.handle('answer-checklist-item', (_e, id: unknown, itemId: unknown, text: unknown, askId: unknown, anyway: unknown) => {
        const expect = { itemId: String(itemId), ...(anyway === 'record' ? { recordOnly: true as const } : {}), ...(anyway === true ? { anyway: true as const } : {}), ...(typeof askId === 'string' && askId ? { askId } : {}) }
        const answered = noticeCall(() => controlApiService.answerChecklistItem(String(id), String(itemId), text, 'app', expect))
        // the assignee hears of it in the background; what came of it is kept on the answer (answer.wake)
        if (answered.ok && anyway !== 'record') {
            try {
                controlApiService.startWakeAfterAnswer(String(id), String(itemId), 'app')
            } catch (error) {
                console.warn('[bots] wake after answer:', error)
            }
        }
        return answered
    })
    ipcMain.handle('mark-checklist-question-read', (_e, id: unknown, itemId: unknown, read: unknown, askId: unknown) =>
        noticeCall(() => controlApiService.markChecklistQuestionRead(String(id), String(itemId), { read, itemId: String(itemId), ...(typeof askId === 'string' && askId ? { askId } : {}) }))
    )
    ipcMain.handle('reopen-checklist-question', (_e, id: string, itemId: string, answerId: string) => noticeCall(() => {
        if (!checklists.reopenQuestion(id, itemId, answerId)) throw new Error('This question is no longer marked as answered in session.')
    }))
    // Bots on other Macs (Remote hosts that run CLI Manager): their list, and a press that opens one there.
    ipcMain.handle('list-remote-bots', () => remoteBots.list())
    ipcMain.handle('open-remote-bot', (_e, hostId: unknown, name: unknown) => remoteBots.open(hostId, name))
    ipcMain.handle('list-remote-bot-items', (_e, hostId: unknown, name: unknown) => remoteBots.items(hostId, name))
    ipcMain.handle('answer-remote-bot-item', (_e, hostId: unknown, name: unknown, checklistId: unknown, itemId: unknown, text: unknown, askId: unknown) =>
        remoteBots.answer(hostId, name, checklistId, itemId, text, askId)
    )
    ipcMain.handle('mark-remote-bot-question-read', (_e, hostId: unknown, checklistId: unknown, itemId: unknown, read: unknown, askId: unknown) =>
        remoteBots.markQuestionRead(hostId, checklistId, itemId, read, askId)
    )
    // The bot screen (app tab app:bots): another Mac's bot read there, and Wake… · Undo · a job's Run now / Pause / Resume there.
    ipcMain.handle('remote-bot-details', (_e, hostId: unknown, name: unknown) => remoteBots.details(hostId, name))
    ipcMain.handle('remote-bot-memory', (_e, hostId: unknown, name: unknown) => remoteBots.memory(hostId, name))
    ipcMain.handle('wake-remote-bot', (_e, hostId: unknown, name: unknown, prompt: unknown) => remoteBots.wake(hostId, name, prompt))
    ipcMain.handle('undo-remote-bot-memory-tidy', (_e, hostId: unknown, name: unknown) => remoteBots.undoTidy(hostId, name))
    ipcMain.handle('remote-bot-cron', (_e, hostId: unknown, cronId: unknown, action: unknown) => remoteBots.cronAction(hostId, cronId, action))
    ipcMain.handle('save-remote-bot-text', (_e, hostId: unknown, name: unknown, file: unknown, text: unknown, revision: unknown) => remoteBots.saveText(hostId, name, file, text, revision))
    ipcMain.handle('save-remote-bot-command', (_e, hostId: unknown, name: unknown, command: unknown, revision: unknown) => remoteBots.saveCommand(hostId, name, command, revision))
    // MEMORY.md · SOUL.md · bot.json's command edited on the bot screen: the Control API's own checks
    const botSave = async (save: () => Promise<unknown>): Promise<BotSaveResult> => {
        try {
            await save()
            return { ok: true }
        } catch (error) {
            if (!(error instanceof ControlApiError)) return { ok: false, message: String(error) }
            return { ok: false, message: error.message, ...(error.code === BOT_FILE_CHANGED_CODE ? { changed: true as const } : {}) }
        }
    }
    ipcMain.handle('save-bot-text', (_e, name: unknown, file: unknown, text: unknown, revision: unknown) => botSave(() => controlApiService.saveBotText(name, file, { text, revision })))
    ipcMain.handle('save-bot-command', (_e, name: unknown, command: unknown, revision: unknown) => botSave(() => controlApiService.saveBotCommand(name, { command, revision })))
    ipcMain.handle('save-bot-profile', (_e, name: unknown, change: { displayName?: unknown; picture?: unknown } | undefined) =>
        botSave(() => controlApiService.saveBotProfile(name, { displayName: change?.displayName, picture: change?.picture }))
    )
    ipcMain.handle('save-remote-bot-profile', (_e, hostId: unknown, name: unknown, change: unknown) => remoteBots.saveProfile(hostId, name, change))
    ipcMain.handle('bot-picture', (_e, hostId: unknown, name: unknown): Promise<string | null> | string | null => {
        if (hostId !== null) return remoteBots.picture(hostId, name)
        try {
            return controlApiService.botPicture(name).picture
        } catch {
            return null
        }
    })
    ipcMain.handle('bot-details', (_e, name: unknown): { ok: true; details: BotDetails } | { ok: false; message: string } => {
        try {
            return { ok: true, details: controlApiService.botDetails(String(name)).details }
        } catch (error) {
            return { ok: false, message: error instanceof ControlApiError ? error.message : String(error) }
        }
    })
    ipcMain.handle('list-bots', async () => {
        try {
            // Sidebar startup must not realpathSync every registered workspace. Resolve links
            // only when there are bots, using the same snapshot for the whole list.
            const workspaces = storedWorkspaces()
            const result = botService.list(botListing(workspaces, () => []))
            if (result.bots.length) {
                const places = new Map<string, string>()
                const probeFirst = (store.get('settings') as UserSettings | undefined)?.showWorktrees !== false
                await eachWorkspace(workspaces.filter(w => !w.parentWorkspaceId && !w.isPlayground), async w => {
                    const place = await workspaceReads.read(w.path, 'place', () => realpath(w.path).catch(() => path.resolve(w.path)), probeFirst)
                    if (place !== undefined) places.set(w.path, place)
                })
                const paths = botHomeWorkspaceFinder(workspaces, folder => places.get(folder) ?? path.resolve(folder))
                for (const bot of result.bots) bot.homeWorkspacePaths = paths(bot.home)
            }
            return result
        } catch {
            return { root: '', bots: [] }
        }
    })
    // The sidebar's Bots section: make a bot (its home folder) and wake one with a line the person wrote — the Control API's checks.
    ipcMain.handle('create-bot', (_e, name: unknown, soul: unknown) =>
        noticeCall(() => controlApiService.createBot({ name, ...(typeof soul === 'string' && soul.trim() ? { soul } : {}) }))
    )
    ipcMain.handle('wake-bot', async (_e, name: unknown, prompt: unknown): Promise<{ ok: true; sessionId: string; status: string; note?: string } | { ok: false; message: string }> => {
        try {
            const woke = await controlApiService.wakeBot(name, prompt, { client: 'app' }, true)
            if (!woke.promptSent) return { ok: false, message: wakeUnconfirmed(name, woke.note) }
            return { ok: true, sessionId: woke.sessionId, status: woke.status, ...(woke.note ? { note: woke.note } : {}) }
        } catch (error) {
            return { ok: false, message: error instanceof ControlApiError ? error.message : String(error) }
        }
    })
    // A bot row's press: the bot's session, opened in its home when it has none (BotService.open — nothing typed).
    ipcMain.handle('open-bot', async (_e, name: unknown): Promise<{ ok: true; sessionId: string; status: string } | { ok: false; message: string }> => {
        try {
            const opened = await controlApiService.openBot(name, { client: 'app' })
            controlApiService.revealSession(opened.sessionId)
            return { ok: true, sessionId: opened.sessionId, status: opened.status }
        } catch (error) {
            return { ok: false, message: error instanceof ControlApiError ? error.message : String(error) }
        }
    })
    ipcMain.handle('undo-bot-memory-tidy', async (_e, name: unknown): Promise<{ ok: true; lines: number } | { ok: false; message: string }> => {
        try {
            const undone = await controlApiService.undoBotMemoryTidy(name)
            return { ok: true, lines: undone.lines }
        } catch (error) {
            return { ok: false, message: error instanceof ControlApiError ? error.message : String(error) }
        }
    })
    ipcMain.handle('set-session-bot', async (_e, sessionId: unknown, bot: unknown) => {
        try {
            await controlApiService.setSessionBot(String(sessionId), bot)
            return { ok: true as const }
        } catch (error) {
            return { ok: false as const, message: error instanceof ControlApiError ? error.message : String(error) }
        }
    })
    // Chat dictation. A run belongs to the window that started it and ends when it goes away or reloads.
    const dictationOwners = new Set<number>()
    ipcMain.handle('dictation-status', () => dictation.status())
    ipcMain.handle('dictation-locales', () => dictation.locales())
    ipcMain.handle('dictation-start', (event, context: unknown) => {
        const sender = event.sender
        if (!dictationOwners.has(sender.id)) {
            dictationOwners.add(sender.id)
            const owner = sender.id
            sender.once('destroyed', () => {
                dictationOwners.delete(owner)
                dictation.ownerGone(owner)
            })
            sender.on('did-start-loading', () => dictation.ownerGone(owner))
        }
        const agent = (context as { agent?: unknown } | null)?.agent
        return dictation.start(sender.id, { agent: agent === 'claude' || agent === 'codex' ? agent : undefined })
    })
    ipcMain.handle('dictation-stop', (event, id: unknown): void => {
        if (typeof id === 'number') dictation.stop(event.sender.id, id)
    })
    ipcMain.handle('dictation-cancel', (event, id: unknown, reason: unknown): void => {
        if (typeof id === 'number') dictation.cancel(event.sender.id, id, reason === 'discarded' ? 'discarded' : 'cancelled')
    })
    ipcMain.handle('dictation-report', (event, id: unknown, outcome: unknown): void => {
        const value = outcome as { type?: unknown; text?: unknown } | null
        if (typeof id !== 'number' || !value) return
        if (value.type === 'sent' && typeof value.text === 'string') dictation.report(event.sender.id, id, { type: 'sent', text: value.text.slice(0, MAX_CHAT_TEXT_LENGTH) })
        else if (value.type === 'edited-away') dictation.report(event.sender.id, id, { type: 'edited-away' })
    })
    // Settings › Chat view: the log's folder in Finder ('missing' before anything was kept) and Delete all
    ipcMain.handle('dictation-log-open-folder', async (): Promise<'opened' | 'missing' | string> => {
        if (!existsSync(dictationLog.folder)) return 'missing'
        const error = await shell.openPath(dictationLog.folder)
        return error || 'opened'
    })
    ipcMain.handle('dictation-log-delete-all', (): void => dictationLog.deleteAll())
    // retention: at start and once a day (30 days of text, 7 of sound)
    const pruneDictationLog = (): void => {
        try {
            dictationLog.prune()
        } catch (error) {
            console.warn('[dictation-log] prune failed:', error instanceof Error ? error.message : error)
        }
    }
    pruneDictationLog()
    setInterval(pruneDictationLog, 24 * 60 * 60 * 1000).unref()
    // Chat view (ConversationService). A window's subscriptions end with it.
    const chatSubscriptions = new Map<number, Map<string, number>>()
    // Thread chips watch their children even when the optional sidebar status dots are off.
    // Only parents with an open Chat view are polled, and only changed rows trigger a read in the renderer.
    const threadSubscriptions = new Map<number, Map<string, number>>()
    let threadSnapshots = new Map<string, string>()
    // The sidebar's Threads list and its badge: windows showing All sessions, by webContents id → count.
    // Only while one is there does the tick widen to every anchored parent (0 extra work otherwise).
    const threadListSubscribers = new Map<number, number>()
    let threadListSnapshot: string | null = null
    let threadTimer: ReturnType<typeof setInterval> | null = null
    // The phone's open Chat views (its chat socket, phoneSockets.ts): the same tick, told by callback, not IPC.
    const phoneThreadListeners = new Map<string, Set<() => void>>()
    const refreshThreads = (): void => {
        const parents = new Set([...threadSubscriptions.values()].flatMap((subs) => [...subs.keys()]))
        for (const sessionId of phoneThreadListeners.keys()) parents.add(sessionId)
        const listOpen = [...threadListSubscribers.values()].some((count) => count > 0)
        if (parents.size === 0 && !listOpen && threadTimer) {
            clearInterval(threadTimer)
            threadTimer = null
        }
        if (!listOpen) threadListSnapshot = null
        const tick = pollChatThreadChanges(parents, anchoredChatParents, threadSnapshots, chatThreadSources, listOpen ? { previous: threadListSnapshot } : undefined)
        threadSnapshots = tick.snapshots
        if (tick.all) {
            threadListSnapshot = tick.all.snapshot
            if (tick.all.changed) {
                for (const [owner, count] of threadListSubscribers) {
                    if (count === 0) continue
                    const target = webContents.fromId(owner)
                    if (target && !target.isDestroyed()) target.send('chat-threads-all-changed')
                }
            }
        }
        for (const sessionId of tick.changed) {
            for (const [owner, subs] of threadSubscriptions) {
                if (!subs.has(sessionId)) continue
                const target = webContents.fromId(owner)
                if (target && !target.isDestroyed()) target.send('chat-threads-changed', { sessionId })
            }
            for (const listener of phoneThreadListeners.get(sessionId) ?? []) listener()
        }
    }
    refreshChatThreadSubscriptions = (): void => {
        try { refreshThreads() } catch (error) { console.warn('[chat-threads] Refresh failed:', error) }
    }
    ipcMain.handle('closed-memos-list', () => closedMemos.list())
    ipcMain.handle('closed-memos-remove', (_e, sessionId: unknown) => typeof sessionId === 'string' && closedMemos.remove(sessionId))
    ipcMain.handle('stars-list', () => starredMessages.list())
    ipcMain.handle('stars-star', (_e, sessionId: string, ref: StarTurnRef) => starredMessages.star(sessionId, ref))
    ipcMain.handle('stars-unstar', (_e, id: string) => starredMessages.unstar(id))
    ipcMain.handle('stars-restore', (_e, id: string) => starredMessages.restore(id))
    ipcMain.handle('stars-note', (_e, id: unknown, note: unknown) => starredMessages.note(String(id), typeof note === 'string' ? note : ''))
    ipcMain.handle('stars-move', (_e, id: string, sessionId: string | null, goesOn: boolean, ref?: StarTurnRef) => starredMessages.move(id, sessionId, goesOn, ref))
    ipcMain.handle('stars-undo-move', (_e, id: string, sessionId: string | null) => starredMessages.undoMove(id, sessionId))
    ipcMain.handle('stars-text', (_e, id: string) => starredMessages.text(id))
    ipcMain.handle('stars-reach', (_e, id: string) => starredMessages.reach(id))
    ipcMain.handle('stars-reopen', (_e, id: string) => starredMessages.reopen(id))
    ipcMain.handle('chat-threads', (_event, sessionId: unknown): ChatThread[] =>
        typeof sessionId === 'string' ? readChatThreads(sessionId) : []
    )
    // An anchor never changes, so a quote read once stays right; misses are read again next time.
    const threadQuotes = new Map<string, string>()
    const THREAD_QUOTE_CACHE_MAX = 500
    const quoteFor = (parentId: string, thread: ChatThread): string => {
        const key = `${parentId}\0${thread.turnTs ?? ''}\0${thread.turnIndex ?? ''}`
        const cached = threadQuotes.get(key)
        if (cached !== undefined) return cached
        const quote = conversationService.replyQuote(parentId, { turnTs: thread.turnTs, ...(thread.turnIndex === undefined ? {} : { turnIndex: thread.turnIndex }) })
        if (quote) {
            if (threadQuotes.size >= THREAD_QUOTE_CACHE_MAX) threadQuotes.clear()
            threadQuotes.set(key, quote)
        }
        return quote
    }
    // `quotes: false` is the closed list's badge count: statuses only, no transcript reads.
    ipcMain.handle('chat-threads-all', (_event, quotes: unknown): ChatThreadEntry[] =>
        allChatThreads(anchoredChatParents, chatThreadSources.relations(), chatThreadSources.sessions(), chatThreadScreen)
            .map((row) => ({ ...row, quote: quotes === false ? '' : quoteFor(row.parentId, row) }))
    )
    ipcMain.handle('chat-threads-all-subscribe', (event): void => {
        const sender = event.sender
        if (!threadListSubscribers.has(sender.id)) {
            const clear = (): void => {
                sender.removeListener('destroyed', clear)
                sender.removeListener('render-process-gone', clear)
                sender.removeListener('did-start-navigation', navigating)
                threadListSubscribers.delete(sender.id)
                refreshChatThreadSubscriptions()
            }
            const navigating = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean): void => {
                if (mainFrame && !inPlace) clear()
            }
            sender.once('destroyed', clear)
            sender.once('render-process-gone', clear)
            sender.on('did-start-navigation', navigating)
        }
        threadListSubscribers.set(sender.id, (threadListSubscribers.get(sender.id) ?? 0) + 1)
        if (!threadTimer) {
            threadTimer = setInterval(refreshChatThreadSubscriptions, 1000)
            threadTimer.unref()
        }
        refreshChatThreadSubscriptions()
    })
    ipcMain.handle('chat-threads-all-unsubscribe', (event): void => {
        const count = threadListSubscribers.get(event.sender.id) ?? 0
        if (count === 0) return
        // The sender's cleanup listeners stay until it goes; a later subscribe reuses the slot.
        if (count === 1) threadListSubscribers.set(event.sender.id, 0)
        else threadListSubscribers.set(event.sender.id, count - 1)
        refreshChatThreadSubscriptions()
    })
    ipcMain.handle('chat-threads-subscribe', (event, sessionId: unknown): void => {
        if (typeof sessionId !== 'string') return
        const sender = event.sender
        let subs = threadSubscriptions.get(sender.id)
        if (!subs) {
            subs = new Map()
            threadSubscriptions.set(sender.id, subs)
            const clear = (): void => {
                sender.removeListener('destroyed', clear)
                sender.removeListener('render-process-gone', clear)
                sender.removeListener('did-start-navigation', navigating)
                threadSubscriptions.delete(sender.id)
                refreshChatThreadSubscriptions()
            }
            const navigating = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean): void => {
                if (mainFrame && !inPlace) clear()
            }
            sender.once('destroyed', clear)
            sender.once('render-process-gone', clear)
            sender.on('did-start-navigation', navigating)
        }
        subs.set(sessionId, (subs.get(sessionId) ?? 0) + 1)
        if (!threadTimer) {
            threadTimer = setInterval(refreshChatThreadSubscriptions, 1000)
            threadTimer.unref()
        }
        refreshChatThreadSubscriptions()
    })
    /** A phone's chat socket watches one parent's chips; the returned function stops it (the timer stops with the last). */
    subscribePhoneChatThreads = (sessionId, onChange) => {
        let listeners = phoneThreadListeners.get(sessionId)
        if (!listeners) {
            listeners = new Set()
            phoneThreadListeners.set(sessionId, listeners)
        }
        // each socket its own entry: two phones on one chat are two listeners
        const listener = (): void => onChange()
        listeners.add(listener)
        if (!threadTimer) {
            threadTimer = setInterval(refreshChatThreadSubscriptions, 1000)
            threadTimer.unref()
        }
        refreshChatThreadSubscriptions()
        return () => {
            const current = phoneThreadListeners.get(sessionId)
            if (!current?.delete(listener)) return
            if (current.size === 0) phoneThreadListeners.delete(sessionId)
            refreshChatThreadSubscriptions()
        }
    }
    ipcMain.handle('chat-threads-unsubscribe', (event, sessionId: unknown): void => {
        if (typeof sessionId !== 'string') return
        const subs = threadSubscriptions.get(event.sender.id)
        const count = subs?.get(sessionId) ?? 0
        if (!subs || count === 0) return
        if (count === 1) subs.delete(sessionId)
        else subs.set(sessionId, count - 1)
        refreshChatThreadSubscriptions()
    })
    const agentConversationReply = async (action: () => Promise<unknown>): Promise<unknown> => {
        try { return await action() } catch (error) {
            if (error instanceof AgentConversationError) return { error: { code: error.code, message: error.message, ...error.details } }
            console.error('[agent-conversations] Request failed:', error)
            return { error: { code: 'internal', message: 'Could not read or connect the conversation.' } }
        }
    }
    ipcMain.handle('agent-conversations-list', (_e, id: string) => agentConversationReply(() => agentConversations.list(id)))
    ipcMain.handle('agent-conversation-connect', (_e, id: string, body: AgentConversationConnectInput) =>
        agentConversationReply(() => agentConversations.connect(id, body)))

    ipcMain.handle('conversation-get', (_e, sessionId: string, limit?: number, options?: ConversationReadOptions) =>
        typeof sessionId === 'string' ? conversationService.getConversation(sessionId, typeof limit === 'number' ? limit : undefined, options) : null
    )
    ipcMain.handle('conversation-subscribe', (event, sessionId: string): void => {
        if (typeof sessionId !== 'string') return
        const sender = event.sender
        let subs = chatSubscriptions.get(sender.id)
        if (!subs) {
            subs = new Map()
            chatSubscriptions.set(sender.id, subs)
            sender.once('destroyed', () => {
                for (const [id, count] of chatSubscriptions.get(sender.id) ?? []) {
                    for (let i = 0; i < count; i++) conversationService.unsubscribe(id)
                }
                chatSubscriptions.delete(sender.id)
            })
        }
        subs.set(sessionId, (subs.get(sessionId) ?? 0) + 1)
        conversationService.subscribe(sessionId)
    })
    ipcMain.handle('conversation-unsubscribe', (event, sessionId: string): void => {
        const subs = chatSubscriptions.get(event.sender.id)
        const count = subs?.get(sessionId) ?? 0
        if (!subs || count === 0) return
        if (count === 1) subs.delete(sessionId)
        else subs.set(sessionId, count - 1)
        conversationService.unsubscribe(sessionId)
    })
    // the view switch carries what was being written (4b9cb0c2)
    // a remote session's chat opens a file it names: copied from the host first (decision 0026)
    ipcMain.handle('chat-fetch-remote-file', (_e, sessionId: unknown, filePath: unknown, maxBytes: unknown, local: unknown) =>
        typeof sessionId === 'string' && typeof filePath === 'string'
            ? remoteFiles.fetch(sessionId, filePath, typeof maxBytes === 'number' && maxBytes > 0 ? maxBytes : undefined,
                local === 'preview' || local === 'source' ? local : undefined)
            : { status: 'refused', reason: 'bad_path', message: 'No path.' }
    )
    ipcMain.handle('chat-read-remote-picture', async (_e, sessionId: unknown, filePath: unknown) => {
        if (typeof sessionId !== 'string' || typeof filePath !== 'string' || !IMAGE_EXTENSIONS.includes(fileExtension(filePath))) return null
        const file = await remoteFiles.fetchPhone(sessionId, filePath, new AbortController().signal, PHONE_IMAGE_PREVIEW_BYTES)
        if (!file.ok || !file.bytes.length) return null
        const format = await fileFormat(file.extension, async limit => file.bytes.subarray(0, limit))
        if (format.kind !== 'image' || !(await remoteFiles.phoneNamed(sessionId, file.requested))) return null
        return `data:${format.mime};base64,${file.bytes.toString('base64')}`
    })
    // a file attached in a remote session's chat is written on the host, where its agent reads it
    ipcMain.handle('chat-upload-remote-attachment', (_e, sessionId: unknown, name: unknown, bytes: unknown) => {
        const data = bytes instanceof Uint8Array ? bytes : bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : null
        return typeof sessionId === 'string' && data
            ? remoteFiles.upload(sessionId, typeof name === 'string' ? name : 'pasted', data)
            : { status: 'rejected', reason: 'unreadable', message: 'The file could not be read.' }
    })
    ipcMain.handle('chat-draft-to-terminal', (_e, sessionId: unknown, text: unknown) =>
        typeof sessionId === 'string' && typeof text === 'string'
            ? conversationService.placeDraftInTerminal(sessionId, text)
            : { status: 'refused', reason: 'empty' }
    )
    ipcMain.handle('chat-draft-from-terminal', (_e, sessionId: unknown, returned?: unknown) =>
        typeof sessionId === 'string' ? conversationService.takeTerminalDraft(sessionId, undefined, typeof returned === 'string' ? returned : undefined) : { status: 'empty' }
    )
    ipcMain.handle('chat-send', (_e, sessionId: string, text: string, options?: unknown) =>
        typeof sessionId === 'string' && typeof text === 'string'
            ? conversationService.send(sessionId, text, undefined, chatSendOptions(options))
            : { status: 'rejected', reason: 'empty', message: 'Nothing to send.' }
    )
    // «Fork into a new session» from one reply: the aliases first — the fork keeps the person's start command
    ipcMain.handle('chat-fork', async (_e, sessionId: unknown, request: unknown) => {
        if (typeof sessionId !== 'string' || !request || typeof request !== 'object') {
            return { status: 'rejected', reason: 'unknown_session', message: 'No such session.' }
        }
        await ensureShellAliases()
        return conversationService.fork(sessionId, request as ChatForkRequest)
    })
    ipcMain.handle('chat-cancel-queued', (_e, sessionId: string): void => {
        if (typeof sessionId === 'string') conversationService.cancelQueued(sessionId)
    })
    ipcMain.handle('chat-discard-queued', (_e, sessionId: unknown, id: unknown): boolean => {
        return typeof sessionId === 'string' && typeof id === 'string' ? conversationService.discardQueued(sessionId, id) : false
    })
    ipcMain.handle('chat-send-queued-now', (_e, sessionId: unknown, id: unknown) =>
        typeof sessionId === 'string' && typeof id === 'string'
            ? conversationService.sendQueuedNow(sessionId, id)
            : { status: 'rejected', reason: 'empty', message: 'That message is no longer waiting.' }
    )
    ipcMain.handle('chat-interrupt', (_e, sessionId: unknown) =>
        typeof sessionId === 'string'
            ? conversationService.interrupt(sessionId)
            : { status: 'rejected', reason: 'not_running', message: 'No such session.' }
    )
    ipcMain.handle('chat-image', (_e, sessionId: unknown, ref: unknown) =>
        typeof sessionId === 'string' && typeof ref === 'string' ? conversationService.getImage(sessionId, ref) : null
    )
    ipcMain.handle('chat-tool-output', (_e, sessionId: unknown, ref: unknown) =>
        typeof sessionId === 'string' && typeof ref === 'string' ? conversationService.getToolOutput(sessionId, ref) : null
    )
    ipcMain.handle('chat-commands', (_e, sessionId: unknown) =>
        typeof sessionId === 'string' ? conversationService.commandsFor(sessionId) : []
    )
    ipcMain.handle('chat-background-tasks', (_e, sessionId: unknown) =>
        typeof sessionId === 'string' ? conversationService.listBackgroundTasks(sessionId) : { tasks: [], moreRunning: 0, serverTime: new Date().toISOString() }
    )
    // A pasted picture has no path of its own: it is stored for the agent to read (`@path` in the message).
    ipcMain.handle('chat-save-attachment', (_e, name: unknown, bytes: unknown) =>
        saveChatAttachment(path.join(os.tmpdir(), 'climanager-chat'), typeof name === 'string' ? name : 'pasted', bytes)
    )
    // A file the chat names that the preview cannot show (a PDF, a video): the Mac's own app for it.
    ipcMain.handle('chat-open-path', async (_e, target: unknown, sessionId?: unknown): Promise<{ success: boolean; error?: string }> => {
        if (typeof target !== 'string' || !path.isAbsolute(target)) return { success: false, error: 'File not found' }
        try {
            if (!(await isThere(target))) return { success: false, error: 'File not found' }
        } catch (error) {
            return { success: false, error: (error as Error).message }
        }
        // A web page goes through Artifact Dock when it is there: Chrome's new tab would be closed as a duplicate (fc98b340).
        const extension = path.extname(target).slice(1).toLowerCase()
        if (BROWSER_PAGE_EXTENSIONS.has(extension)) {
            const { socketPath } = dockLocation(process.env, process.platform, os.homedir())
            if ((await openInDock(socketPath, target, typeof sessionId === 'string' ? sessionId : undefined)) === 'opened') return { success: true }
        }
        let itself: string | null
        try {
            itself = await fileItself(target)
        } catch (error) {
            return { success: false, error: (error as Error).message }
        }
        if (!itself) {
            shell.showItemInFolder(target)
            return { success: true }
        }
        // a page keeps the address it was named by: its pictures are looked for beside it
        const error = await shell.openPath(BROWSER_PAGE_EXTENSIONS.has(extension) ? target : itself)
        return error ? { success: false, error } : { success: true }
    })
    ipcMain.handle('prompt-answer', (_e, sessionId: string, answer: PromptAnswer) => {
        const valid = typeof sessionId === 'string' && answer && typeof answer.signature === 'string' &&
            (('optionIndex' in answer && Number.isInteger(answer.optionIndex)) ||
                ('optionIndices' in answer && Array.isArray(answer.optionIndices)) ||
                ('customText' in answer && typeof answer.customText === 'string'))
        return valid
            ? conversationService.answerPrompt(sessionId, answer)
            : { status: 'rejected', reason: 'bad_answer', message: 'Pick an option or type an answer.' }
    })

    ipcMain.handle('peek-sessions', (_e, sessionIds: string[]) =>
        controlApiService.peekSessions(Array.isArray(sessionIds) ? sessionIds.filter((id) => typeof id === 'string') : [])
    )

    // ---------------------------------------------------------------------
    // Agent integration startup
    //
    // Re-installing on every launch is intentional: it repairs the script paths
    // after an app update or a move, and re-adds our entries if another tool
    // rewrote the config. Every step is idempotent and reports failure instead
    // of throwing, so a broken integration can never stop the app from booting.
    // ---------------------------------------------------------------------
    try {
        const isSpoolOurs = !testRunWithoutIsolatedHome()
        if (isSpoolOurs) hookInstaller.pruneSpool()

        const hookSettings = getHookSettings()
        if (hookSettings.enabled && hookIntegrationAllowed()) {
            const state = hookInstaller.install(hookSettings)
            console.log('[agent-hooks] Install state:', JSON.stringify(state))
        }

        if (isSpoolOurs) {
            hookRuntimeProblem = perlProblem()
            textHooks.start()
        }
        if (isSpoolOurs) agentHookBridge.start()
        usageTracker.setAlertSettings(getUsageAlertSettings())
        usageTracker.start()
    } catch (error) {
        console.error('[agent-hooks] Startup failed, continuing without integration:', error)
    }


    // Before the window loads and before anything is pruned: what waited to end when the last run died (decision 0036).
    endedSessions.recover()
    // Before the window loads, so the sidebar never shows a leftover scratch registration.
    tidyAtStart('scratch-workspaces', () => controlApiService.pruneSpentEphemeral())
    const existingSessionIds = new Set(
        ((store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((w) => (w.sessions ?? []).map((s) => s.id)).concat(endedSessions.ids())
    )
    tidyAtStart('relations', () => sessionRelations.prune(existingSessionIds))
    tidyAtStart('recent-sessions', () => recentSessions.prune(existingSessionIds))
    tidyAtStart('tabs', () => sessionTabs.prune(existingSessionIds))
    tidyAtStart('inbox', () => inbox.prune(existingSessionIds))
    tidyAtStart('notices', () => notices.prune(existingSessionIds))
    noticeDelivery?.poke()
    tidyAtStart('finished', () => finishedSessions?.prune(existingSessionIds))
    tidyAtStart('finished-off', () => finishedSessions?.poke())
    tidyAtStart('checklists', () => checklists.prune(new Set(((store.get('workspaces') as Workspace[] | undefined) ?? []).map((w) => w.id))))
    // prune() only announces a change; the badge must show what survived the restart either way.
    updateInboxBadge(everyInbox().filter((r) => !r.readAt).length)
    // After the inbox was tidied: what this finds has its line there.
    ptyDaemon.onConnection = (up) => void terminalHostLogin.connected(up).catch((error) => console.warn('[terminal-host-login]', error))
    if (ptyDaemon.connected) ptyDaemon.onConnection(true)

    applySessionStatusSetting(store.get('settings') as UserSettings | undefined)
    approvalAlerts.start()

    // apply() never throws; a port conflict shows up in Settings instead of blocking boot.
    void controlApiServer.apply(getControlApiSettings()).then((state) => {
        if (state.error) console.error('[control-api]', state.error)
    })
    foreignSessions.apply()
    hostSessions.start()
    hostCatalog.start()
    resourceHistory.apply()
    startToldFolder()
    startSayingReach()
    // the copies are read from disk now: they count in the badge, and what a Mac was not told yet goes on being told
    tellSharedInbox()
    // a loop the daemon kept through the restart runs: it is counted, typed into by its jobs and shown to the other Macs
    const kept = loopManager.getState()
    void terminalManager.takeOverKept(kept.sessions.map((loop) => ({ id: loop.terminalId, cwd: kept.projects.find((project) => project.id === loop.loopProjectId)?.path ?? os.homedir() })))
        .then(() => sharedWorkChanged('loop'))
        .catch((error) => console.warn('[loops] kept terminals were not taken over:', error))
    noticeShare?.start()
    hookShare.start()

    phone = setupPhone({
        remoteFiles,
        quickReplyChat: () => quickReplySource.chat(),
        store,
        remoteState: (id) => remoteSessions.state(id),
        plugins: {
            mentions: async (id, query, trigger, mask) => {
                const session = pluginSessionOf(id)
                return (await pluginManager?.mentions(query, session ? { id, ...session } : null, trigger, mask)) ?? []
            },
            triggers: () => pluginManager?.mentionTriggers() ?? []
        },
        toldByApprovalAlerts: (id) => approvalAlerts.tells(id),
        terminals: terminalManager,
        mirror: terminalMirror,
        eventLog: terminalEventLog,
        conversation: conversationService,
        usage: () => usageList.read(),
        otherMacs: () => {
            hostCatalog.looked()
            return hostCatalog.state().hosts
        },
        renameSession: async (id, name) => {
            try {
                return (await controlApiService.renameSession(id, name)).name
            } catch (error) {
                if (error instanceof ControlApiError && error.status === 404) return null
                throw error
            }
        },
        // decision 0009 amendment 2026-12-02: the phone writes the memo the Mac's pad keeps
        writeMemo: (id, pages) => controlApiService.setSessionMemo(id, pages),
        endLoss: async (id) => {
            const session = sessionById(id)
            if (!session || session.remote || session.fromOtherMac || session.bot || terminalMirror.hasExited(id)) return null
            const agent = sessionAgentName(session) ?? agentOfCommand(session.initialCommand) ?? undefined
            const readDraft = async (): Promise<boolean | 'unread'> => {
                if (await controlApiService.onlyShellLeft(id).catch(() => false)) return false
                const caughtUp = await terminalMirror.flush(id).catch(() => false)
                return caughtUp ? controlApiService.hasDraft(id, agent) : 'unread'
            }
            const draft = agent ? await Promise.race([
                readDraft(),
                delay(PHONE_END_SCREEN_MS, 'unread' as const, { ref: false })
            ]) : false
            return { draft, queued: conversationService.hasQueuedWork(id) }
        },
        // f683eafe r2: the phone's End session is the Control API's close — the sidebar's row, the
        // store, the relations and the inbox go the same way; nothing is handed over
        endSession: (id, by) => {
            try {
                const { name, state } = controlApiService.getSession(id)
                const session = sessionById(id)
                const runsOn = state !== 'exited' && !!session && runsOnAfterEnd(session) !== null
                controlApiService.closeSession(id, undefined, 'phone')
                // the Mac's trace of it: a line at the bottom of the sidebar (PHONE_ENDED_SESSION_CHANNEL)
                broadcast(PHONE_ENDED_SESSION_CHANNEL, { sessionId: id, name, by, ...(runsOn ? { runsOn } : {}) })
                return true
            } catch (error) {
                if (error instanceof ControlApiError && error.status === 404) return false
                throw error
            }
        },
        // decision 0009 amendment 2026-12-03: Pin to Top and the session folders from the phone's row ⋯ —
        // the same store fields and window event as the sidebar's and the Control API's
        pinSession: (id, pinned) => controlApiService.setSessionPinned(id, pinned),
        moveSessionToFolder: (id, folderId) => {
            // by id only: the Control API's move also takes a name (and can find two) — the phone names an id it was given
            if (folderId !== null && !sessionFolders.list().some((folder) => folder.id === folderId)) return 'unknown_folder'
            try {
                controlApiService.moveSessionToFolder(id, folderId)
                return 'moved'
            } catch (error) {
                if (error instanceof ControlApiError && error.status === 404) return 'unknown_session'
                throw error
            }
        },
        bots: {
            homes: () => botService.homes(),
            picture: (name) => botService.pictureBytes(name),
            checklists: () => checklists.list(),
            open: async (name) => {
                try {
                    const opened = await controlApiService.openBot(name, { client: 'phone' })
                    return { sessionId: opened.sessionId, status: opened.status }
                } catch (error) {
                    if (error instanceof ControlApiError) return { refused: { status: error.status, code: error.code, message: error.message } }
                    throw error
                }
            },
            markRead: ({ checklistId, itemId, askId, read }) => {
                try {
                    controlApiService.markChecklistQuestionRead(checklistId, itemId, { read, itemId, ...(askId ? { askId } : {}) })
                    return { status: 'marked' }
                } catch (error) {
                    if (error instanceof ControlApiError) return { refused: { status: error.status, code: error.code, message: error.message } }
                    throw error
                }
            },
            answer: ({ checklistId, itemId, askId, text }) => {
                try {
                    controlApiService.answerChecklistItem(checklistId, itemId, text, 'phone', { itemId, ...(askId ? { askId } : {}) })
                } catch (error) {
                    if (error instanceof ControlApiError) return { refused: { status: error.status, code: error.code, message: error.message } }
                    throw error
                }
                try {
                    controlApiService.startWakeAfterAnswer(checklistId, itemId, 'phone')
                } catch (error) {
                    console.warn('[bots] wake after a phone answer:', error)
                }
                return { status: 'answered' }
            }
        },
        personWrites: (id) => {
            controlApiService.revealSession(id)
            void hostSessionKeeper.written(id)
        },
        inbox: {
            rows: () => everyInbox(),
            unread: () => inboxUnread,
            markSeen: (requests) => markInboxSeen(requests)
        },
        hostLoginEnded: () => terminalHostLogin.state === 'ended',
        stars: { list: () => starredMessages.list(), text: (id) => starredMessages.text(id) },
        jobs: {
            own: () => cronService.views(),
            others: () => ({ macs: hostCatalog.otherMacs(), items: hostCatalog.items('cron').filter((entry) => !entry.own).map(({ owner, item }) => ({ owner, item })) }),
            detail: async (macId, jobId) => {
                if (macId !== null) return sharedCrons.detail(macId, jobId)
                const own = cronService.withRuns(jobId)
                return own ? { ok: true, value: { ...own, rev: cronRev(own.cron) } } : { ok: false, message: 'That job is gone.' }
            },
            act: async (macId, jobId, action, rev) => {
                if (macId !== null) return sharedCrons.act(macId, jobId, action, rev)
                const cron = cronService.get(jobId)
                if (!cron) return { ok: false, message: 'That job is gone.' }
                if (rev !== null && rev !== cronRev(cron)) return { ok: false, changed: true, message: 'The job changed since this phone read it. Look again.' }
                if (action === 'run') {
                    // how it went is its run row: an agent can take a minute to come up
                    void cronService.runNow(cron.id).catch((error) => console.warn('[phone] run now:', error))
                    return { ok: true, value: null }
                }
                const updated = cronService.update(cron.id, { enabled: action === 'resume' })
                return updated.ok ? { ok: true, value: null } : { ok: false, message: updated.message }
            }
        },
        screenStatus: {
            states: () => sessionScreenStatus.snapshot().changes,
            agentsRun: (id) => sessionScreenStatus.agentsRun(id),
            follow: (onChange) => {
                if (sessionScreenStatus.running) onChange(sessionScreenStatus.snapshot().changes)
                phoneFollowsStatus = onChange
                if (statusPollerReasons.setPhone(true)) applySessionStatusReasons()
                return () => {
                    phoneFollowsStatus = null
                    if (statusPollerReasons.setPhone(false)) applySessionStatusReasons()
                }
            }
        },
        yourTurn,
        broadcast,
        mask: { homeDir: os.homedir(), username: currentUsername() },
        userDataDir: app.getPath('userData'),
        staticDir: join(__dirname, '../renderer'),
        recentSessions: () => recentSessions.list(),
        isRemoteBot: (session) => session.remote?.hostOwned === true && remoteBots.botOf(session.remote.host, session.id) !== undefined,
        remoteBots: () => remoteBots.phoneList(),
        remoteBotOf: (session) => (session.remote?.hostOwned ? remoteBots.shownBotOf(session.remote.host, session.id) : undefined),
        sidebarSessionOrder: () => sidebarSessionOrder,
        sessionRelations: () => sessionRelations.all(),
        // the chips under a reply (phone gap ③): the rows the Mac's `chat-threads` returns, and its tick's changes
        chatThreads: {
            read: readChatThreads,
            subscribe: (sessionId, onChange) => subscribePhoneChatThreads(sessionId, onChange)
        },
        feedback: {
            enabled: () => feedbackMode.enabled(),
            appVersion: () => app.getVersion(),
            relay: relayFeedbackRequest,
            terminalContext: feedbackTerminalContext
        }
    })
    void phone.start()
    void botWebhooks.start()

    createWindow()

    // Autocron: a tick every 30 s, and one right after the Mac wakes — that is when runs
    // missed while asleep are caught up (or marked missed) per each job's setting.
    // The first tick waits for the main window: new sessions are spawned by its renderer.
    const firstWindow = mainWindow as BrowserWindow | null
    if (firstWindow) firstWindow.webContents.once('did-finish-load', () => cronService.start())
    else cronService.start()
    powerMonitor.on('resume', () => void cronService.tick())
    powerMonitor.on('unlock-screen', () => void cronService.tick())
    // Remote sessions (0018): after a wake, retry now instead of waiting out ssh's keepalive (up to 45 s)
    // and the launcher's ladder. A sleep longer than the keepalive window drops connections that still read as up.
    powerMonitor.on('suspend', () => {
        suspendedAt = Date.now()
    })
    powerMonitor.on('resume', () => remoteWoke(suspendedAt === null ? 0 : Date.now() - suspendedAt))
    powerMonitor.on('unlock-screen', () => retryRemoteSessions('wake'))
    if (process.env.CLIMANGER_TEST_USERDATA) {
        ;(globalThis as { __remoteWoke?: (sleptMs: number) => void }).__remoteWoke = (sleptMs) => remoteWoke(sleptMs)
    }

    app.on('activate', function () {
        // On macOS it's common to re-create a window in the app when the
        // dock icon is clicked and there are no other windows open.
        if (isBackgroundMode) {
            // Exit background mode when dock icon is clicked
            showFromBackground()
        } else if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible() && !isTestHeadless) {
            // opened hidden for an Autocron run while the person had closed it
            mainWindow.show()
        } else if (BrowserWindow.getAllWindows().length === 0) {
            createWindow()
        }
    })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
    // On macOS a quit resumed inside before-quit can close the last window without emitting will-quit (T2119).
    if (quitPhase === 'ended' && terminalManager.startsNoMore) return app.quit()
    // In background mode, don't quit
    if (isBackgroundMode) {
        return
    }
    if (process.platform !== 'darwin') {
        app.quit()
    }
})

// Remove the discovery file so tools do not try a server that is gone.
app.on('will-quit', () => {
    workspaceReads.close()
    // one that stands in open() does not hear that the app is gone
    folderReads.end()
    namedFiles.end()
    addMac.cancel()
    macGroup.closeDoors()
    approvalAlerts.stop()
    noticeDelivery?.stop()
    finishedSessions?.stop()
    foreignSessions.stop()
    hostSessions.stop()
    remoteSessions.stop()
    stopCodeUploads()
    hostCatalog.stop()
    resourceHistory.stop()
    toldFolder.stop()
    noticeShare?.stop()
    pluginManager?.groupInstall?.stop()
    hookShare.stop()
    cronService.stop()
    botWebhooks.stop()
    void controlApiServer.stop()
    void phone?.server.stop()
    terminalMirror.disposeAll()
    dictation.dispose()
    apiInputs.flush()
})

// Handle app quit request (Cmd+Q or close button)
app.on('before-quit', (event) => {
    if (quitPhase === 'ended') return
    const asksForNothing = quitPhase === 'open' && endedSessions.ids().length === 0 && terminalManager.listTerminalIds().length === 0
    // Not held back even for a moment: a log out or shutdown of the Mac asks this way too.
    if (asksForNothing && !terminalManager.hostMayHold()) return
    event.preventDefault()
    // Asked again while the dialog is up, or while terminals are being ended: the first one goes on.
    if (quitPhase !== 'open') return

    // Automated tests must never be blocked by the quit confirmation dialog, unless one is about it
    if (process.env.CLIMANGER_TEST_USERDATA && process.env.CLIMANAGER_TEST_QUIT_DIALOG !== '1') {
        quitPhase = 'ending'
        endedSessions.finishAll()
        terminalManager.startsNoMore = true
        void terminalManager.killAll().finally(() => {
            quitPhase = 'ended'
            app.quit()
        })
        return
    }

    quitPhase = 'asking'
    void askThenQuit().catch((error) => {
        console.error('[quit] called off', error)
        if (quitPhase === 'ended') return
        quitPhase = 'open'
        terminalManager.startsNoMore = false
    })
})

async function askThenQuit(): Promise<void> {
    const watch = terminalManager.hostLink()
    // An ended session that still waits for Undo is not one to ask about (decision 0036)
    const asksAbout = (id: string): boolean => !endedSessions.holds(id)
    const kept = await terminalManager.sessionsHostKeeps()
    const host = { answers: kept.answers, sessions: kept.ids.filter(asksAbout).length }
    const terminals = new Set([...terminalManager.listTerminalIds(), ...kept.ids].filter(asksAbout)).size
    // An update that began meanwhile takes the app down by itself.
    if (quitPhase !== 'asking') return
    if (terminals === 0 && host.answers) {
        // Session IDs preserved for resume; validateCliSessionIds() on next startup cleans up stale ones.
        // What the host was not seen to hold is left to it.
        return endedSessions.ids().length > 0 ? endAllAndQuit() : quitAndKeep(watch, conversationService.messagesHeld())
    }

    const messagesHeld = conversationService.messagesHeld()
    const quitDialog = quitDialogFor({
        terminals,
        running: terminalManager.getRunningProcessCount(),
        host,
        // A remote session's tmux runs on at its host, whatever ends here.
        inApp: terminalManager.sessionsInApp().filter((id) => asksAbout(id) && !sessionById(id)?.remote).length,
        messagesHeld,
        installAsked
    })
    installAsked = false
    const dialogIcon = nativeImage.createFromPath(logoIcon)
    const { response } = await dialog.showMessageBox({
        type: 'question',
        title: 'Quit CLI Manager',
        message: quitDialog.message,
        detail: quitDialog.detail,
        buttons: quitDialog.buttons,
        defaultId: quitDialog.defaultId,
        cancelId: quitDialog.cancelId,
        icon: dialogIcon.isEmpty() ? undefined : dialogIcon
    })
    if (quitPhase !== 'asking') return

    const choice = quitDialog.choices[response] ?? 'cancel'
    // Session IDs preserved — validateCliSessionIds() cleans up on next startup
    if (choice === 'keep-sessions') await quitAndKeep(watch, messagesHeld)
    else if (choice === 'terminate') await endAllAndQuit()
    else {
        quitPhase = 'open'
        if (choice === 'background') enterBackgroundMode()
    }
}

/**
 * Create system tray icon with context menu
 */
function createTray(): void {
    if (tray) return  // Already exists

    const trayIcon = nativeImage.createFromPath(icon)
    // Resize for tray (16x16 is standard for macOS menu bar)
    const resizedIcon = trayIcon.resize({ width: 16, height: 16 })
    resizedIcon.setTemplateImage(true)  // Makes it adapt to dark/light menu bar

    tray = new Tray(resizedIcon)
    tray.setToolTip('CLI Manager - Running in background')

    const contextMenu = Menu.buildFromTemplate([
        {
            label: 'Show CLI Manager',
            click: () => {
                showFromBackground()
            }
        },
        { type: 'separator' },
        {
            label: `${terminalManager.getTerminalCount()} Terminal(s) Active`,
            enabled: false
        },
        { type: 'separator' },
        {
            label: 'Quit',
            click: () => void endAllAndQuit()
        }
    ])

    tray.setContextMenu(contextMenu)

    // Click on tray icon shows the app
    tray.on('click', () => {
        showFromBackground()
    })
}

/**
 * Enter background mode - hide window and show tray
 */
function enterBackgroundMode(): void {
    isBackgroundMode = true
    createTray()

    // Hide all windows
    BrowserWindow.getAllWindows().forEach(win => {
        win.hide()
    })

    // On macOS, hide dock icon when in background
    if (process.platform === 'darwin' && app.dock) {
        app.dock.hide()
    }

    console.log('[Background Mode] Entered - terminals still running')
}

/**
 * Exit background mode - show window and remove tray
 */
function showFromBackground(): void {
    isBackgroundMode = false

    // Show dock icon on macOS
    if (process.platform === 'darwin' && app.dock) {
        app.dock.show()
    }

    // Show windows
    const windows = BrowserWindow.getAllWindows()
    if (windows.length === 0) {
        createWindow()
    } else {
        windows.forEach(win => {
            win.show()
            win.focus()
        })
    }

    // Remove tray
    if (tray) {
        tray.destroy()
        tray = null
    }

    console.log('[Background Mode] Exited - window restored')
}

// In this file you can include the rest of your app"s specific main process
// code. You can also put them in separate files and require them here.

// ============================================
// Auto Updater 이벤트 핸들러
// ============================================

// Helper to send update status to all windows
function sendUpdateStatus(status: string, data?: any) {
    BrowserWindow.getAllWindows().forEach(win => {
        win.webContents.send('update-status', { status, ...data })
    })
}

let updateReady = false
let includeOptional = (store.get('settings') as UserSettings | undefined)?.optionalUpdates === true
let optionalOffer: string | undefined
let optionalDownloadVersion: string | undefined
let optionalCheck: { discarded: boolean } | undefined

function setOptionalUpdates(enabled: boolean): void {
    if (enabled === includeOptional) return
    includeOptional = enabled
    if (!enabled) {
        if (optionalCheck) optionalCheck.discarded = true
        if (optionalOffer) sendUpdateStatus('idle')
        return
    }
    void checkForUpdate().then(result => {
        if (includeOptional && result.hasUpdate) sendUpdateStatus('available', { ...result, announce: true })
    })
}

// electron-updater shares a pending check. Share the whole pair too, so a concurrent
// caller never mistakes the Atom lookup for its required /latest check.
let pendingCheck: ReturnType<typeof findUpdate> | undefined

async function findUpdate() {
    const required = await autoUpdater.checkForUpdates()
    if (!includeOptional || !required || required.isUpdateAvailable) return required

    // GitHubProvider returns the selected tag alongside the manifest. Validate it
    // before the updater emits update-available or replaces its download target.
    const supported = autoUpdater.isUpdateSupported
    const prerelease = autoUpdater.allowPrerelease
    const check = { discarded: false }
    optionalCheck = check
    try {
        autoUpdater.allowPrerelease = true
        autoUpdater.isUpdateSupported = info => !check.discarded && 'tag' in info &&
            info.tag === 'v' + info.version && supported(info)
        const candidate = await autoUpdater.checkForUpdates()
        if (!check.discarded && candidate?.isUpdateAvailable) return candidate
    } catch {
        // An optional feed failure leaves the successful required answer intact.
    } finally {
        autoUpdater.allowPrerelease = prerelease
        autoUpdater.isUpdateSupported = supported
        optionalCheck = undefined
    }
    if (check.discarded) {
        sendUpdateStatus('not-available')
        return required
    }
    if (optionalOffer) sendUpdateStatus('idle')
    sendUpdateStatus('not-available')
    return required
}

autoUpdater.on('checking-for-update', () => {
    if (optionalCheck) return
    console.log('Checking for update...')
    sendUpdateStatus('checking')
})

autoUpdater.on('update-available', (info) => {
    console.log('Update available:', info.version)
    optionalOffer = optionalCheck ? info.version : undefined
    if (includeOptional) sendUpdateStatus('available', { version: info.version, optional: !!optionalCheck })
    else sendUpdateStatus('available', { version: info.version })
})

autoUpdater.on('update-not-available', () => {
    if (includeOptional || optionalCheck) return
    console.log('Already up to date.')
    sendUpdateStatus('not-available')
})

autoUpdater.on('download-progress', (progress) => {
    console.log(`Download progress: ${Math.round(progress.percent)}%`)
    sendUpdateStatus('downloading', { percent: Math.round(progress.percent) })
})

autoUpdater.on('update-downloaded', (info) => {
    console.log('Update downloaded:', info.version)
    updateReady = true
    if (info.version === optionalDownloadVersion) sendUpdateStatus('ready', { version: info.version, optional: true })
    else sendUpdateStatus('ready', { version: info.version })
})

autoUpdater.on('error', (err, message) => {
    if (optionalCheck && message?.startsWith('Cannot check for updates')) return
    console.error('Update error:', err)
    // electron-updater's words for a check that failed: what it downloaded before is still put in
    if (!message?.startsWith('Cannot check for updates')) updateReady = false
    sendUpdateStatus('error', { message: err.message })
})

// IPC handlers for manual update control
ipcMain.handle('check-for-update', checkForUpdate)
async function checkForUpdate() {
    // In dev mode, auto-updater doesn't work properly
    if (is.dev) {
        return { success: false, error: 'dev-mode', isDev: true }
    }

    try {
        console.log('Checking for updates...')
        console.log('Current version:', app.getVersion())

        // The updater shares a single request. Let the discarded lookup restore the
        // required feed first, then start a fresh check instead of returning its old answer.
        if (optionalCheck?.discarded) await pendingCheck
        const result = includeOptional || pendingCheck
            ? await (pendingCheck ??= findUpdate().finally(() => { pendingCheck = undefined }))
            : await autoUpdater.checkForUpdates()
        const currentVersion = app.getVersion()
        const latestVersion = result?.updateInfo?.version

        console.log('Latest version:', latestVersion)
        console.log('Update info:', JSON.stringify(result?.updateInfo, null, 2))

        if (latestVersion && result?.isUpdateAvailable) {
            if (includeOptional) return { success: true, version: latestVersion, hasUpdate: true, optional: latestVersion === optionalOffer }
            return { success: true, version: latestVersion, hasUpdate: true }
        } else {
            return { success: true, version: currentVersion, hasUpdate: false }
        }
    } catch (error: any) {
        console.error('Update check error:', error)
        console.error('Error stack:', error.stack)
        return { success: false, error: error.message }
    }
}

// Download update manually (user clicks "Download" button)
ipcMain.handle('download-update', async () => {
    optionalDownloadVersion = optionalOffer
    try {
        await autoUpdater.downloadUpdate()
        return { success: true }
    } catch (error: any) {
        console.error('Download update error:', error)
        sendUpdateStatus('error', { message: error.message, downloadFailed: true })
        return { success: false, error: error.message }
    }
})

/** Long enough for every window to paint the "Installing update…" screen before main blocks. */
const INSTALL_PAINT_DELAY_MS = 150

// A session waiting on a silent terminal host: the person starts a new shell in the app instead (followup8 #2).
ipcMain.handle('terminal-start-fresh', (_e, id: unknown) => {
    if (typeof id === 'string') terminalManager.startFresh(id)
})

// Settings › Terminal, with Keep Sessions Across Restarts off (QA-05).
ipcMain.handle('get-terminal-host-login-ended', () => hostLoginEnded())
ipcMain.handle('end-all-and-reopen', () => askThenReopen())
ipcMain.handle('pty-daemon-running', () => ptyDaemon.running())
ipcMain.handle('pty-daemon-kept-count', () => terminalManager.daemonTerminalCount())
ipcMain.handle('pty-daemon-end-kept', async () => {
    await terminalManager.endDaemonTerminals()
    return true
})
// Terminals a daemon of an earlier protocol still runs (QA-01): they cannot be shown, only ended.
ipcMain.handle('pty-daemon-legacy-count', () => ptyDaemon.legacyTerminalCount())
ipcMain.handle('pty-daemon-end-legacy', async () => {
    await ptyDaemon.endLegacy()
    return true
})

/** Install was pressed while a quit waited: when that quit is called off, the person is told nothing was installed. */
let installAsked = false
let installWaits = false
ipcMain.on('install-update-later', () => { installAsked = false })
ipcMain.handle('install-update', () => {
    installAsked = quitPhase === 'ending'
    if (installAsked || installWaits) return
    // Skips the before-quit dialog
    quitPhase = 'ended'
    // Killing every pty and handing over to the installer blocks this process
    // for seconds; tell the windows first so they show why instead of freezing.
    sendUpdateStatus('installing')
    const watch = terminalManager.keepsDaemonPtys ? terminalManager.hostLink() : null
    installWaits = true
    setTimeout(() => {
        const wait = watch ? keepAfterInput(watch, watch.since + GO_IN_BEFORE_QUIT_MS, 'install') : saveHistoryBeforeQuit()
        void wait.catch(() => {
            if (watch) void terminalManager.killAll({ keepDaemonPtys: terminalManager.keepsDaemonPtys })
        }).finally(() => { installWaits = false }).then(() => {
            if (!watch) void terminalManager.killAll({ keepDaemonPtys: terminalManager.keepsDaemonPtys })
            autoUpdater.quitAndInstall()
        })
    }, INSTALL_PAINT_DELAY_MS)
})
