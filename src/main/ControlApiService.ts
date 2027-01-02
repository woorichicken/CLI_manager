import { EMPTY_SHELL_MESSAGE, emptyOpenCodeShell, OPENCODE_WINDOW_OPEN } from './opencodeCommands'
import { FOREGROUND_READ_MS, type ForegroundReader } from './shellPrompt'
import type { ResourceHistory } from './resources/ResourceHistory'
import { readAtRequest, readHistoryRequest } from './resources/requests'
import type { ResourceHistoryView, ResourcesAtView, ResourcesNow } from '../shared/resources'
import os from 'os'
import { RemoteCodeError } from './RemoteCode'
import { remoteCodeLog, type SshFailure, SSH_FAILURE_MESSAGE, normalizeRemoteTarget, REMOTE_CLAUDE_ACCOUNT_NOTE_TEXT, type RemoteClaudeAccount, type RemoteConnectionInfo, type RemoteConnectionState, type RemoteTarget, remoteHostLabel } from '../shared/remoteSession'
import type { LocalClaudeAccountView } from '../shared/localClaudeAccount'
import {
    findRemoteHost,
    REMOTE_HOST_ERROR_TEXT,
    remoteHostDestination,
    resolveNewSessionHost,
    type RemoteHost,
    type RemoteHostCheckResult,
    type RemoteHostClaudeAccount,
    type RemoteHostInput,
    type RemoteHostInputError
} from '../shared/remoteHosts'
import { macNames, type GroupInfo, type GroupRemovePlan, type MacGroupView } from '../shared/macGroup'
import type { GroupAnswer, JoinAnswer } from './group/MacGroup'
import type { SizeAnswer, SizeHandover } from './sizeHandover'
import type { ClosedMemos } from './ClosedMemos'
import type { ClosedMemo } from '../shared/closedMemos'
import { HostMemos, MEMO_PAGES_MAX, MEMO_SEND_MAX_BYTES } from './HostMemos'
import { isEditTime, isMemoPages, memoPagesIn, putMemoEditedAt, putMemoPages, putStarredPages, sameMemo } from '../shared/hostMemo'
import type { MemoEdit, MemoStars } from '../shared/memoStars'
import type { RemoteFileSession } from './RemoteFiles'
import { applyHostHidden, applyHostMetadata, HOST_AI_MAX_AGE_MS, hostFileFolder, hostSessionsHosts, isHostMetadata, type HostMetadata, type IncomingHostMetadata, type HostSessionsHost } from './HostSessions'
import type { RemoteHostResult } from './RemoteHostStore'
import { REMOTE_API_METHODS, RemoteApiError, remoteApiPath, type RemoteApiRequest, type RemoteApiResponse } from './RemoteControlApi'
import { parentsInForest, sessionForestFor, unlistedSessionIds, wouldMakeLoop } from '../renderer/src/utils/relatedSessions'
import { commandAgent, commandWords, newSessionOpensInChat } from '../shared/agentCommand'
import { agentOfCommand, type AgentCli } from '../shared/gettingStarted'
import { applySessionLabels, matchesSessionLabels, parseSessionWorkRole, SESSION_WORK_ROLES, type SessionWorkRole } from '../shared/sessionLabels'
import { AgentConversations, AgentConversationError } from './agentConversations'
import { CronChangedError, LOOP_TYPE_NOTES, type CronRunExpectation, type LoopTypeResult } from './CronService'
import type { AgentConversationConnectInput, AgentConversationConnectResult, AgentConversationList, ChatForkRequest, ChatForkResult, ConversationAgent, ConversationSnapshot, ConversationTurn } from '../shared/conversation'
import { chatAgentOf, SCREEN_BEHIND_CODE, SUBMISSION_COVERED } from '../shared/conversation'
import { appUsageForPhone } from './phone/phoneUsage'
import { firstPromptAgent, type AgentStarts, type FirstPromptOutcome } from './firstPrompt'
import { AGENT_STARTING_CODE, REMOTE_AGENT_STARTING } from './remoteResume'
import { OUTCOME_UNKNOWN_CODE } from './RemoteBots'
import { maskSecretLines } from './maskSecrets'
import type { HostCatalogRow } from '../shared/hostCatalog'
import { PLUGIN_LOG_LINES, type PluginActionResult, type PluginFeedbackItem, type PluginInstallRequestResult, type PluginFeedbackList, type PluginFeedbackStatus, type PluginSource, type PluginState, type PluginsOverview, type PluginStatus } from '../shared/plugins'
import { PluginFeedbackError } from './plugins/PluginFeedbackStore'
import type { ForkOpenInput, ForkOpenResult, NoticeDraft, NoticeRetry, WordsGoingIn } from './ConversationService'
import { existsSync, realpathSync, statSync } from 'fs'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'
import {
    AgentStatusUpdate,
    Checklist,
    ChecklistAnswerWake,
    ChecklistAssignee,
    ChecklistItem,
    ClosedHereResult,
    ClosedHereSession,
    InboxRequest,
    LoopProject, LoopState,
    UsageSnapshot,
    visibleAiControl,
    ControlApiSessionChange,
    ControlApiSessionEvent,
    DEFAULT_CONTROL_API,
    SessionFolder,
    SessionPeek,
    TerminalSession,
    TerminalTemplate,
    UserSettings,
    Workspace,
    WorkspaceFolder
} from '../shared/types'
import { TerminalManager } from './TerminalManager'
import { isInputBoxRule, listsAgyTasks } from './screenLines'
import { holdsOnly, holdsWords, MIN_QUIET_MS, showsTailOf, TerminalMirror } from './TerminalMirror'
import { SessionRelations } from './SessionRelations'
import { SessionFolders, SESSION_FOLDERS_CHANNEL } from './SessionFolders'
import { checkInboxInput, InboxStore } from './InboxStore'
import { REACHED_MAX,
    NOTICE_REPLY_FEATURE,
    supportsNoticeReply,
    checkNoticeTarget,
    checkNoticeText,
    checkNoticeUntil,
    isDayKey,
    noticeActive,
    noticeLine,
    noticeRowForMac,
    targetMatches,
    releasedFromHere,
    typedFromHere,
    viewNotice,
    wasReached,
    type NoticeOrigin,
    type NoticePatch,
    type NoticeMac,
    type NoticeSessionInfo,
    type NoticeStore
} from './NoticeStore'
import type { TextHooks, TextHookWho } from './TextHooks'
import type { HookRequest, TextHookResult, TextHooksState, TextHookView } from '../shared/textHooks'
import type { NoticeSessionView, Notice, NoticeMacs, NoticeTarget, NoticeView } from '../shared/types'
import { isApiMessage, isInputPhotoPath, readApiInputEntries, readSharedApiInput, type ApiInputEntry } from './ApiInputLog'
import { ChecklistStatus, ChecklistStore, checkChecklistInput, checkNewItems, cleanText, isComplete, sameAnswer, type AnswerRef, type ItemFilter } from './ChecklistStore'
import { checklistHeadRev, checklistItemRev, checklistRev, loopRev } from './sharedWorkRows'
import { ITEM_CHANGED_CODE, type OwnerCallResult, type OwnerRequest } from './OwnerCalls'
import { CHECKLIST_TAGS_UNSUPPORTED, readOwnerChecklist, type ChecklistElsewhere } from './SharedChecklists'
import { isItemDuePast, localMinute } from '../shared/itemDue'
import { carriesItemDue, CHECKLIST_ITEM_DUE_FEATURE, CHECKLIST_ITEM_DUE_UNSUPPORTED, CHECKLIST_STAR_FEATURE, CHECKLIST_STAR_UNSUPPORTED, CHECKLIST_TAGS_FEATURE, CHECKLIST_READ_UNSUPPORTED, hasFeature, isChecklistStarOnly, isOlderForRead, type ChecklistRevs } from '../shared/sharedChecklists'
import { LoopLaunchError, type LoopLauncher } from './LoopLauncher'
import type { ReadRequest } from '../shared/sharedInbox'
import { WORK_ERROR_STATUS, checkAnswer, checkItemWork, type WorkCheck } from './checklistItemWork'
import { answerGoesTo, BOT_PREAMBLE_TOO_LONG_CODE, botPreambleTooLong, isBotName, isItemClosed, itemAnsweredLine, itemState, parseAssignee, parseItemState, sameAssignee, withBotPreamble, type BotDetails, type BotOpenResult, type BotPictureView, type BotView, type BotWakeResult, type ItemState } from '../shared/bots'
import type { BotWebhooks } from './BotWebhooks'
import type { BotWebhookList, BotWebhookState } from '../shared/botWebhooks'
import { findBotCopy, listBotCopies, type BotCopySummary, type BotCopyWhole, type KeptBotCopy } from './botCopyApi'
import type { BotService } from './BotService'
import type { BotTidyResult, BotUndoResult } from './botMemory'
import type { BotMemoryView } from '../shared/botMemoryTidy'
import { hookSaysRunning } from './hookRunning'
import { briefSkips } from './threadBrief'
import { BrowserError, type BrowserService } from './browser/BrowserService'
import { openerLabel, type BrowserHolder, type BrowserOpener, type BrowserTab } from '../shared/browser'
import { effectiveVisibility, previewMessage } from '../shared/chatVisibility'
import { changeHideRule, isMessageKind, ruleRow } from './chatVisibilityApi'
import { addQuickReply, quickRepliesView, removeQuickReply, updateQuickReply, type ApiQuickReplies, type ApiQuickReply, type QuickReplyChange } from './quickReplyApi'
import { QUICK_REPLY_SOURCE_PATH, type QuickReplySource } from './QuickReplySource'
import type { QuickReplyMac, QuickReplySourceView } from '../shared/quickReplySource'
import { changeShortcuts, isShortcutAction, shortcutsView, shortcutView, type ApiShortcut, type ApiShortcuts } from './shortcutApi'
import { appLog, errorKind } from './appLog'
import { applySettingsPatch, settingKeysView, settingValues, SETTINGS_ELSEWHERE, type SettingKeyView } from './settingsApi'

const DEFAULT_QUIET_MS = 1500

const PTY_START_TIMEOUT_MS = 15_000

const NOTICE_STARTUP_WAIT_MS = 5 * 60_000
const STARTUP_MIN_MS = 1_500
const STARTUP_QUIET_MS = 2_000
const STARTUP_TIMEOUT_MS = 60_000

const WAIT_POLL_MS = 200
/** `zsh -ic claude`, `/bin/sh bot.sh`: a shell that runs something, and leaves the terminal's own shell in front when that ends. */
const SHELL_RUNS_PROGRAM = /^\s*(?:\S*\/)?(?:zsh|bash|sh|dash|ksh)(?:\s+-[^\sc]+)*\s+(?:-\S*c|[^-\s])/
/** A shell this new may still be starting its agent. */
const AGENT_START_MS = 20_000
/** How long after a restart input waits for a session's agent to be back. Under Autocron's two minutes of grace: its tick waits too. */
const REOPEN_MS = 90_000
/** An agent in front that has drawn no input yet: dozens starting at once have taken over three minutes. */
const REOPEN_UNREAD_MS = 5 * 60_000
/** …and over REST, whose callers give a request 30 seconds. */
const REOPEN_REQUEST_MS = 22_000
/** …and no longer than this for a screen that stands still all along: waiting does not bring it back. */
const REOPEN_BEHIND_MS = 5_000
/** A restored agent's startup question is answered by the app itself (startupPrompts.ts); one that stays is for a person. */
const REOPEN_QUESTION_MS = 5_000
const READY_ASK_MS = 500
/** How long after a pending first prompt went in its opener's own second send of it is still taken for the same one. */
const SAME_PROMPT_MS = 2 * 60_000
const MAX_WAIT_MS = 10 * 60 * 1000

const SLEPT_WHEN_POLL_LATE_BY_MS = 5_000

/**
 * Agent TUIs treat a burst of characters as a paste; an Enter inside that
 * burst becomes a newline instead of a submit. Waiting before Enter keeps the
 * two apart. Longer text takes the program longer to ingest.
 */
const SUBMIT_DELAY_BASE_MS = 150
const SUBMIT_DELAY_PER_CHAR_MS = 0.02
const SUBMIT_DELAY_MAX_MS = 1_500
const KEY_GAP_MS = 60

const SUBMIT_CONFIRM_MS = 3_000
const SUBMIT_CONFIRM_POLL_MS = 250
const NOTICE_MAX_POLL_DELAY_MS = 3_050
const SUBMIT_RETRIES = 2
/**
 * How often the input is looked at right after an Enter. OpenCode 2.5.1 empties its input on Enter and, when the
 * turn ends before an answer (a provider limit, a stop), puts the prompt back about 300ms later (QA 12-17 e901c83a:
 * 281–329ms turns). Two looks 250ms apart missed the empty input, and the prompt back in it read as a lost Enter.
 */
const SUBMIT_GONE_POLL_MS = 50
const SUBMIT_HEAD_CHARS = 16
const CODEX_PASTE_MIN = 200

/**
 * Terminals read ESC followed quickly by a character as Alt+character, so text
 * sent right after an Escape key vanished. Node's readline waits 500ms before
 * deciding a lone ESC is a key press; waiting a little longer is on the safe side.
 */
const ESCAPE_SETTLE_MS = 600
/** Claude Code 2.1.358 reads these otherwise when pasted: a command sign, an editing key such as Ctrl+U, an image's path (it attaches the image). */
const CHANGED_BY_A_PASTE = /^[/!#]|[\x00-\x1f\x7f]|\.(png|jpe?g|gif|webp)\b/i
/** What a click or a key in the terminal changed is on the screen after this long. */
const HANDS_SETTLE_MS = 700
/** A window that is still on the screen after a key may be one the key closed. */
const WINDOW_CLOSE_MS = 1_500
const ESCAPE = '\x1b'


const MAX_OUTPUT_LINES = 2000
const DEFAULT_OUTPUT_LINES = 60
const MAX_TEXT_LENGTH = 100_000
const MAX_NAME_LENGTH = 80

export const NAMED_KEYS: Record<string, string> = {
    enter: '\r',
    escape: '\x1b',
    esc: '\x1b',
    tab: '\t',
    'shift-tab': '\x1b[Z',
    backspace: '\x7f',
    space: ' ',
    up: '\x1b[A',
    down: '\x1b[B',
    right: '\x1b[C',
    left: '\x1b[D',
    'shift-left': '\x1b[1;2D',
    'ctrl-c': '\x03',
    'ctrl-d': '\x04',
    'ctrl-l': '\x0c',
    'ctrl-u': '\x15'
}

export type SessionState = 'starting' | 'busy' | 'idle' | 'exited'

function localHook(hook: TextHookView): boolean {
    return hook.macs === undefined || hook.macs === 'local'
}

function withHookScope(hook: TextHookView): TextHookView {
    return { ...hook, macs: hook.macs ?? 'local' }
}

function forwardedHook({ before, groupId, delivery, ownerId, ...hook }: TextHookView): TextHookView {
    return withHookScope(hook)
}

export class ControlApiError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
        readonly details?: Record<string, unknown>
    ) {
        super(message)
    }
}

/** A person writes the memo; whether an AI may is on hold (the person, 2026-10-27). Only this app passes a memo on. */
function memoNotWritable(): ControlApiError {
    return new ControlApiError(403, 'memo_not_writable', "The Control API does not write memos. Only the app on another Mac saves the memo of a session it shows.")
}

function isMemoRoute(path: string): boolean {
    try {
        return /^\/v1\/sessions\/[^/]+\/memo\/?$/i.test(decodeURIComponent(path.split('?')[0]))
    } catch {
        return true
    }
}

function needsNoticeReply(method: string, path: string, body?: Buffer): boolean {
    if (!body || (method !== 'POST' && method !== 'PATCH') || !/^\/v1\/notices(?:\/[^/]+)?\/?$/.test(path.split('?')[0])) return false
    try {
        return JSON.parse(body.toString('utf8'))?.requestReply !== undefined
    } catch {
        return false
    }
}

function checklistFeatures(method: string, path: string, body?: Buffer): Array<[string, string]> {
    const [route, query] = path.split('?')
    const required: Array<[string, string]> = []
    if (method === 'GET' && /^\/v1\/checklists\/?$/.test(route) && new URLSearchParams(query).has('tag')) {
        required.push([CHECKLIST_TAGS_FEATURE, CHECKLIST_TAGS_UNSUPPORTED])
    }
    if (method === 'POST' && body && /^\/v1\/checklists(?:\/[^/]+){0,3}\/?$/.test(route)) {
        try {
            const patch = JSON.parse(body.toString('utf8'))
            if (carriesItemDue(route, patch)) required.push([CHECKLIST_ITEM_DUE_FEATURE, CHECKLIST_ITEM_DUE_UNSUPPORTED])
            if (patch?.tags !== undefined) required.push([CHECKLIST_TAGS_FEATURE, CHECKLIST_TAGS_UNSUPPORTED])
            if (patch?.starred !== undefined) required.push([CHECKLIST_STAR_FEATURE, CHECKLIST_STAR_UNSUPPORTED])
        } catch {
            throw new ControlApiError(400, 'bad_request', 'Expected a JSON checklist.')
        }
    }
    return required
}

function disconnected(details?: { written: boolean }): ControlApiError {
    return new ControlApiError(409, 'disconnected', 'The session is no longer AI controlled.', details)
}

/** The program in front, or the shell that is, or «cannot tell». */
type InFront = string | { shellSince: number } | null

const AGENT_UNASKABLE = 'Typed without knowing that an agent is in front: that session\'s Mac has no tmux to ask, or did not say.'
/** A login profile can take seconds; a caller that is refused without an answer waits longer than a person's message does. */
const KNOWN_WITHIN_MS = 10_000
/** A caller gives a request up after 30 seconds (clim, another Mac's app): asked by then, there is time left to type and to see it taken. */
const ASKED_BY_MS = 20_000

function inputStopped(code: string, message: string, written: boolean): ControlApiError {
    return new ControlApiError(409, code, written ? `${message} Part of it was already typed; read the screen before sending again.` : message, { written })
}

const LOST_AGENT_NOTE = 'A new shell runs here. The agent that was in this session was not opened again: start it in this shell. Until it is in front, text is refused (no_foreground) unless it starts an agent or force is true.'
const RUNS_MORE_THAN_ITS_LAST_COMMAND = /[\r\n`|<>()]|(?<!&)&(?!&)/
const SAME_SHELL_NOTE = 'The shell of this session was still running and is connected again. Nothing was typed.'

/** Under output that never pauses the program was asked about a moment ago: the screen has the last word. */
const LOOKS_BEFORE_WRITE = 5

const screenBehind = (written: boolean): ControlApiError =>
    inputStopped(SCREEN_BEHIND_CODE, `This app's copy of the screen has not caught up with the terminal, so ${written ? 'nothing more' : 'nothing'} was typed. Look at the terminal itself and go on there.`, written)

const submissionUnknown = (message = "The text was typed and Enter pressed, but this app's copy of the screen stopped following the terminal, so whether it went in is not known. Look at the terminal itself."): ControlApiError =>
    inputStopped(OUTCOME_UNKNOWN_CODE, message, true)

type OpenCodeAtEnter = { at: number; undo: boolean }

/** The Mac the session runs on was not heard behind the Enter: the text may be in, or go in once that Mac is back. */
class HostUnheardError extends ControlApiError {
    constructor() {
        super(409, OUTCOME_UNKNOWN_CODE, 'The text was typed and Enter pressed, but the terminal host did not answer, so whether it went in is not known. It may still go in, and the screen here may be from before it: do not send it again. If that Mac is back and the text is still in the input box, press Enter only.', { written: true })
    }
}

const windowOpen = (): ControlApiError =>
    new ControlApiError(409, 'awaiting_input', `${OPENCODE_WINDOW_OPEN} To answer the window itself, send keys.`, { written: false, windowOpen: true })
const terminalUsed = (): ControlApiError =>
    new ControlApiError(409, 'input_busy', 'Someone used the terminal while this was being sent, so nothing was typed. Send it again.', { written: false, terminalUsed: true })

function requireOpenCodeBody(text: string): void {
    if (emptyOpenCodeShell(text)) throw new ControlApiError(400, 'bad_request', EMPTY_SHELL_MESSAGE, { written: false })
}

function pasteText(text: string, agent?: string): string {
    // An empty paste can ask the receiving CLI to read the system clipboard.
    if (!text) return ''
    // Claude and Codex receive nonempty whitespace inside paste markers as before.
    if (agent === 'opencode' && !text.trim()) {
        if (/^ *$/.test(text)) return text
        throw inputBusy('Cannot paste blank input containing control characters.')
    }
    return `\x1b[200~${text}\x1b[201~`
}

function checkOpencodeRetry(box: ReturnType<TerminalMirror['opencodeInput']>, text: string): void {
    // Enter can pick a slash command or finish a mention, even when the draft still starts with the same words.
    if (!box || !holdsOnly(box, text) || text.trimStart().startsWith('/') || /@\S*$/.test(text.trimEnd())) {
        throw submissionUnknown('Could not confirm submission after Enter. Check the input box.')
    }
}

function stoppedByRelease(written: boolean): ControlApiError {
    return inputStopped('disconnected', 'The session was released or closed after this input was received, or its terminal was replaced by a new one, so the input stopped.', written)
}

export interface ApiFolderRef {
    id: string
    name: string
}

export interface ApiWorkspace {
    id: string
    name: string
    path: string
    kind: 'home' | 'playground' | 'worktree' | 'folder'
    branchName?: string
    sessionCount: number
    aiSessionCount: number
    folder: ApiFolderRef | null
    registeredBy: 'ai' | 'user'
    registeredByClient: string
    ephemeral: boolean
}

export interface ApiTemplate {
    id: string
    name: string
    command: string
    description: string
}

export interface ApiSession {
    id: string
    createdAt: string | null
    terminalStarted: boolean | null
    pinned: boolean
    name: string
    workspaceId: string
    workspaceName: string
    cwd: string
    command: string | null
    state: SessionState
    agentGone?: true // On a busy row: the agent program is gone from the terminal. Its work may go on (Codex's shared server, a command it started). No close, wait or event looks at it.
    /** `state` is `exited` because the terminal host stopped, not the program: Enter alone starts a new shell; with `remote`, only Enter in its terminal. */
    hostLost: boolean
    awaitingInput: boolean
    aiControlled: boolean
    controlledBy: string
    connectedAt: string
    screenPartial: boolean
    memo: string
    openedBy: string | null
    sessionFolder: { id: string; name: string } | null
    /** `runsIn`: `cli-manager` — in that host's CLI Manager (its terminal daemon, decision 0024); `tmux` otherwise (0018). */
    remote: { host: string; cwd: string | null; hostId: string | null; claudeAccount: ApiRemoteClaudeAccount | null; runsIn: 'tmux' | 'cli-manager'; connection: RemoteConnectionState | null; reason?: SshFailure; error?: string; commit?: string; excluded?: string[]; logPath?: string; exitCode?: number } | null
    memoPages: string[]
    role: SessionWorkRole | null
    tags: string[]
    /** The bot this session is (decision 0027), or null. */
    bot: string | null
}

export interface ApiSessionFolder {
    id: string
    name: string
    /** ISO time. */
    createdAt: string
    sessions: Array<{ id: string; name: string; workspaceName: string }>
}

export interface ApiRelation {
    sessionId: string
    name: string
    workspaceName: string
    kind: 'opened' | 'connected' | 'manual'
    direction: 'outgoing' | 'incoming'
    /** ISO time the pair was recorded. */
    at: string
}

export interface ApiOutput {
    session: ApiSession
    mode: 'screen' | 'tail'
    cols: number | null
    rows: number | null
    lines: string[]
    suggestion: string | null
}

export interface ApiLoop {
    id: string
    name: string
    cwd: string
    running: boolean
    status: string | null
    loopCount: number
    /** ISO time of the last counted iteration, null when none */
    lastLoopAt: string | null
    /** Why its last start did not go all the way, null when it did. */
    problem: string | null
}

export interface ApiUsageWindow {
    usedPercent: number
    resetsAt: string | null
}

export interface ApiUsage {
    claude: { fiveHour?: ApiUsageWindow; sevenDay?: ApiUsageWindow; updatedAt: string } | null
    codex: { weekly?: ApiUsageWindow; updatedAt: string } | null
    updatedAt: string | null
}

export interface ApiPlugin {
    id: string
    name: string
    version: string
    description: string
    source: PluginSource
    enabled: boolean
    state: PluginState
    reason: string | null
    panel: { title: string } | null
    mentions: { title: string; trigger: string } | null
    network: string[]
    logCount: number
    /** panel feedback: on for this plugin, and how many are not done yet */
    feedback: { enabled: boolean; open: number }
}

/** POST /v1/plugins/install: the person's approval dialog is open for this plugin. */
export interface ApiPluginInstallRequest {
    status: 'awaiting_approval'
    id: string
    name: string
    version: string
    kind: 'install' | 'update'
    source: PluginSource
    warnings: string[]
}

export interface ApiPluginsList {
    enabled: boolean
    plugins: ApiPlugin[]
}

export interface ApiPluginLog {
    id: string
    name: string
    state: PluginState
    reason: string | null
    total: number
    lines: string[]
}

/** One piece of panel feedback (`GET /v1/plugins/:id/feedback`): the person's words and the spot's text masked, times ISO. */
export interface ApiPluginFeedback {
    id: string
    status: PluginFeedbackStatus
    text: string
    target: { selector: string; text: string }
    /** the spot's picture on this Mac, or null */
    capturePath: string | null
    log: string[]
    version: { version: string; source: PluginSource }
    createdAt: string
    updatedAt: string
    working: { by: string; at: string } | null
    done: { by: string; note: string; at: string } | null
}

export interface ApiPluginFeedbackList {
    id: string
    name: string
    enabled: boolean
    total: number
    items: ApiPluginFeedback[]
}

export interface ControlApiPlugins {
    overview(): Promise<PluginsOverview>
    statusById(id: string): Promise<PluginStatus | null>
    feedbackList(id: string): Promise<PluginFeedbackList | null>
    feedbackCapturePath(id: string, feedbackId: string): string | null
    markFeedbackWorking(id: string, feedbackId: string, by: string): PluginFeedbackItem
    markFeedbackDone(id: string, feedbackId: string, by: string, note: unknown): PluginFeedbackItem
    restart(id: string): Promise<PluginActionResult>
    setEnabled(id: string, enabled: boolean): Promise<PluginActionResult>
    requestInstall(source: { folder?: unknown; repo?: unknown }): Promise<PluginInstallRequestResult>
}

const iso = (ms: number): string => new Date(ms).toISOString()

const maskWords = (text: string): string => maskSecretLines(text.split('\n'), { joinLines: false }).lines.join('\n')

export const TURNS_DEFAULT_LIMIT = 20
export const TURNS_MAX_LIMIT = 200

export interface ApiTurns {
    start?: number
    session: ApiSession
    agent: 'claude' | 'codex' | 'agy' | 'opencode'
    /** the agent's own conversation id (the session's stored `cliSessionId`) */
    conversationId: string
    /** turns the conversation holds in all, not only the ones returned */
    total: number
    /** the file was too big to read whole: the first turns are missing */
    truncated: boolean
    /** the agent's screen shows a turn in progress */
    working: boolean
    turns: ConversationTurn[]
}

export interface ApiWaitResult extends ApiOutput {
    timedOut: boolean
    waitedMs: number
    sleptMs: number
}

export interface ListSessionsInput {
    scope?: 'ai' | 'all'
    query?: string
    role?: SessionWorkRole
    tag?: string
}

export interface OpenSessionInput {
    path?: string
    workspaceId?: string
    template?: string
    command?: string
    name?: string
    focus?: boolean
    prompt?: string
    deferNotices?: boolean
    refuseDraft?: boolean
    folder?: string
    sessionFolder?: string
    ephemeral?: boolean
    hidden?: boolean
    role?: unknown
    tags?: unknown
    host?: string
    remoteCwd?: string
    sendCode?: boolean
    signal?: AbortSignal
    client: string
    caller?: string
    /** Internal (never from the API): the session takes this id — another Mac's pty in this Mac's daemon (decision 0024). */
    fixedId?: string
    /** Internal: the memo its conversation was closed with, read as the session is stored. */
    readMemo?: () => Pick<ClosedMemo, 'pages' | 'starred' | 'editedAt'> | undefined
    pinned?: boolean
    /** Internal: false leaves off the AI mark (the app itself opened it, not an AI). */
    aiMark?: boolean
    /** Internal: the person opens it: a folder registered for it is theirs, at the top level, not the API's to clean up. */
    byPerson?: true
    /** Internal: `focus` is the person's own press, though the session is not theirs (a scheduled run opened again). */
    focusByPerson?: true
    /** Internal: the session whose chat the person opened it from: drawn under it, but not that session's to close. */
    openedFrom?: string
    /** Internal: another Mac opened it (decision 0024). */
    fromOtherMac?: TerminalSession['fromOtherMac']
    /** Internal: another Mac's own session, shown from its daemon (decision 0024, slice 3b). Not with `host`. */
    hostSession?: RemoteTarget
    /** Internal (BotService): the session is this bot's (TerminalSession.bot). */
    bot?: string
    /** Internal (BotService): a new conversation opened with nothing typed — TerminalSession.botPreamble. */
    botPreamble?: boolean
    /** Internal (BotService): the first prompt goes by SendInputInput's refuseDraft and stillWanted. */
    promptGuard?: Pick<SendInputInput, 'refuseDraft' | 'stillWanted' | 'requireForeground' | 'personWords'>
}

export interface OpenSessionResult {
    session: ApiSession
    workspace: ApiWorkspace
    createdWorkspace: boolean
    createdFolder: boolean
    terminalStarted: boolean
    promptSent: boolean
    /** Not in yet, and it goes in by itself (a startup question is answered first): the caller must not send it again. */
    promptPending?: true
    /** Typed, but not seen to go in: sending it again could say it twice. */
    promptTyped?: true
    note?: string
    /** What kept the first message from being sent: any refusal with promptGuard or refuseDraft; without, a release, a terminal that did not take it or an agent started again (`written`: part of it was typed). The session stays open. */
    promptRefused?: { status: number; code: string; message: string; written?: boolean }
}

/** `at`: `performance.now()`. `conversation`: the session's `cliSessionId` then. `opening`: its agent was not up yet, and the app's own start command still to be typed. */
export interface Received { at: number; conversation?: string; opening?: boolean }

export interface SendInputInput {
    text?: string
    submit?: boolean
    keys?: string[]
    force?: boolean
    controlledOnly?: true
    client?: string
    caller?: string
    /** Refuse text with 409 input_busy while the input box holds a draft, unless forced. */
    refuseDraft?: boolean
    /** true: only into the bot's own program (webhooks, conditional runs). 'not-shell' (`requireAgent` over REST): into anything but a shell its program left behind. */
    requireForeground?: boolean | 'not-shell'
    /** Internal (bots): asked right before the text is typed; false → 409 superseded and nothing is typed. */
    stillWanted?: () => boolean
    /** A notice's current target or setting, checked only before the first write. */
    allowedBeforeWrite?: () => boolean
    /** Nothing goes into a shell the agent left. `known`: nor where the session's Mac does not say, this time, what is in front. */
    holdFromShell?: 'sure' | 'known'
    /** Internal: with `known`, when the answer is due, however long the input waited before it was asked. */
    askedBy?: number
    /** Internal: with `known`, it was typed without an answer. */
    onUnaskable?: () => void
    /** Internal (bots): the person's own words, so the Chat does not show them as sent through the API. */
    personWords?: true
    checkCronTarget?: () => void
    /** Internal (first message or input with a wait): the control generation on receipt. */
    generation?: number
    /** Internal (the Chat): the terminal it is for (TerminalManager.attachedPty) — it goes into no other. */
    pty?: unknown
    /** Internal (the Chat): when it was sent, before the Chat's own checks. */
    received?: Received
    /**
     * Internal (bot sessions): the text may carry the bot preamble. Decided in the session's typing lane: when the
     * session still owes it (TerminalSession.botPreamble) the preamble goes in front and the mark is taken; a refusal
     * or an unsubmitted message gives it back. Whoever types first into a new bot conversation carries it.
     */
    botPreamble?: boolean
    /** Internal (bot sessions): typed instead of `text` when no preamble goes — a thread's first message with its brief. */
    otherwise?: string
    /** Internal (finished sessions, decision 0037): the app's own line, so nobody stepped into the work (closeOwnedWork). */
    appLine?: boolean
    /** Internal: a notice must yield to any keystroke since delivery began, even one not drawn yet. */
    noticeSince?: number
    noticeDraft?: NoticeDraft
    /** Internal: the longest this input waits for an agent the app is opening again after a restart. */
    reopenWaitMs?: number
    /** Internal (`/input`, `send_input`): someone asked for these very keys, so Enter alone may start a new shell where the terminal host took the old one down. */
    mayStartShell?: true
}

export interface WaitInput {
    timeoutMs?: number
    quietMs?: number
    lines?: number
    signal?: AbortSignal
    client?: string
    caller?: string
}

export interface NotifyInboxInput {
    kind?: unknown
    text?: unknown
    url?: unknown
    sessionId?: string
    client: string
    caller?: string
}

/** A session notice as the API reads it (decision 0025): times as ISO strings, the line typed into sessions. */
export interface ApiNotice extends Omit<NoticeView, 'createdAt' | 'updatedAt' | 'releasedAt' | 'sessions'> {
    line: string
    createdAt: string
    updatedAt: string
    releasedAt: string | null
    sessions: ApiNoticeSession[]
}

export interface ApiNoticeSession extends Omit<NoticeSessionView, 'at' | 'sentAt' | 'readAt' | 'release'> {
    at: string | null
    sentAt: string | null
    readAt: string | null
    release: { state: 'sent' | 'left' | 'unknown' | 'pending'; at: string; reason?: string } | null
}

export interface ApiInboxRequest extends Omit<InboxRequest, 'at' | 'createdAt' | 'readAt'> {
    sessionName: string
    workspaceName: string
    read: boolean
    at: string
    createdAt: string
    readAt: string | null
}

export interface ApiChecklistItem {
    id: string
    n: number
    text: string
    done: boolean
    doneAt: string | null
    /** planned · working · waiting · needs_you · done · canceled */
    status: ItemState
    assignee:
        | { kind: 'bot'; name: string }
        | { kind: 'session'; id: string; name: string | null; closed: boolean }
        | null
    doneMeans: string | null
    wait: string | null
    /** Local `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`. */
    due: string | null
    /** Open, and its deadline has passed on this Mac's clock. */
    overdue: boolean
    /** `readAt`: when the person marked it read, null while unread. An older app does not say. */
    ask: { id: string | null; text: string; replies: string[]; at: string; by: string | null; byName: string | null; readAt: string | null } | null
    answer: { text: string; at: string; client: string; recordedInSession?: true; wake: ApiItemWake | null } | null
    updatedAt: string | null
}

/** What came of telling an item's assignee about its answer (ChecklistAnswerWake, times as ISO). */
export interface ApiItemWake {
    status: 'pending' | 'typed' | 'opened' | 'resumed' | 'failed'
    sessionId: string | null
    note: string | null
    at: string
    resend?: true
}

/** An item in the list across checklists, with the checklist it is on. */
export interface ApiChecklistItemRef extends ApiChecklistItem {
    checklistId: string
    checklistTitle: string
}

export interface ApiChecklist {
    starred: boolean
    tags: string[]
    id: string
    title: string
    workspaceId: string | null
    workspaceName: string | null
    due: string | null
    overdue: boolean
    done: number
    /** Items canceled: closed without being done. */
    canceled: number
    total: number
    complete: boolean
    items: ApiChecklistItem[]
    client: string
    createdBy: string | null
    createdByName: string | null
    createdAt: string
    updatedAt: string
}

export interface ItemEditInput {
    text?: unknown
    done?: unknown
    assignee?: unknown
    status?: unknown
    doneMeans?: unknown
    wait?: unknown
    due?: unknown
    ask?: unknown
}

export interface CreateChecklistInput {
    starred?: unknown
    tags?: unknown
    title?: unknown
    due?: unknown
    project?: unknown
    items?: unknown
    client: string
    caller?: string
}

export function localDateKey(date = new Date()): string {
    const pad = (n: number): string => String(n).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export interface ApiBrowserTab {
    id: string
    url: string
    title: string
    loading: boolean
    openedBy: BrowserOpener
    openedByLabel: string
    /** The session the tab is for (where a pick goes first); any session may use the tab while nobody else is. */
    sessionId: string | null
    sessionName: string | null
    tags: string[]
    /** The tab's name in the tab row (null: the page title is shown). */
    name: string | null
    active: boolean
    /** Who is using it now; others are refused (409 tab_in_use) until it is released or idles. */
    inUse: { by: string; sessionId: string | null; since: string; cdp: boolean } | null
    /** The caller is the one using it. */
    yours: boolean
}

/** `entries`: this Mac's Remote hosts entries for it, as they were. `effects`: what goes, in words. */
export type ApiGroupRemoval = GroupRemovePlan & { entries: ApiRemoteHost[]; effects: string[] }

export type SessionRemovalSource = 'window' | 'api' | 'cleanup' | 'phone'

export interface ControlApiDeps {
    /** The in-app Browser (decision 0026); absent in builds without it. */
    browser?: () => BrowserService | null
    /** The System Monitor's recording (decision 0038). */
    resources?: () => ResourceHistory | null
    resolveAlias?: (name: string) => string | undefined
    /** Resolves once the person's shell aliases are read (`cldy` → claude), so a new session's view is decided on them. */
    aliasesReady?: () => Promise<void>
    /** Since the app started, the session's resume or start command has not been typed yet. */
    reopenPending?: (sessionId: string) => boolean
    reopenMs?: number
    /** Decision 0030 slice 5: another Mac's catalog exchange — what changed here since its `since`, and its own push taken. */
    hostCatalogExchange?: (body: unknown) => unknown
    agentsRun?: (sessionId: string) => boolean
    store: ControlApiStore
    terminals: TerminalManager
    mirror: TerminalMirror
    broadcast: (channel: string, payload: unknown) => void
    hookStatus: (terminalId: string) => AgentStatusUpdate | null
    relations: SessionRelations
    sessionFolders: SessionFolders
    inbox: InboxStore
    checklists: ChecklistStore
    /** Session notices (decision 0025): the store, and every session as a notice target sees it. */
    notices?: NoticeStore
    /** Text hooks (decision 0040). */
    textHooks?: TextHooks
    pluginInstalls?: (body: Record<string, unknown>, client: string, forwarded: boolean) => Promise<unknown>
    hookCopies?: (body: Record<string, unknown>, client: string, forwarded: boolean) => Promise<unknown>
    changeTextHook?: (request: HookRequest, who: TextHookWho) => Promise<TextHookResult>
    noticeSessions?: () => NoticeSessionInfo[]
    /** The other Macs a notice can go to (decision 0034). */
    noticeMacs?: () => NoticeMac[]
    /** Someone reads the list of notices: the other Macs' session rows are asked again. */
    noticesLookedAt?: () => void
    /** Where a checklist that is not on this Mac is (decision 0034 slice 4). */
    checklistElsewhere?: (ref: string) => ChecklistElsewhere
    /** The id of the Mac a session runs on: this one's without `remote`, none for a Mac that never said its id here. */
    macRunning?: (remote?: RemoteTarget) => string | undefined
    readOwner?: (macId: string, path: string) => Promise<OwnerCallResult>
    /** Asks the Mac that owns something to change it, once. */
    askOwner?: (macId: string, request: OwnerRequest) => Promise<OwnerCallResult>
    conversations?: () => AgentConversations
    onSessionForgotten?: (sessionId: string, handTo: string | undefined, source: SessionRemovalSource) => void
    /** The sessions whose result it waits for (decision 0037), and those of them whose agent certainly ended before it. */
    delegatedTo?: (sessionId: string) => string[]
    delegatedToEnded?: (sessionId: string) => Promise<string[]>
    /** Its Chat box in the main window holds something not sent. */
    hasChatDraft?: (sessionId: string) => boolean
    chatMessagesLeft?: (sessionId: string) => number
    /** A session of the workspace was ended and still waits for Undo (decision 0036): its ephemeral workspace stays. */
    holdsWorkspace?: (workspaceId: string) => boolean
    checkingHome?: () => boolean
    onWorkspaceRemoving?: (workspaceId: string) => void
    /** The memo kept from when a session of this id was closed: it opens with it. */
    closedMemos?: Pick<ClosedMemos, 'of' | 'remove'>
    memoStarred?: (sessionId: string, stars: MemoStars) => void
    watchCodexStart?: (sessionId: string, baseCommand: string) => void
    forkConversation?: (sessionId: string, request: ChatForkRequest, aiClient: string) => Promise<ChatForkResult>
    noteSessionRead?: (sessionId: string, caller?: string) => void
    lastTurnError?: (sessionId: string, notBefore?: number) => string | null
    noteApiInput?: (sessionId: string, text: string, origin: { caller?: string; client?: string }, at: number) => void
    hasOtherApiInput?: (sessionId: string, caller: string) => boolean
    apiInputs?: (sessionId: string) => readonly ApiInputEntry[]
    receiveApiInput?: (sessionId: string, entry: ApiInputEntry) => void
    remoteInputRefusal?: (sessionId: string, remote?: RemoteTarget) => string | null
    /** Asks a remote session's Mac whether its shell is alone in front; null: it cannot tell. */
    remoteForegroundReader?: (sessionId: string, withinMs: number) => Promise<ForegroundReader | null>
    sendRemoteCode?: (cwd: string, target: RemoteTarget, signal?: AbortSignal) => Promise<RemoteTarget>
    remoteConnection?: (sessionId: string) => RemoteConnectionInfo | undefined
    remoteHosts?: () => RemoteHost[]
    remoteHostStore?: {
        add(input: RemoteHostInput, now?: number, addedBy?: 'api'): RemoteHostResult
        update(id: string, input: RemoteHostInput): RemoteHostResult
        remove(id: string): boolean
    }
    /** The person's group of Macs (decision 0035): the window and callers on this Mac change it. */
    macGroup?: {
        info(): GroupInfo
        holds(hostId: string): boolean
        takesFrom(macId: string): boolean
        view(): MacGroupView
        /** Without a login to be made. */
        join(macIds: readonly string[]): Promise<JoinAnswer>
        removePlan(macId: string): GroupRemovePlan | null
        remove(macId: string): GroupAnswer
    }
    checkRemoteHost?: (destination: string) => Promise<RemoteHostCheckResult>
    /** CLI Manager's Control API on another Mac, over ssh to its destination; `label` is the entry's name. */
    remoteApi?: (destination: string, label: string, request: RemoteApiRequest) => Promise<RemoteApiResponse>
    /** Whose size a session has when two Macs show it (decision 0024). */
    sizes?: () => SizeHandover
    /** This Mac's «Sessions from other Macs» switch (decision 0024). */
    sessionsFromOtherMacs?: { get(): { enabled: boolean }; set(enabled: boolean): { enabled: boolean } }
    closedHere?: { list(): ClosedHereSession[]; restore(id: string): Promise<ClosedHereResult> }
    /** Settings › Agents «Claude account on this Mac» (decision 0021): a name, never a token. */
    localClaudeAccount?: { view(): LocalClaudeAccountView; set(input: unknown): { ok: true; view: LocalClaudeAccountView } | { ok: false } }
    remoteClaudeAccount?: (choice: RemoteHostClaudeAccount | undefined) => Promise<RemoteClaudeAccount | undefined>
    /** The saved UserSettings and the same apply step as Settings › Save (rule 2026-12-16). */
    settings?: { get(): UserSettings | undefined; commit(next: UserSettings, changed: (keyof UserSettings)[], previous: Partial<UserSettings>): void }
    quickReplySource?: () => QuickReplySource
    loopLauncher?: () => LoopLauncher
    loops?: () => LoopState
    usage?: () => UsageSnapshot
    conversationSnapshot?: (sessionId: string, limit: number, before?: number) => Promise<ConversationSnapshot>
    plugins?: () => ControlApiPlugins | null
    botWebhooks?: () => BotWebhooks
    /** Bots (decision 0027): their homes, the bot mark on sessions and the one way to wake one. */
    bots?: () => BotService | null
    /** The notes here of the bots on the group's other Macs (decision 0041). */
    botCopies?: () => readonly KeptBotCopy[]
    /** A bot session's conversation already holds the person's words (ConversationService.holdsPersonWords). */
    botConversationStarted?: (sessionId: string) => boolean
    /** An agent the session runs before its conversation is stored: a Codex awaiting its first message (index.ts). */
    pendingAgent?: (sessionId: string) => string | undefined
    /** An agent's start as it tells it itself, and the first prompt given with the start command (decision 0033). */
    starts?: AgentStarts
}

export interface ForkSessionInput {
    scope?: unknown
    message?: string
    quote?: boolean
    turnIndex?: number
    client: string
    caller?: string
}

export interface ForkSessionResult {
    session: ApiSession
    scope: 'whole' | 'excerpt'
    messageSent: boolean
    /** Not in yet, and it goes in by itself: do not send it again. */
    messagePending?: true
    note?: string
}

const FORK_REFUSALS: Record<string, number> = { unknown_session: 404, no_conversation: 409, turn_changed: 409, too_large: 413, revoked: 401, failed: 500 }

export const CONTROL_API_SESSION_CHANNEL = 'control-api-session'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function canonicalPath(p: string): string {
    const resolved = path.resolve(p)
    try {
        // macOS: /tmp and /var are symlinks into /private. Comparing realpaths
        // keeps the API from registering a second workspace for the same folder.
        return realpathSync(resolved)
    } catch {
        return resolved
    }
}

export interface ControlApiStore {
    get(key: string): unknown
    set(key: string, value: unknown): void
}

const NOTICE_ID = /^[A-Za-z0-9_-]{1,64}$/
const NOTICE_NAME_MAX = 64
const NOTICE_LIST_MAX = REACHED_MAX
const badNotice = (what: string): ControlApiError => new ControlApiError(400, 'bad_request', what)

const NOTICE_REPLY_UNSUPPORTED = 'Update CLI Manager on the other Mac to change whether a notice asks for a reply.'

function noticeReply(value: unknown): boolean {
    if (value !== undefined && typeof value !== 'boolean') throw badNotice('requestReply must be a boolean')
    return value === true
}

function noticeOrigin(value: unknown): NoticeOrigin {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const former = raw.former ?? []
    if (typeof raw.id !== 'string' || !NOTICE_ID.test(raw.id) || typeof raw.name !== 'string' || !raw.name.trim()) throw badNotice('origin { id, name } is required')
    if (!Array.isArray(former) || former.length > 16 || former.some((id) => typeof id !== 'string' || !NOTICE_ID.test(id))) throw badNotice('origin.former must be a list of ids')
    return { id: raw.id, name: raw.name.trim().slice(0, NOTICE_NAME_MAX), former: former as string[] }
}
const FOLDERS_ARE_LOCAL = 'Session folders differ between Macs: a notice for a folder is for this Mac only (macs: "this").'

export class ControlApiService {
    private readonly lastEscapeAt = new Map<string, number>()
    /** When we last wrote an Enter that may have opened another conversation: a `/` text's, or one on its own. */
    private readonly commandAt = new Map<string, number>()
    private readonly typingLanes = new Map<string, Promise<void>>()
    /**
     * What is going into a session right now: a Chat card's answer or keys sent here, where each refuses the other, or
     * words typed into an empty input until they are known to be submitted, which are no draft for the Chat to take.
     */
    readonly typing = new Map<string, 'card' | 'keys' | WordsGoingIn>()
    /** When the last answer on a Chat card had gone in: keys received before that were not meant for what came up after it. */
    readonly cardAnsweredAt = new Map<string, number>()
    private readonly firstPrompts = new Set<string>()
    private readonly separatePrompts = new Map<string, { client: string; caller?: string; until: number }>()
    /** Read with controlGeneration, raised with endControlGeneration; never lowered or dropped, since an id can come back. */
    private readonly controlGenerations = new Map<string, number>()
    /** Bot sessions whose preamble is being typed: the stored mark stays until the message is seen submitted. */
    private readonly preambleClaims = new Set<string>()
    /** First prompts answered `promptPending`, with who opened the session: that caller's same text is not typed, once. */
    private readonly pendingPrompts = new Map<string, { text: string; caller?: string; client?: string; until: number }>()

    /** Sessions the app is opening again after a restart: when their shell came up, then when the agent's command was typed into it. */
    private readonly reopening = new Map<string, { since: number; typed: boolean }>()

    controlGeneration(sessionId: string): number {
        return this.controlGenerations.get(sessionId) ?? 0
    }

    /** A release, a close, a removal and another terminal in the session's place: input received before it is not typed any more. */
    endControlGeneration(sessionId: string): void {
        this.separatePrompts.delete(sessionId)
        this.controlGenerations.set(sessionId, this.controlGeneration(sessionId) + 1)
    }

    /** Asked once a new session's start is over, before what else kept its first message out: a release comes first. */
    private releasedSince(sessionId: string, generation: number): ControlApiError | null {
        return this.controlGeneration(sessionId) === generation ? null : stoppedByRelease(false)
    }

    /** Sessions with input on its way, or with a first prompt the app still has to give. */
    inputUnderway(installing = false): string[] {
        return [...this.typingLanes.keys(), ...[...this.firstPrompts].filter((id) => installing || !this.deps.starts?.agentHasPrompt(id))]
    }

    /** `began` names the session once there is one. */
    private async givingFirstPrompt<T>(work: (began: (sessionId: string) => void) => Promise<T>): Promise<T> {
        let session: string | null = null
        try {
            return await work((sessionId) => this.firstPrompts.add(session = sessionId))
        } finally {
            if (session !== null) this.firstPrompts.delete(session)
        }
    }

    inTypingLane<T>(terminalId: string, work: () => Promise<T>): Promise<T> {
        const previous = this.typingLanes.get(terminalId) ?? Promise.resolve()
        const run = previous.then(work)
        const tail = run.then(() => undefined, () => undefined)
        this.typingLanes.set(terminalId, tail)
        void tail.then(() => {
            if (this.typingLanes.get(terminalId) === tail) this.typingLanes.delete(terminalId)
        })
        return run
    }

    private readonly openedBy = new Map<string, { caller: string; intervened: boolean }>()

    async listAgentConversations(sessionId: string): Promise<AgentConversationList> {
        return this.conversationAction((service) => service.list(sessionId))
    }

    async connectAgentConversation(sessionId: string, input: AgentConversationConnectInput, client?: string, caller?: string): Promise<AgentConversationConnectResult> {
        return this.conversationAction((service) => service.connect(sessionId, input, { beforeWrite: () => { this.markAiControlled(sessionId, client) } }))
    }

    private async conversationAction<T>(action: (service: AgentConversations) => Promise<T>): Promise<T> {
        const service = this.deps.conversations?.()
        if (!service) throw new ControlApiError(503, 'unavailable', 'Conversation connections are unavailable.')
        try { return await action(service) } catch (error) {
            if (error instanceof AgentConversationError) throw new ControlApiError(error.status, error.code, error.message, error.details)
            throw error
        }
    }

    constructor(private readonly deps: ControlApiDeps) {
        deps.terminals.events.on('replaced', (id: string) => {
            this.typing.delete(id)
            this.endControlGeneration(id)
            this.openedBy.delete(id)
            this.withoutTheirAgent.delete(id)
        })
        deps.terminals.events.on('directInput', (id: string) => this.noteWorkInput(id))
        const opening = (id: string, typed: boolean): void => {
            if (deps.reopenPending?.(id)) this.reopening.set(id, { since: Date.now(), typed })
        }
        deps.terminals.events.on('created', (id: string) => {
            opening(id, false)
            // Daemon PTYs subscribe to output and exit only after every created listener returns.
            try {
                const workspaces = this.workspaces()
                for (const workspace of workspaces) {
                    const session = workspace.sessions.find(s => s.id === id)
                    if (!session || session.terminalStarted) continue
                    session.terminalStarted = true
                    deps.store.set('workspaces', workspaces)
                    break
                }
            } catch {
                console.warn('[control-api] Could not save the terminal start.')
            }
        })
        deps.terminals.events.on('startCommandTyped', (id: string) => opening(id, true))
        deps.terminals.events.on('restoreInputFinished', (id: string) => {
            if (this.reopening.get(id)?.typed === false) this.reopening.delete(id)
        })
        deps.terminals.events.on('exited', (id: string) => {
            this.reopening.delete(id)
            this.separatePrompts.delete(id)
            if (!deps.terminals.awaitsNewShell(id)) this.withoutTheirAgent.delete(id)
        })
    }

    noteWorkInput(sessionId: string, caller?: string): void {
        const opened = this.openedBy.get(sessionId)
        if (opened && opened.caller !== caller) opened.intervened = true
    }

    listWorkspaces(query?: string): ApiWorkspace[] {
        const needle = query?.trim().toLowerCase()
        const folders = this.folders()
        return this.workspaces()
            .filter((w) => !needle || w.name.toLowerCase().includes(needle) || w.path.toLowerCase().includes(needle))
            .map((w) => this.describeWorkspace(w, folders))
    }

    listTemplates(): ApiTemplate[] {
        const templates = (this.deps.store.get('customTemplates') as TerminalTemplate[] | undefined) ?? []
        return templates.map((t) => ({ id: t.id, name: t.name, command: t.command, description: t.description ?? '' }))
    }

    listSessions(input: ListSessionsInput = {}): ApiSession[] {
        const needle = input.query?.trim().toLowerCase()
        return this.workspaces()
            .flatMap((workspace) => workspace.sessions.map((session) => ({ workspace, session })))
            .filter(({ session }) => input.scope === 'all' || visibleAiControl(session))
            .filter(({ session }) => matchesSessionLabels(session, { role: input.role, tag: input.tag }))
            .filter(({ workspace, session }) =>
                !needle ||
                session.name.toLowerCase().includes(needle) ||
                workspace.name.toLowerCase().includes(needle) ||
                (session.cwd ?? '').toLowerCase().includes(needle)
            )
            .map(({ workspace, session }) => this.describe(workspace, session))
    }

    getSession(sessionId: string): ApiSession {
        const { workspace, session } = this.requireSession(sessionId)
        return this.describe(workspace, session)
    }

    async markAgentGone(rows: ApiSession[]): Promise<ApiSession[]> {
        const quiet = (row: ApiSession): boolean => row.state === 'busy' && !row.remote && Date.now() - (this.deps.mirror.lastScreenChangeAt(row.id) ?? this.deps.mirror.lastOutputAt(row.id)) >= DEFAULT_QUIET_MS
        const left = rows.some(quiet) ? await this.deps.terminals.shellsLeft(DEFAULT_QUIET_MS) : null
        return rows.map((row) => left?.has(row.id) && quiet(row) ? { ...row, agentGone: true } : row)
    }

    async readOutput(
        sessionId: string,
        options: { lines?: number; mode?: 'screen' | 'tail'; client?: string; caller?: string; controlledOnly?: boolean } = {}
    ): Promise<ApiOutput> {
        const initial = options.controlledOnly ? this.controlled(sessionId) : this.markAiControlled(sessionId, options.client)
        const generation = this.controlGeneration(sessionId)
        await this.deps.mirror.flush(sessionId)
        const { workspace, session } = options.controlledOnly ? this.controlledSince(sessionId, generation) : initial
        this.noteRead(sessionId, options.caller)
        const mode = options.mode ?? 'screen'
        const lines = clampLines(options.lines)
        const size = this.deps.mirror.size(sessionId)
        const screen = mode === 'tail'
            ? this.deps.mirror.tail(sessionId, lines)
            : this.deps.mirror.screen(sessionId).slice(-lines)
        const box = this.deps.mirror.inputBox(sessionId)
        return {
            session: this.describe(workspace, session),
            mode,
            cols: size?.cols ?? null,
            rows: size?.rows ?? null,
            lines: screen,
            suggestion: box && !box.typed && box.suggestion ? box.suggestion : null
        }
    }

    private noteRead(sessionId: string, caller?: string): void {
        try { this.deps.noteSessionRead?.(sessionId, caller) } catch (error) { console.warn('[control-api] could not record session read', error) }
    }

    async readTurns(sessionId: string, options: { limit?: number; before?: number; client?: string; caller?: string; controlledOnly?: boolean } = {}): Promise<ApiTurns> {
        const read = this.deps.conversationSnapshot
        if (!read) throw new ControlApiError(503, 'unavailable', 'Conversation reading is unavailable.')
        const { before } = options
        if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) {
            throw new ControlApiError(400, 'bad_request', 'before must be a positive turn index.')
        }
        const requested = options.limit === undefined ? TURNS_DEFAULT_LIMIT : options.limit
        if (!Number.isInteger(requested) || requested < 1) throw new ControlApiError(400, 'bad_request', 'limit must be a whole number of at least 1.')
        const initial = options.controlledOnly ? this.controlled(sessionId) : this.markAiControlled(sessionId, options.client)
        const generation = this.controlGeneration(sessionId)
        const limit = Math.min(requested, TURNS_MAX_LIMIT)
        const snapshot = await read(sessionId, limit, before)
        const { workspace, session } = options.controlledOnly ? this.controlledSince(sessionId, generation) : initial
        if (snapshot.agent === null || snapshot.unavailable === 'no-conversation') {
            throw new ControlApiError(404, 'no_conversation', 'This session has no agent conversation to read (not a Claude/Codex/agy/opencode session, or none linked yet).')
        }
        if (snapshot.unavailable === 'not-found') {
            throw new ControlApiError(404, 'conversation_not_found', 'The agent has not written its conversation file yet — it appears with the first message.')
        }
        if (snapshot.unavailable === 'read-failed') {
            throw new ControlApiError(500, 'read_failed', 'The conversation file could not be read.')
        }
        if (before !== undefined && before > snapshot.totalTurns) {
            throw new ControlApiError(400, 'bad_request', 'before exceeds the current conversation length.')
        }
        return {
            ...(before !== undefined ? { start: before - snapshot.turns.length } : {}),
            session: this.describe(workspace, session),
            agent: snapshot.agent,
            conversationId: snapshot.conversationId ?? session.remote?.conversation?.id ?? session.cliSessionId ?? '',
            total: snapshot.totalTurns,
            truncated: snapshot.truncated,
            working: snapshot.working,
            turns: snapshot.turns
        }
    }

    listLoops(): { projects: ApiLoop[] } {
        if (!this.deps.loops) throw new ControlApiError(503, 'unavailable', 'Loops are unavailable.')
        const state = this.deps.loops()
        return { projects: state.projects.map((project) => this.describeLoop(project, state)) }
    }

    getLoop(ref: string): ApiLoop {
        return this.describeLoop(this.requireLoop(ref))
    }

    loopRev(ref: string): string {
        return loopRev(this.requireLoop(ref))
    }

    async createLoop(input: { project?: unknown; prompt?: unknown }): Promise<ApiLoop> {
        if (typeof input.project !== 'string' || !input.project.trim()) throw new ControlApiError(400, 'bad_request', 'project is required: a workspace id, name or path.')
        const prompt = this.loopPrompt(input.prompt)
        const workspace = this.requireProject(input.project)
        const made = await this.launching(() => this.launcher().create(workspace.id, prompt))
        return this.getLoop(made.id)
    }

    /** Starts it; `restart` ends what runs in it first. */
    async startLoop(ref: string, input: { prompt?: unknown; restart?: boolean } = {}): Promise<ApiLoop> {
        const prompt = this.loopPrompt(input.prompt)
        const project = this.requireLoop(ref)
        await this.launching(() => this.launcher().launch(project.id, { restart: input.restart, prompt }))
        return this.getLoop(project.id)
    }

    /** Takes it off the Loop tab and ends its terminal. */
    removeLoop(ref: string): void {
        this.launcher().remove(this.requireLoop(ref).id)
    }

    /** The first prompt of a loop just started: waits for its agent, and says what went wrong. */
    typeFirstLoopPrompt(terminalId: string, prompt: string): Promise<string | null> {
        return this.givingFirstPrompt((began) => {
            began(terminalId)
            return this.typeFirstLoopPromptNow(terminalId, prompt)
        })
    }

    private async typeFirstLoopPromptNow(terminalId: string, prompt: string): Promise<string | null> {
        const generation = this.controlGeneration(terminalId)
        if (!(await this.waitForStartup(terminalId, true))) return 'The agent did not finish starting within a minute, so the prompt was not typed.'
        if (this.deps.mirror.showsAwaitingInput(terminalId)) return 'It asks a question first (for example whether to trust this folder), so the prompt was not typed. Answer it in the Loop tab.'
        // something may run behind the shell while Claude did not start: the prompt would be a command
        if ((await this.deps.terminals.foregroundProgram(terminalId)) === null) return 'Claude did not start, so the prompt was not typed. Look at the loop in the Loop tab.'
        const typed = await this.typeIntoLoop(terminalId, prompt, 'claude', undefined, generation)
        return typed === 'submitted' ? null : `About the first prompt: ${LOOP_TYPE_NOTES[typed]}.`
    }

    private loopPrompt(value: unknown): string | undefined {
        if (value === undefined || value === null || value === '') return undefined
        if (typeof value !== 'string') throw new ControlApiError(400, 'bad_request', 'prompt must be text.')
        if (value.length > MAX_TEXT_LENGTH) throw new ControlApiError(413, 'too_large', `prompt is limited to ${MAX_TEXT_LENGTH} characters.`)
        return value
    }

    private launcher(): LoopLauncher {
        const launcher = this.deps.loopLauncher?.()
        if (!launcher) throw new ControlApiError(503, 'unavailable', 'Loops are unavailable.')
        return launcher
    }

    private async launching<T>(launch: () => Promise<T>): Promise<T> {
        try {
            return await launch()
        } catch (error) {
            if (error instanceof LoopLaunchError) throw new ControlApiError(error.code === 'unknown_loop' ? 404 : 409, error.code, error.message)
            throw error
        }
    }

    private requireLoop(ref: string): LoopProject {
        const projects = this.deps.loops?.().projects ?? []
        const byId = projects.find((entry) => entry.id === ref)
        if (byId) return byId
        const needle = ref.trim().toLowerCase()
        const byName = projects.filter((entry) => entry.name.trim().toLowerCase() === needle)
        if (byName.length > 1) throw new ControlApiError(409, 'ambiguous_loop', `More than one loop is named "${ref}". Use its id (list_loops).`)
        if (!byName[0]) throw new ControlApiError(404, 'loop_not_found', `No loop "${ref}".`)
        return byName[0]
    }

    private describeLoop(project: LoopProject, state = this.deps.loops!()): ApiLoop {
        const loop = state.sessions.find((s) => s.loopProjectId === project.id)
        return {
            id: project.id,
            name: project.name,
            cwd: project.path,
            running: !!loop && this.deps.terminals.isAlive(loop.terminalId),
            status: loop?.status ?? null,
            loopCount: loop?.loopCount ?? 0,
            lastLoopAt: loop?.lastLoopAt ? new Date(loop.lastLoopAt).toISOString() : null,
            problem: this.deps.loopLauncher?.().problem(project.id) ?? null
        }
    }

    getUsage(): ApiUsage {
        if (!this.deps.usage) throw new ControlApiError(503, 'unavailable', 'Usage is unavailable.')
        const app = appUsageForPhone(this.deps.usage())
        const claude = app.claude ? { ...app.claude, updatedAt: iso(app.claude.updatedAt) } : null
        const codex = app.codex ? { ...app.codex, updatedAt: iso(app.codex.updatedAt) } : null
        const newest = Math.max(app.claude?.updatedAt ?? 0, app.codex?.updatedAt ?? 0)
        return { claude, codex, updatedAt: newest > 0 ? iso(newest) : null }
    }

    async listPlugins(): Promise<ApiPluginsList> {
        const manager = this.deps.plugins?.()
        if (!manager) throw new ControlApiError(503, 'unavailable', 'Plugins are unavailable.')
        const overview = await manager.overview()
        return {
            enabled: overview.enabled,
            plugins: overview.plugins.map(({ log, ...rest }) => ({ ...rest, logCount: log.length }))
        }
    }

    async getPluginLog(id: string, options: { lines?: number } = {}): Promise<ApiPluginLog> {
        const manager = this.deps.plugins?.()
        if (!manager) throw new ControlApiError(503, 'unavailable', 'Plugins are unavailable.')
        if (options.lines !== undefined && (!Number.isInteger(options.lines) || options.lines < 1)) {
            throw new ControlApiError(400, 'bad_request', 'lines must be a whole number of at least 1.')
        }
        const status = await manager.statusById(id)
        if (!status) throw new ControlApiError(404, 'plugin_not_found', `No plugin "${id}".`)
        const masked = maskSecretLines(status.log, { joinLines: false }).lines
        const limit = options.lines === undefined ? PLUGIN_LOG_LINES : Math.min(options.lines, PLUGIN_LOG_LINES)
        return {
            id: status.id,
            name: status.name,
            state: status.state,
            reason: status.reason,
            total: masked.length,
            lines: masked.slice(-limit)
        }
    }

    private browserService(): BrowserService {
        const browser = this.deps.browser?.()
        if (!browser) throw new ControlApiError(503, 'browser_unavailable', 'The Browser tab is not available in this build.')
        return browser
    }

    private async browserCall<T>(work: (browser: BrowserService) => T | Promise<T>): Promise<T> {
        const browser = this.browserService()
        try {
            return await work(browser)
        } catch (error) {
            if (error instanceof BrowserError) throw new ControlApiError(error.status, error.code, error.message)
            throw error
        }
    }

    private browserHolder(browser: BrowserService, caller: string | undefined, client: string): BrowserHolder {
        if (caller && this.findSession(caller)) return { key: `session:${caller}`, label: browser.sessionLabel(caller), sessionId: caller }
        return { key: `api:${client}`, label: client, sessionId: null }
    }

    private describeBrowserTab(browser: BrowserService, tab: BrowserTab, activeId: string | null, holder: BrowserHolder): ApiBrowserTab {
        return {
            id: tab.id,
            url: tab.url,
            title: tab.title,
            loading: tab.loading,
            openedBy: tab.openedBy,
            openedByLabel: openerLabel(tab.openedBy),
            sessionId: tab.sessionId,
            sessionName: tab.sessionId ? browser.sessionLabel(tab.sessionId) : null,
            tags: [...tab.tags],
            name: tab.name,
            active: tab.id === activeId,
            inUse: tab.inUse ? { by: tab.inUse.label, sessionId: tab.inUse.sessionId, since: new Date(tab.inUse.since).toISOString(), cdp: tab.inUse.cdp } : null,
            yours: tab.inUse?.key === holder.key
        }
    }

    listBrowserTabs(caller: string | undefined, client = 'api'): Promise<{ tabs: ApiBrowserTab[]; activeId: string | null }> {
        return this.browserCall((browser) => {
            const holder = this.browserHolder(browser, caller, client)
            const state = browser.agentState()
            return { tabs: state.tabs.map((tab) => this.describeBrowserTab(browser, tab, state.activeId, holder)), activeId: state.activeId }
        })
    }

    openBrowserTab(input: { url: unknown; tags?: unknown; name?: unknown; activate?: unknown; client: string; caller?: string }): Promise<ApiBrowserTab> {
        return this.browserCall((browser) => {
            if (typeof input.url !== 'string') throw new ControlApiError(400, 'bad_request', 'url is required.')
            const holder = this.browserHolder(browser, input.caller, input.client)
            const opener: BrowserOpener = holder.sessionId
                ? { kind: 'session', sessionId: holder.sessionId, name: holder.label }
                : { kind: 'api', client: input.client }
            if (input.name !== undefined && typeof input.name !== 'string') throw new ControlApiError(400, 'bad_request', 'name must be a string.')
            const tab = browser.open({ url: input.url, opener, tags: input.tags, name: input.name, activate: input.activate === true })
            browser.claim(tab.id, holder)
            return this.describeBrowserTab(browser, tab, browser.agentState().activeId, holder)
        })
    }

    browserTabAction(
        id: string,
        action: { kind: 'navigate'; url: unknown } | { kind: 'click'; ref: unknown } | { kind: 'fill'; ref: unknown; text: unknown } | { kind: 'press'; key: unknown } | { kind: 'close' } | { kind: 'tags'; tags: unknown } | { kind: 'name'; name: unknown } | { kind: 'release' },
        caller: string | undefined,
        client = 'api'
    ): Promise<ApiBrowserTab> {
        return this.browserCall(async (browser) => {
            const holder = this.browserHolder(browser, caller, client)
            browser.agentTab(id)
            const text = (value: unknown, name: string): string => {
                if (typeof value !== 'string') throw new ControlApiError(400, 'bad_request', `${name} is required.`)
                return value
            }
            if (action.kind === 'tags') {
                browser.claim(id, holder)
                browser.setTags(id, action.tags)
            } else if (action.kind === 'name') {
                if (typeof action.name !== 'string') throw new ControlApiError(400, 'bad_request', 'name is required (an empty string clears it).')
                browser.claim(id, holder)
                browser.rename(id, action.name)
            } else if (action.kind === 'release') browser.release(id, holder.key)
            else if (action.kind === 'navigate') return this.describeBrowserTab(browser, await browser.navigate(id, text(action.url, 'url'), holder), browser.agentState().activeId, holder)
            else if (action.kind === 'click') await browser.click(id, text(action.ref, 'ref'), holder)
            else if (action.kind === 'fill') await browser.fill(id, text(action.ref, 'ref'), text(action.text, 'text'), holder)
            else if (action.kind === 'press') await browser.press(id, text(action.key, 'key'), holder)
            else {
                browser.claim(id, holder)
                const tab = this.describeBrowserTab(browser, browser.tab(id), browser.agentState().activeId, holder)
                browser.close(id)
                return tab
            }
            return this.describeBrowserTab(browser, browser.tab(id), browser.agentState().activeId, holder)
        })
    }

    browserSnapshot(id: string, caller: string | undefined, client = 'api'): Promise<unknown> {
        return this.browserCall(async (browser) => {
            const holder = this.browserHolder(browser, caller, client)
            const { tab, ...snapshot } = await browser.snapshot(id, holder)
            return { tab: this.describeBrowserTab(browser, tab, browser.agentState().activeId, holder), ...snapshot }
        })
    }

    browserScreenshot(id: string, caller: string | undefined, client = 'api'): Promise<unknown> {
        return this.browserCall(async (browser) => {
            const holder = this.browserHolder(browser, caller, client)
            const { tab, ...shot } = await browser.screenshot(id, holder)
            return { tab: this.describeBrowserTab(browser, tab, browser.agentState().activeId, holder), ...shot }
        })
    }

    /** Orca's way in: the tab's own CDP endpoint, for agent-browser (`AGENT_BROWSER_CDP`) or Playwright `connectOverCDP`. */
    browserCdp(id: string, caller: string | undefined, client = 'api'): Promise<{ tab: ApiBrowserTab; endpoint: string; httpEndpoint: string }> {
        return this.browserCall(async (browser) => {
            const holder = this.browserHolder(browser, caller, client)
            const { tab, endpoint, httpEndpoint } = await browser.cdp(id, holder)
            return { tab: this.describeBrowserTab(browser, tab, browser.agentState().activeId, holder), endpoint, httpEndpoint }
        })
    }

    async listPluginFeedback(id: string, options: { open?: boolean } = {}): Promise<ApiPluginFeedbackList> {
        const manager = this.pluginManager()
        const status = await manager.statusById(id)
        const list = status ? await manager.feedbackList(id) : null
        if (!status || !list) throw new ControlApiError(404, 'plugin_not_found', `No plugin "${id}".`)
        const items = list.items.filter((item) => !options.open || item.status !== 'done').map((item) => this.describeFeedback(manager, item))
        return { id: status.id, name: status.name, enabled: list.enabled, total: items.length, items }
    }

    async markPluginFeedbackWorking(id: string, feedbackId: string, client: string, caller?: string): Promise<ApiPluginFeedback> {
        return this.changePluginFeedback(id, (manager) => manager.markFeedbackWorking(id, feedbackId, this.feedbackSigner(client, caller)))
    }

    async markPluginFeedbackDone(id: string, feedbackId: string, note: unknown, client: string, caller?: string): Promise<ApiPluginFeedback> {
        return this.changePluginFeedback(id, (manager) => manager.markFeedbackDone(id, feedbackId, this.feedbackSigner(client, caller), note))
    }

    /** Opens the person's install dialog for a folder or a GitHub repository; nothing is installed until they approve. */
    async requestPluginInstall(body: Record<string, unknown>): Promise<ApiPluginInstallRequest> {
        if (Object.keys(body).some(key => key !== 'folder' && key !== 'repo')) {
            throw new ControlApiError(400, 'install_source_only', 'Give only folder or repo. Choose Macs in the install dialog.')
        }
        const manager = this.pluginManager()
        const answer = await manager.requestInstall({ folder: body.folder, repo: body.repo })
        if (answer.status === 'refused') throw new ControlApiError(400, 'install_refused', answer.message)
        if (answer.status === 'no_window') throw new ControlApiError(409, 'no_window', answer.message)
        const { manifest, kind, source, warnings } = answer.preview
        return { status: 'awaiting_approval', id: manifest.id, name: manifest.name, version: manifest.version, kind, source, warnings }
    }

    /** Stops and starts an installed plugin again (a folder plugin picks up its edits). */
    async restartPlugin(id: string): Promise<ApiPlugin> {
        return this.changePlugin(id, (manager) => manager.restart(id))
    }

    async setPluginEnabled(id: string, enabled: boolean): Promise<ApiPlugin> {
        return this.changePlugin(id, (manager) => manager.setEnabled(id, enabled))
    }

    private async changePlugin(id: string, change: (manager: ControlApiPlugins) => Promise<PluginActionResult>): Promise<ApiPlugin> {
        const manager = this.pluginManager()
        if (!(await manager.statusById(id))) throw new ControlApiError(404, 'plugin_not_found', `No plugin "${id}".`)
        const result = await change(manager)
        const status = await manager.statusById(id)
        if (!status) throw new ControlApiError(404, 'plugin_not_found', `No plugin "${id}".`)
        if (result.status === 'refused') throw new ControlApiError(409, 'plugin_refused', result.message)
        const { log, ...rest } = status
        return { ...rest, logCount: log.length }
    }

    private pluginManager(): ControlApiPlugins {
        const manager = this.deps.plugins?.()
        if (!manager) throw new ControlApiError(503, 'unavailable', 'Plugins are unavailable.')
        return manager
    }

    private async changePluginFeedback(id: string, change: (manager: ControlApiPlugins) => PluginFeedbackItem): Promise<ApiPluginFeedback> {
        const manager = this.pluginManager()
        if (!(await manager.statusById(id))) throw new ControlApiError(404, 'plugin_not_found', `No plugin "${id}".`)
        try {
            return this.describeFeedback(manager, change(manager))
        } catch (error) {
            if (!(error instanceof PluginFeedbackError)) throw error
            if (error.code === 'feedback_not_found') throw new ControlApiError(404, 'feedback_not_found', error.message)
            if (error.code === 'feedback_done') throw new ControlApiError(409, 'feedback_done', error.message)
            throw new ControlApiError(400, 'bad_request', error.message)
        }
    }

    private feedbackSigner(client: string, caller?: string): string {
        const session = caller ? this.workspaces().flatMap((workspace) => workspace.sessions).find((entry) => entry.id === caller) : undefined
        return session?.name || client || 'agent'
    }

    private describeFeedback(manager: ControlApiPlugins, item: PluginFeedbackItem): ApiPluginFeedback {
        return {
            id: item.id,
            status: item.status,
            text: maskWords(item.text),
            target: { selector: item.target.selector, text: maskWords(item.target.text) },
            capturePath: item.capture ? manager.feedbackCapturePath(item.pluginId, item.id) : null,
            log: maskSecretLines(item.log, { joinLines: false }).lines,
            version: item.version,
            createdAt: iso(item.createdAt),
            updatedAt: iso(item.updatedAt),
            working: item.working ? { by: item.working.by, at: iso(item.working.at) } : null,
            done: item.done ? { by: item.done.by, note: maskWords(item.done.note), at: iso(item.done.at) } : null
        }
    }


    openSession(input: OpenSessionInput): Promise<OpenSessionResult> {
        return this.givingFirstPrompt((began) => this.openSessionNow(input, began))
    }

    private async openSessionNow(input: OpenSessionInput, began: (sessionId: string) => void): Promise<OpenSessionResult> {
        const role = input.role === undefined ? undefined : this.checkRole(input.role)
        if (input.tags !== undefined && !Array.isArray(input.tags)) {
            throw new ControlApiError(400, 'bad_request', 'tags must be an array of strings.')
        }
        const command = this.resolveCommand(input.template, input.command)
        let remote: RemoteTarget | undefined = input.hostSession ? normalizeRemoteTarget(input.hostSession) ?? undefined : undefined
        if (input.hostSession && !remote) throw new ControlApiError(400, 'bad_remote', 'hostSession is not a remote target.')
        if (input.host !== undefined && !remote) {
            let host: unknown = input.host
            let hostId: string | undefined
            let cwd: unknown = input.remoteCwd
            let accountChoice: RemoteHostClaudeAccount | undefined
            let via: 'daemon' | undefined
            if (typeof input.host === 'string') {
                const resolved = resolveNewSessionHost(this.deps.remoteHosts?.() ?? [], { host: input.host })
                if (!resolved.ok) {
                    if (resolved.error === 'unknown_host') throw new ControlApiError(400, 'bad_remote', `${input.host} is in Settings › Remote hosts, but its target is not an ssh destination. Edit the host there.`)
                    throw new ControlApiError(409, 'host_disabled', `${input.host} is turned off in Settings › Remote hosts. Turn it on there to open sessions on it.`)
                }
                host = resolved.host
                hostId = resolved.hostId
                accountChoice = resolved.claudeAccount
                via = resolved.via
                if (cwd === undefined && resolved.defaultCwd) cwd = resolved.defaultCwd
            }
            const target = normalizeRemoteTarget({ host, hostId, cwd, command, via })
            if (!target) throw new ControlApiError(400, 'bad_remote', 'host must be a host from Settings › Remote hosts (id or name) or an ssh destination (letters, digits, . _ - @, not starting with -), and remoteCwd one line.')
            if (accountChoice && this.deps.remoteClaudeAccount) {
                const account = await this.deps.remoteClaudeAccount(accountChoice)
                if (account) target.claudeAccount = account
            }
            remote = target
        } else if (input.remoteCwd !== undefined) {
            throw new ControlApiError(400, 'bad_remote', 'remoteCwd needs host.')
        }
        if (command && !remote) await this.deps.aliasesReady?.().catch(() => undefined)
        if (input.sendCode) {
            if (!remote || remote.via || remote.tmux || input.remoteCwd !== undefined || !this.deps.sendRemoteCode) {
                throw new ControlApiError(400, 'bad_remote', 'sendCode needs a new ssh session without remoteCwd.')
            }
            const { workspace } = this.resolveWorkspace(input.workspaceId, input.path)
            try {
                remote = await this.deps.sendRemoteCode(workspace.path, remote, input.signal)
                input.signal?.throwIfAborted()
            } catch (error) {
                throw new ControlApiError(400, 'send_code_failed', error instanceof RemoteCodeError ? error.message : 'Could not send this commit.')
            }
        }
        const { workspace, created } = this.resolveWorkspace(input.workspaceId, input.path)
        const notes: string[] = []
        if (remote?.claudeAccount?.note) notes.push(`Started without a Claude account: ${REMOTE_CLAUDE_ACCOUNT_NOTE_TEXT[remote.claudeAccount.note]}.`)

        let newFolder: WorkspaceFolder | undefined
        if (created) {
            if (!input.byPerson) workspace.aiRegistration = {
                client: input.client,
                since: Date.now(),
                ...(input.ephemeral ? { ephemeral: true } : {})
            }
            const placement = input.byPerson ? undefined : this.resolveFolder(input.folder)
            if (placement) {
                workspace.folderId = placement.folder.id
                if (placement.created) newFolder = placement.folder
            }
        } else if (input.folder !== undefined || input.ephemeral) {
            notes.push('The folder was already registered, so folder and ephemeral were ignored.')
        }

        let sessionFolder: SessionFolder | undefined
        let madeSessionFolder = false
        if (input.sessionFolder !== undefined && input.sessionFolder.trim()) {
            const found = this.deps.sessionFolders.resolve(input.sessionFolder)
            if (found === 'ambiguous') throw this.ambiguousFolder(input.sessionFolder)
            if (found) sessionFolder = found
            else {
                const made = this.deps.sessionFolders.createOrGet(input.sessionFolder)
                if (made) {
                    sessionFolder = made.folder
                    madeSessionFolder = made.created
                }
            }
        }

        const template = input.template ? this.findTemplate(input.template) : undefined
        if (input.fixedId !== undefined && (!/^[A-Za-z0-9-]{1,64}$/.test(input.fixedId) || this.hasSession(input.fixedId))) {
            throw new ControlApiError(409, 'session_exists', 'A session with that id is already here.')
        }
        const session: TerminalSession = {
            createdAt: Date.now(),
            terminalStarted: false,
            id: input.fixedId ?? uuidv4(),
            ...(input.fixedId && input.pinned ? { isPinned: true } : {}),
            name: (input.name?.trim() || template?.name || 'AI Terminal').slice(0, MAX_NAME_LENGTH),
            cwd: workspace.path,
            type: 'regular',
            ...(remote ? { remote } : command ? { initialCommand: command } : {}),
            ...(template ? { templateId: template.id } : {}),
            ...(this.opensInChat(command, template?.openIn, Boolean(remote)) ? { openInChat: true } : {}),
            ...(input.aiMark === false ? {} : { aiControl: { client: input.client, since: Date.now() } }),
            ...(input.fromOtherMac ? { fromOtherMac: input.fromOtherMac } : {}),
            ...(sessionFolder ? { sessionFolderId: sessionFolder.id } : {}),
            ...(input.hidden ? { hidden: true } : {}),
            ...(input.bot ? { bot: input.bot } : {}),
            ...(input.bot && input.botPreamble ? { botPreamble: true } : {})
        }
        applySessionLabels(session, { role, tags: input.tags })
        const closedHere = input.fixedId ? this.deps.closedMemos?.of(input.fixedId) : null
        const keptMemo = closedHere ?? input.readMemo?.()
        if (keptMemo) {
            putMemoPages(session, keptMemo.pages)
            putStarredPages(session, keptMemo.starred ?? [])
            putMemoEditedAt(session, keptMemo.editedAt ?? null)
            if (closedHere?.base) session.hostMemo = { base: closedHere.base, ...(sameMemo(closedHere.base, closedHere.pages) ? {} : { unsent: true }) }
        }
        if (madeSessionFolder) this.deps.broadcast(SESSION_FOLDERS_CHANNEL, this.deps.sessionFolders.list())
        const caller = input.caller && this.hasSession(input.caller) ? input.caller : undefined
        const generation = this.controlGeneration(session.id)
        const hasPrompt = Boolean(input.prompt?.trim())
        if (hasPrompt) began(session.id)
        else if (input.deferNotices) {
            this.separatePrompts.set(session.id, { client: input.client, caller: input.caller, until: Date.now() + NOTICE_STARTUP_WAIT_MS })
        }
        if (hasPrompt && !remote && !input.bot) this.offerFirstPrompt(session.id, command, input.prompt!, () => this.controlGeneration(session.id) === generation)

        this.deps.mirror.attach(session.id)

        const workspaces = this.workspaces()
        if (created) {
            workspaces.push({ ...workspace, sessions: [session] })
        } else {
            const target = workspaces.find((w) => w.id === workspace.id)!
            target.sessions = [...(target.sessions ?? []), session]
        }
        if (newFolder) this.deps.store.set('folders', [...this.folders(), newFolder])
        this.deps.store.set('workspaces', workspaces)
        if (keptMemo) {
            if (closedHere) this.deps.closedMemos?.remove(session.id)
            this.deps.memoStarred?.(session.id, { pages: keptMemo.pages, at: keptMemo.starred ?? [] })
        }

        this.emit({
            type: 'opened',
            workspaceId: workspace.id,
            sessionId: session.id,
            session,
            ...(created ? { workspace: { ...workspace, sessions: [session] } } : {}),
            ...(newFolder ? { folder: newFolder } : {}),
            focus: input.focus === true,
            ...(input.byPerson || input.focusByPerson ? { byPerson: true as const } : {})
        })
        if (caller) {
            this.recordOpened(caller, session.id)
            this.deps.relations.recordOpened(caller, session.id)
        }
        if (input.openedFrom && this.hasSession(input.openedFrom)) this.deps.relations.recordOpened(input.openedFrom, session.id)

        const terminalStarted = await this.waitForPty(session.id, PTY_START_TIMEOUT_MS)
        const result: OpenSessionResult = {
            session: this.getSession(session.id),
            workspace: this.getWorkspace(workspace.id),
            createdWorkspace: created,
            createdFolder: newFolder !== undefined,
            terminalStarted,
            promptSent: false,
            ...(notes.length ? { note: notes.join(' ') } : {})
        }
        const addNote = (note: string | undefined): void => {
            if (!note) return
            result.note = result.note ? `${result.note} ${note}` : note
        }
        const refuse = ({ status, code, message, details }: ControlApiError): void => {
            result.promptRefused = { status, code, message, ...(typeof details?.written === 'boolean' ? { written: details.written } : {}) }
            addNote(`The prompt ${details?.written ? 'may already be in the session' : 'was not sent'} — ${code}: ${message}`)
        }

        const given = hasPrompt ? await this.firstPromptGiven(session.id, terminalStarted) : null
        if (given) {
            const { sent, pending, note } = this.settleFirstPrompt(session.id, given, input.prompt!, input.promptGuard?.personWords ? null : { caller: input.caller, client: input.client })
            result.promptSent = sent
            if (pending) result.promptPending = true
            if (note) addNote(note)
            result.session = this.getSession(session.id)
            return result
        }
        const ready = terminalStarted && hasPrompt && await this.waitForStartup(session.id, command !== undefined, remote !== undefined)
        const released = hasPrompt ? this.releasedSince(session.id, generation) : null
        if (released) {
            refuse(released)
            result.session = this.getSession(session.id)
            return result
        }

        if (!terminalStarted) {
            this.separatePrompts.delete(session.id)
            if (workspace.isHome && this.deps.checkingHome?.()) {
                addNote('The session was added. CLI Manager is checking the Home folder before starting its terminal.')
                return result
            }
            const why = this.deps.terminals.startFailure?.(session.id)
            addNote(why ? `The session was added but its terminal did not start: ${why}.` : 'The session was added but CLI Manager did not start its terminal yet. Is the main window open?')
            return result
        }

        if (input.prompt?.trim()) {
            if (!ready) {
                addNote(
                    'The program did not finish starting within a minute, so the prompt was not sent. ' +
                    'Read the screen, then send the prompt with send_input.'
                )
            } else if (this.deps.mirror.showsAwaitingInput(session.id)) {
                addNote(
                    'The program is asking a question (for example whether to trust this folder), so the prompt was not sent. ' +
                    'Read the screen, answer it with send_input keys (e.g. ["down","enter"]), then send the prompt.'
                )
            } else {
                const typedAt = Date.now()
                let submitted = false
                let mayBeIn = false
                try {
                    submitted = await this.typeAndSubmit(session.id, {
                        text: input.prompt, submit: true, generation, caller,
                        refuseDraft: input.refuseDraft,
                        ...(commandAgent(command, this.deps.resolveAlias) ?? agentOfCommand(command) ?? SHELL_RUNS_PROGRAM.test(command ?? '') ? { requireForeground: 'not-shell' as const } : {}),
                        ...input.promptGuard,
                        ...(input.bot ? { botPreamble: true } : {})
                    })
                } catch (error) {
                    if (!(error instanceof ControlApiError)) throw error
                    refuse(error)
                    mayBeIn = error instanceof HostUnheardError
                }
                if ((submitted || mayBeIn) && !input.byPerson && !input.promptGuard?.personWords) addNote(this.noteSubmittedInput(session.id, input.prompt, { caller: input.caller, client: input.client }, typedAt))
                result.promptSent = submitted
                if (!submitted && !result.promptRefused) {
                    result.promptTyped = true
                    addNote('The prompt was typed but submission could not be confirmed. Read the screen before pressing Enter again.')
                }
            }
            result.session = this.getSession(session.id)
        }

        return result
    }

    openFork(input: ForkOpenInput): Promise<ForkOpenResult> {
        return this.givingFirstPrompt((began) => this.openForkNow(input, began))
    }

    private async openForkNow(input: ForkOpenInput, began: (sessionId: string) => void): Promise<ForkOpenResult> {
        const { workspace, session: parent } = this.requireSession(input.parentId)
        const session: TerminalSession = {
            createdAt: Date.now(),
            terminalStarted: false,
            id: uuidv4(),
            name: input.name.slice(0, MAX_NAME_LENGTH),
            cwd: parent.cwd || workspace.path,
            type: 'regular',
            initialCommand: input.command,
            role: 'work',
            ...(input.aiClient ? { aiControl: { client: input.aiClient, since: Date.now() } } : {}),
            cliToolName: input.agent,
            cliCommand: input.cliCommand,
            ...(parent.sessionFolderId ? { sessionFolderId: parent.sessionFolderId } : {}),
            ...(parent.templateId ? { templateId: parent.templateId } : {}),
            ...(this.opensInChat(input.command, parent.templateId ? this.findTemplate(parent.templateId)?.openIn : undefined, false) ? { openInChat: true } : {})
        }
        const generation = this.controlGeneration(session.id)
        const hasPrompt = Boolean(input.prompt.trim())
        if (hasPrompt) began(session.id)
        // judged by the parent's own command: the fork's is that one with the fork's words added by this app
        if (hasPrompt) this.offerFirstPrompt(session.id, input.cliCommand, input.prompt, () => this.controlGeneration(session.id) === generation && (input.allowed?.() ?? true))
        this.deps.mirror.attach(session.id)
        const workspaces = this.workspaces()
        const target = workspaces.find((w) => w.id === workspace.id)!
        target.sessions = [...(target.sessions ?? []), session]
        this.deps.store.set('workspaces', workspaces)
        this.emit({ type: 'opened', workspaceId: workspace.id, sessionId: session.id, session, focus: false })
        this.deps.relations.recordOpened(input.parentId, session.id, Date.now(), input.anchor)
        input.onOpened?.(session.id)

        const result: ForkOpenResult = { sessionId: session.id, name: session.name, messageSent: false }
        const terminalStarted = await this.waitForPty(session.id, PTY_START_TIMEOUT_MS)
        if (terminalStarted && input.watchCodex) this.deps.watchCodexStart?.(session.id, input.cliCommand)
        const given = hasPrompt ? await this.firstPromptGiven(session.id, terminalStarted) : null
        if (given) {
            const { sent, pending, note } = this.settleFirstPrompt(session.id, given, input.prompt, input.aiClient ? { client: input.aiClient } : null)
            result.messageSent = sent
            if (pending) result.messagePending = true
            if (note) result.note = note
            return result
        }
        if (hasPrompt) result.messageUnsent = true
        const ready = terminalStarted && hasPrompt && await this.waitForStartup(session.id, true)
        const released = hasPrompt ? this.releasedSince(session.id, generation) : null
        if (released) {
            result.note = `The first message was not sent: ${released.message}`
            return result
        }
        if (!terminalStarted) {
            result.note = 'The session was added, but its terminal did not start.'
            return result
        }
        if (!hasPrompt) return result
        if (!ready) {
            result.note = 'The agent did not finish starting within a minute, so the first message was not sent. Send it in the new session.'
            return result
        }
        if (this.deps.mirror.asksQuestion(session.id)) {
            result.note = 'The new session is asking a question, so the first message was not sent. Answer it there, then send the message.'
            return result
        }
        let reached = false
        try {
            const typedAt = Date.now()
            result.messageSent = await this.typeAndSubmit(session.id, { text: input.prompt, submit: true, generation, holdFromShell: 'sure', allowedBeforeWrite: () => (reached = true) }, input.allowed, (id) => this.deps.mirror.asksQuestion(id))
            delete result.messageUnsent
            if (input.aiClient && result.messageSent) result.note = this.noteSubmittedInput(session.id, input.prompt, { client: input.aiClient }, typedAt)
            if (!result.messageSent) result.note = 'The first message is in the new session\'s input box but was not submitted. Look there: answer a question first if one is open, then press Enter.'
        } catch (error) {
            if (error instanceof ControlApiError && error.code === 'revoked') throw error
            const written = error instanceof ControlApiError && error.details?.written === true
            if (reached && !(error instanceof ControlApiError && error.details?.written === false)) delete result.messageUnsent
            const said = error instanceof ControlApiError && error.code === OUTCOME_UNKNOWN_CODE ? ''
                : written ? 'The first message did not go in whole: ' : 'The first message was not sent: '
            result.note = `${said}${error instanceof Error ? error.message : String(error)}`
        }
        return result
    }

    async forkSession(sessionId: string, input: ForkSessionInput): Promise<ForkSessionResult> {
        const scope = input.scope ?? 'whole'
        if (scope !== 'whole' && scope !== 'excerpt') throw new ControlApiError(400, 'bad_request', 'scope must be "whole" or "excerpt".')
        if (input.turnIndex !== undefined && (!Number.isInteger(input.turnIndex) || input.turnIndex < 0)) {
            throw new ControlApiError(400, 'bad_request', 'turnIndex must be a whole number (0 = the first turn).')
        }
        if (input.message !== undefined && input.message.length > MAX_TEXT_LENGTH) {
            throw new ControlApiError(413, 'too_large', `message is limited to ${MAX_TEXT_LENGTH} characters.`)
        }
        this.markAiControlled(sessionId, input.client)
        if (!this.deps.forkConversation) throw new ControlApiError(503, 'unavailable', 'Forking is unavailable.')
        const result = await this.deps.forkConversation(
            sessionId,
            { scope, message: input.message ?? '', quote: input.quote === true, ...(input.turnIndex !== undefined ? { turnIndex: input.turnIndex } : {}) },
            input.client || 'api'
        )
        if (result.status === 'rejected') throw new ControlApiError(FORK_REFUSALS[result.reason] ?? 500, result.reason, result.message)
        return { session: this.getSession(result.sessionId), scope, messageSent: result.messageSent, ...(result.messagePending ? { messagePending: true as const } : {}), ...(result.note ? { note: result.note } : {}) }
    }

    /** Before the session is announced: the window types its start command soon after. */
    private offerFirstPrompt(sessionId: string, command: string | undefined, prompt: string, wanted: () => boolean): void {
        const agent = this.deps.starts ? firstPromptAgent(command, prompt, this.deps.resolveAlias) : null
        if (agent && prompt.length <= MAX_TEXT_LENGTH) this.deps.starts!.offer(sessionId, agent, prompt, wanted)
    }

    /** What came of a prompt given with the start command; null when it was not, so it is typed. */
    private async firstPromptGiven(sessionId: string, terminalStarted: boolean): Promise<{ outcome: Exclude<FirstPromptOutcome, 'declined'>; at: number } | null> {
        const { starts } = this.deps
        if (!starts) return null
        if (!terminalStarted) {
            starts.forget(sessionId)
            return null
        }
        const outcome = await starts.outcome(sessionId)
        return outcome.kind === 'declined' ? null : { outcome: outcome.kind, at: outcome.handedAt }
    }

    private settleFirstPrompt(
        sessionId: string, given: { outcome: Exclude<FirstPromptOutcome, 'declined'>; at: number }, prompt: string, origin: { caller?: string; client?: string } | null
    ): { sent: boolean; pending: boolean; note?: string } {
        const { outcome, at } = given
        const sent = outcome === 'taken'
        const pending = !sent && outcome !== 'ended'
        const note = (): string | undefined => origin ? this.noteSubmittedInput(sessionId, prompt, origin, at) : undefined
        // on record before it goes in, so a late landing is never the person's; an ignored one may be for nothing
        const submittedNote = sent ? note() : undefined
        if (pending && outcome !== 'ignored') note()
        if (pending) {
            const guard = { text: sameWords(prompt), caller: origin?.caller, client: origin?.client, until: Infinity }
            if (origin) this.pendingPrompts.set(sessionId, guard)
            void this.deps.starts!.landed(sessionId).then((landed) => {
                if (landed) {
                    guard.until = Date.now() + SAME_PROMPT_MS
                    if (outcome === 'ignored') note()
                } else if (this.pendingPrompts.get(sessionId) === guard) this.pendingPrompts.delete(sessionId)
            })
        }
        const lastLine = outcome === 'ended' || outcome === 'ignored' ? this.deps.mirror.summary(sessionId).text : ''
        const why = submittedNote ?? FIRST_PROMPT_NOTES[outcome]
        return { sent, pending, ...(why ? { note: lastLine ? `${why} Last line on its screen: ${maskWords(lastLine)}` : why } : {}) }
    }

    /** The opener sending a first prompt again that goes in by itself (`clim open --template` answers the trust question, then does). */
    private swallowsPendingPrompt(sessionId: string, input: SendInputInput): boolean {
        const pending = this.pendingPrompts.get(sessionId)
        if (!pending || input.text === undefined || input.submit === false || input.keys?.length) return false
        if (Date.now() > pending.until) {
            this.pendingPrompts.delete(sessionId)
            return false
        }
        if (input.caller !== pending.caller || input.client !== pending.client || sameWords(input.text) !== pending.text) return false
        this.pendingPrompts.delete(sessionId)
        return true
    }

    private noteSubmittedInput(...input: Parameters<NonNullable<ControlApiDeps['noteApiInput']>>): string | undefined {
        try {
            this.deps.noteApiInput?.(...input)
        } catch (error) {
            console.warn('[control-api] could not record submitted input', error)
            return 'The input was submitted, but its follow-up could not be saved. You may not receive a completion notice. Do not resend.'
        }
    }

    async sendInput(sessionId: string, input: SendInputInput): Promise<ApiSession & { submitted?: boolean; agentConfirmed?: false; restarted?: true; note?: string }> {
        const { session: target } = input.controlledOnly ? this.controlled(sessionId, { written: false }) : this.markAiControlled(sessionId, input.client)
        if (input.mayStartShell && !target.remote && this.lostItsShell(target)) return this.startLostShell(target, input)
        if (this.swallowsPendingPrompt(sessionId, input)) {
            const { workspace, session } = this.requireSession(sessionId)
            return { ...this.describe(workspace, session), submitted: true, note: PROMPT_ALREADY_GIVEN }
        }
        const typedAt = Date.now()
        let unconfirmed = false
        const pending = this.separatePrompts.get(sessionId)
        const note = (sent: boolean): string | undefined => isApiMessage(input, sent) && input.text && !input.personWords
            ? this.noteSubmittedInput(sessionId, input.text, { caller: input.caller, client: input.client }, typedAt) : undefined
        let submitted: boolean
        try {
            submitted = await this.typeAndSubmit(sessionId, { ...input, reopenWaitMs: REOPEN_REQUEST_MS, askedBy: typedAt + ASKED_BY_MS, onUnaskable: () => (unconfirmed = true) })
        } catch (error) {
            if (error instanceof HostUnheardError) note(true)
            throw error
        } finally {
            if (pending && input.text?.trim() && input.submit !== false && input.client === pending.client && input.caller === pending.caller &&
                this.separatePrompts.get(sessionId) === pending) this.separatePrompts.delete(sessionId)
        }
        const notes = [unconfirmed && AGENT_UNASKABLE, note(submitted)].filter(Boolean)
        const { workspace, session } = this.requireSession(sessionId)
        return { ...this.describe(workspace, session), ...(submitted ? {} : { submitted: false as const }), ...(unconfirmed ? { agentConfirmed: false as const } : {}), ...(notes.length ? { note: notes.join(' ') } : {}) }
    }

    /** The terminal host went down with the shell, or this Mac lost the one on another Mac; its program was not seen to end. */
    private lostItsShell(session: TerminalSession): boolean {
        return (!session.remote || session.remote.via === 'daemon') && !session.fromOtherMac && this.deps.mirror.hasExited(session.id) && this.deps.terminals.awaitsNewShell(session.id)
    }

    /** Sessions with a new shell where their agent was, until an agent is seen in front: words are for the agent, not for the shell. */
    private readonly withoutTheirAgent = new Set<string>()

    /** Refuses words while the shell alone is in front. What cannot be told passes, as with `requireAgent`, and lifts nothing. */
    private async asWordsForItsAgent(sessionId: string, input: SendInputInput): Promise<SendInputInput> {
        const text = input.text?.trim()
        if (!text || input.force) return input
        await this.deps.aliasesReady?.().catch(() => undefined)
        if (!RUNS_MORE_THAN_ITS_LAST_COMMAND.test(text) && (commandAgent(text, this.deps.resolveAlias) ?? agentOfCommand(commandWords(text)[0])) !== null) return input
        const front = await this.inFront(sessionId, undefined)
        if (front !== null && typeof front === 'object') {
            throw inputStopped('no_foreground', 'The agent of this session went down with the terminal host: only a new shell is in front. Nothing was typed. Start the agent in it first, or pass force: true to type a command into the shell. Lines that hold backticks, parentheses, a pipe, a redirection, a single & or a line break always need force: true.', false)
        }
        if (front !== null) this.withoutTheirAgent.delete(sessionId)
        return { ...input, requireForeground: input.requireForeground ?? 'not-shell' }
    }

    /** What Enter in its terminal does: a new shell under the history, and nothing is typed into it. */
    private async startLostShell({ id: sessionId, bot }: TerminalSession, input: SendInputInput): Promise<ApiSession & { restarted?: true; note?: string }> {
        const text = input.text ?? ''
        const keys = (input.keys ?? []).map((key) => resolveKey(key))
        if (input.text === undefined && keys.length === 0) throw new ControlApiError(400, 'bad_request', 'Provide text, keys, or both.')
        if (bot) {
            throw inputStopped('host_lost', `The terminal host stopped and took this bot's shell down. Nothing was typed. Open or wake the bot instead (POST /v1/bots/${bot}/open or /wake, MCP bot_open or bot_wake): it goes on with its conversation in a new session.`, false)
        }
        const enter = (input.text !== undefined && input.submit !== false) || /[\r\n]/.test(text) || keys.length > 0
        if (!enter || /[^\r\n]/.test(text) || keys.some((key) => key !== '\r') || input.requireForeground) {
            throw inputStopped('host_lost', 'The terminal host stopped and took this shell down. Nothing was typed. Send keys ["enter"] alone to start a new shell here.', false)
        }
        const { terminals } = this.deps
        const generation = input.generation ?? this.controlGeneration(sessionId)
        const { hadAgent, sameShell } = await this.inTypingLane(sessionId, async () => {
            this.requireSession(sessionId)
            const hadAgent = this.agentOf(sessionId) !== undefined || await this.startsAgent(sessionId)
            const { workspace, session } = this.requireSession(sessionId)
            if (this.controlGeneration(sessionId) !== generation) throw stoppedByRelease(false)
            const before = terminals.attachedPty(sessionId)
            await terminals.startUnseen(sessionId, session.cwd ?? workspace.path)
            const sameShell = terminals.attachedPty(sessionId) === before
            // still in the typing lane: nothing received meanwhile is typed before the mark is there
            if (hadAgent && !sameShell && terminals.isAlive(sessionId)) this.withoutTheirAgent.add(sessionId)
            return { hadAgent, sameShell }
        })
        const { workspace, session } = this.requireSession(sessionId)
        if (!terminals.isAlive(sessionId)) throw inputStopped('restart_failed', 'No new shell started in this session. Send Enter again, or close it and open a new one.', false)
        if (sameShell) return { ...this.describe(workspace, session), note: SAME_SHELL_NOTE }
        return { ...this.describe(workspace, session), restarted: true, ...(hadAgent ? { note: LOST_AGENT_NOTE } : {}) }
    }

    async sendInputAndWait(
        sessionId: string, input: SendInputInput, timeoutMs: number, signal: AbortSignal
    ): Promise<{ output: ApiWaitResult; submitted?: boolean; restarted?: true; note?: string }> {
        const received = this.controlGeneration(sessionId)
        const { submitted, restarted, note } = await this.sendInput(sessionId, { ...input, generation: received })
        // the new shell is a new terminal: what was received for the old one ended with it
        const generation = restarted ? this.controlGeneration(sessionId) : received
        const output = await this.waitForIdle(sessionId, {
            timeoutMs, signal, client: input.client, caller: input.caller
        }, { generation })
        return { output, submitted, ...(restarted ? { restarted } : {}), ...(note ? { note } : {}) }
    }

    private firstPromptUnderway(sessionId: string): boolean {
        const pending = this.separatePrompts.get(sessionId)
        if (pending && Date.now() >= pending.until) this.separatePrompts.delete(sessionId)
        return this.firstPrompts.has(sessionId) || this.separatePrompts.has(sessionId) || !!this.deps.starts?.awaitsFirstPrompt(sessionId, NOTICE_STARTUP_WAIT_MS)
    }

    async typeForChat(sessionId: string, text: string, allowed?: () => boolean, agent?: string, options: { botPreamble?: boolean; otherwise?: string; pty?: unknown; appLine?: boolean; noticeSince?: number; noticeDraft?: NoticeDraft; received?: Received; allowedBeforeWrite?: () => boolean } = {}): Promise<boolean> {
        if (options.noticeSince !== undefined && this.firstPromptUnderway(sessionId)) {
            throw inputStopped(AGENT_STARTING_CODE, 'Waiting for the first prompt.', false)
        }
        return this.typeAndSubmit(
            sessionId,
            {
                text, submit: true, pty: options.pty, received: options.received, holdFromShell: 'sure', allowedBeforeWrite: options.allowedBeforeWrite,
                ...(options.noticeSince !== undefined ? { noticeSince: options.noticeSince, noticeDraft: options.noticeDraft, refuseDraft: true } : {}),
                ...(options.appLine ? { appLine: true, refuseDraft: agent !== 'agy', requireForeground: 'not-shell' as const } : { reopenWaitMs: REOPEN_REQUEST_MS }),
                ...(options.botPreamble ? { botPreamble: true, ...(options.otherwise !== undefined ? { otherwise: options.otherwise } : {}) } : {})
            },
            allowed,
            (id) => this.deps.mirror.asksQuestion(id),
            agent
        )
    }

    /** Autocron captures both before it queues the run. Restarting a loop can keep its PTY. */
    async typeIntoLoop(
        terminalId: string, text: string, agent?: string,
        pty: unknown = this.deps.terminals.attachedPty(terminalId), generation?: number
    ): Promise<LoopTypeResult> {
        const received = this.received(terminalId)
        return this.inTypingLane(terminalId, () => this.typeIntoLoopNow(terminalId, pty, text, received, agent, generation))
    }

    private async typeIntoLoopNow(terminalId: string, pty: unknown, text: string, received: Received, agent?: string, generation?: number): Promise<LoopTypeResult> {
        const stopped = (): 'gone' | 'released' | null => {
            const { terminals, mirror } = this.deps
            if (!terminals.hasTerminal(terminalId) || mirror.hasExited(terminalId) || terminals.attachedPty(terminalId) !== pty) return 'gone'
            return generation !== undefined && this.controlGeneration(terminalId) !== generation ? 'released' : null
        }
        const write = (data: string): boolean => !stopped() && this.write(terminalId, data, data === '\r')
        const shellLeft = (): Promise<boolean> => this.shellLeft(terminalId, agent)
        const before = stopped()
        if (before) return before
        if ((await this.deps.mirror.flush(terminalId)) === false) return 'behind'
        const box = this.promptBox(terminalId, agent)
        if (box?.typed.trim()) return 'busy'
        const initialScreen = !box && agent === 'claude' ? this.deps.mirror.screen(terminalId) : undefined
        const plainLoop = initialScreen?.at(-1)?.trim() === '>' ? initialScreen : undefined
        const readsKeys = box || this.deps.mirror.bracketedPaste(terminalId) ? 0 : null
        const line = text.replace(/[\r\n]+/g, ' ')
        if (agent === 'opencode') requireOpenCodeBody(line)
        await this.settleAfterEscape(terminalId)
        let looked: Awaited<ReturnType<typeof this.lookBeforeWrite>> = 'ready'
        const untouched = await this.lookOnceSettled(terminalId, agent, received, async () => {
            looked = await this.lookBeforeWrite(terminalId, async () => !(await shellLeft()))
        })
        if (looked !== 'ready') return looked === 'behind' ? 'behind' : 'ended'
        // a draft from before the prompt was sent can be on the screen only now
        if (!untouched) return 'used'
        if (agent === 'opencode' && this.holdsDraft(terminalId, agent)) return 'busy'
        if (this.deps.mirror.showsAwaitingInput(terminalId) || this.showsWindow(terminalId, agent)) return 'asking'
        const typedAt = Date.now()
        const typedSince = performance.now()
        if (!write(this.encodeText(terminalId, line, false, agent))) return stopped() ?? 'gone'
        await sleep(submitDelay(line.length))
        let asked = false
        const enter = async (retry = false, completed?: string): Promise<boolean> => {
            const seen = await this.lookBeforeWrite(terminalId, async () => !(await shellLeft()))
            if (seen === 'behind') throw screenBehind(true)
            asked = seen === 'ready' && this.deps.mirror.showsAwaitingInput(terminalId, 'guard', line, { agent })
            if (seen === 'ready' && !asked) this.checkUncovered(terminalId, agent, typedSince)
            if (retry && seen === 'ready' && !asked && agent === 'opencode') this.checkOpenCodeEnter(terminalId, line, typedSince, completed)
            return seen === 'ready' && !asked && write('\r')
        }
        const entered = await enter().catch((error: unknown) => {
            if (error instanceof ControlApiError && error.code === SCREEN_BEHIND_CODE) return 'stuck'
            if (error instanceof ControlApiError && error.code === OUTCOME_UNKNOWN_CODE) return 'unknown'
            throw error
        })
        if (typeof entered === 'string') return entered
        if (!entered) return stopped() === 'released' ? 'released' : asked ? 'asked' : 'lost'
        const submitted = await this.confirmSubmitted(terminalId, line, enter, readsKeys, agent, { plainLoop }).catch((error: unknown) => {
            if (error instanceof ControlApiError && error.code === OUTCOME_UNKNOWN_CODE) return null
            throw error
        })
        if (submitted === null) return 'unknown'
        // A new or closed terminal, or a shell, also has an empty box. That does not confirm the old prompt.
        const after = stopped() ?? ((await shellLeft()) ? 'gone' : null)
        if (after) return after === 'gone' ? 'lost' : after
        if (!submitted) return asked ? 'asked' : 'stuck'
        this.noteSubmittedInput(terminalId, line, { client: 'autocron' }, typedAt)
        return 'submitted'
    }

    private typeAndSubmit(
        sessionId: string,
        input: SendInputInput,
        allowed?: () => boolean,
        asks?: (id: string) => boolean,
        agent?: string
    ): Promise<boolean> {
        this.requireSession(sessionId)
        const quotesPass = !asks && !input.force && input.text !== undefined && !isInputBoxRule(input.text.trimEnd().split('\n').at(-1)!.trim())
        const isAsking = asks ?? ((id: string) => quotesPass ? this.awaitingQuestion(id, 'guard') : this.deps.mirror.showsAwaitingInput(id))
        if (input.text === undefined && (input.keys ?? []).length === 0) {
            return Promise.reject(new ControlApiError(400, 'bad_request', 'Provide text, keys, or both.'))
        }
        if (input.text !== undefined && input.text.length > MAX_TEXT_LENGTH) {
            return Promise.reject(new ControlApiError(413, 'too_large', `text is limited to ${MAX_TEXT_LENGTH} characters.`))
        }
        const received = { ...(input.received ?? this.received(sessionId)), opening: this.stillOpening(sessionId) }
        const generation = input.generation ?? this.controlGeneration(sessionId)
        const released = (): boolean =>
            this.controlGeneration(sessionId) !== generation || (input.pty !== undefined && this.deps.terminals.attachedPty(sessionId) !== input.pty)
        return this.logInput(sessionId, this.inTypingLane(sessionId, async () => {
            const checked = this.withoutTheirAgent.has(sessionId) && !released() ? await this.asWordsForItsAgent(sessionId, input) : input
            return this.typeAndSubmitNow(sessionId, checked, received, released, allowed, isAsking, agent, quotesPass)
                .finally(() => this.typing.get(sessionId) !== 'card' && this.typing.delete(sessionId))
        }))
    }

    /** One line for input that did not go to the agent: refused, left unsent, or taken by a shell in front (decision 0039). */
    private logInput(sessionId: string, typing: Promise<boolean>): Promise<boolean> {
        if (!appLog.on) return typing
        void typing.then(async (submitted) => {
            if (!submitted) return appLog.event('input-not-submitted', { session: sessionId })
            const session = this.findSession(sessionId)?.session
            if (session && this.agentOf(sessionId) && await this.shellLeft(sessionId, session.bot ? session.initialCommand : undefined)) appLog.event('input-into-shell', { session: sessionId })
        }, (error) => appLog.event('input-refused', { session: sessionId, ...errorKind(error), written: error instanceof ControlApiError ? error.details?.written === true : undefined }))
            .catch(() => undefined)
        return typing
    }

    private async typeAndSubmitNow(
        sessionId: string,
        input: SendInputInput,
        received: Received,
        released: () => boolean,
        allowed: (() => boolean) | undefined,
        asks: (id: string) => boolean,
        agent?: string,
        quotesPass = false
    ): Promise<boolean> {
        let written = false
        let typed = false
        const refuseRevoked = (): void => {
            if (allowed && !allowed()) throw new ControlApiError(401, 'revoked', `This device was disconnected from the Mac.${written ? ' Part of it was already typed; read the screen before sending again.' : ''}`, { written })
        }
        const stillAllowed = (): void => {
            refuseRevoked()
            input.checkCronTarget?.()
            if (released()) {
                this.requireSession(sessionId)
                throw stoppedByRelease(written)
            }
        }
        input.checkCronTarget?.()
        this.requireSession(sessionId)
        stillAllowed()
        const keys = (input.keys ?? []).map((key) => resolveKey(key))

        if (input.text === undefined && keys.length === 0) {
            throw new ControlApiError(400, 'bad_request', 'Provide text, keys, or both.')
        }
        if (input.text !== undefined && input.text.length > MAX_TEXT_LENGTH) {
            throw new ControlApiError(413, 'too_large', `text is limited to ${MAX_TEXT_LENGTH} characters.`)
        }

        const opening = received.opening || this.stillOpening(sessionId)
        await this.waitForReopen(sessionId, input.reopenWaitMs, stillAllowed, input.force)
        const started = await this.waitForPty(sessionId, PTY_START_TIMEOUT_MS)
        // the person may answer the agent's start questions while the text waits for it to open
        const ready = opening ? this.received(sessionId) : received
        refuseRevoked()
        if (!started) {
            throw new ControlApiError(409, 'not_started', 'The terminal for this session is not running.', { written: false })
        }
        if (this.deps.mirror.hasExited(sessionId)) {
            const { remote } = this.requireSession(sessionId).session
            throw new ControlApiError(409, 'exited', this.deps.terminals.awaitsNewShell(sessionId)
                ? remote?.hostOwned
                    ? `This session belongs to ${remoteHostLabel(remote.host)}, and this Mac lost its shell there. Do not close it: press Enter in its terminal here to reconnect. If its shell ended, start it again on that Mac first.`
                    : 'This session lost its shell, or its connection to the Mac it runs on. Do not close it: press Enter in its terminal to bring it back.'
                : 'The shell in this session has exited. Close it and open a new one.', { written: false })
        }
        this.refuseRemote(sessionId, written)
        const refuseQuestion = (): void => {
            if (!asks(sessionId)) return
            throw input.force ? newQuestion() : inputStopped(
                'awaiting_input',
                'The screen shows a question or menu, where Enter would pick the highlighted option. ' +
                    'Read the screen and answer with keys, or pass force: true to type text anyway.',
                false
            )
        }
        const newQuestion = (): ControlApiError =>
            inputStopped('awaiting_input', `A question or menu came up on the screen after this was sent${written ? ', so Enter was not pressed' : '. Nothing was typed'}. Read the screen and answer it with keys first.`, written)

        if (input.checkCronTarget) await this.deps.aliasesReady?.().catch(() => undefined)
        const readScreen = async (): Promise<void> => {
            if (!input.force) await this.requireCaughtUp(sessionId, written)
        }
        /** `force` is for the question that was up when it was sent. By a screen that is behind, whether one was is not known. */
        let knowsScreen = true
        if (!input.force) {
            await readScreen()
            stillAllowed()
            if (input.text !== undefined) {
                refuseQuestion()
                this.refuseUnwanted(sessionId, input, agent)
            }
        } else {
            knowsScreen = (await this.deps.mirror.flush(sessionId)) !== false
            stillAllowed()
        }
        const hadQuestion = asks(sessionId)
        const hadWindow = (input.force || input.text === undefined) && this.showsWindow(sessionId, agent)
        const hadDraft = this.holdsDraft(sessionId, agent)
        // the app's own line is for an empty box, and OpenCode had no input yet when this was sent: whatever is in it was typed since
        if (hadDraft && input.text && (input.appLine || (opening && (agent ?? this.agentOf(sessionId)) === 'opencode'))) throw inputBusy(DRAFT_WOULD_MIX)
        this.refuseUnwanted(sessionId, { stillWanted: input.stillWanted }, agent)

        const write = (data: string): void => {
            stillAllowed()
            if (!written) this.refuseUnwanted(sessionId, { stillWanted: input.allowedBeforeWrite }, agent)
            if (!this.write(sessionId, data, written)) {
                if (input.checkCronTarget) throw new CronChangedError('refused')
                throw inputStopped('not_started', 'The terminal for this session is not running.', written)
            }
            written = true
            if (!input.appLine && input.noticeSince === undefined) this.noteWorkInput(sessionId, input.caller)
        }
        // only a bot's own command may be a shell; a sender that needs an agent never wants one
        const own = this.requireSession(sessionId).session
        const command = own.bot || input.requireForeground === true ? own.initialCommand : undefined
        const agentEnded = (): ControlApiError =>
            inputStopped('no_foreground', `The ${own.bot ? "bot's " : ''}agent has ended: only a shell is in front in its session.${written ? '' : ' Nothing was typed.'} End that session, or start the agent in it, then send it again.`, written)
        let target: string | null = null
        /** A shell this young may still be starting its agent: waited for, until it is up or 20 seconds are over. */
        const outOfYoungShell = async (look: () => Promise<InFront>): Promise<InFront> => {
            let current = await look()
            while (!written && current && typeof current === 'object' && Date.now() - current.shellSince < AGENT_START_MS) {
                await sleep(SUBMIT_CONFIRM_POLL_MS)
                current = await look()
                if (current && typeof current === 'object') continue
                await this.waitForStartup(sessionId, true)
                refuseQuestion()
                current = await look()
            }
            return current
        }
        const checkBot = async (): Promise<void> => {
            input.checkCronTarget?.()
            const { session } = this.requireSession(sessionId)
            const expectedAgent = input.checkCronTarget ? commandAgent(session.initialCommand, this.deps.resolveAlias) : undefined
            const look = () => this.inFront(sessionId, command, expectedAgent)
            if (input.requireForeground === 'not-shell') {
                const current = await outOfYoungShell(look)
                if (current && typeof current === 'object') throw agentEnded()
            } else {
                const current = await look()
                if (!current || typeof current === 'object' || (target && target !== current)) {
                    if (input.checkCronTarget) throw new CronChangedError()
                    throw new ControlApiError(409, 'no_foreground', 'Cannot confirm the bot is still in front in this session.')
                }
                target = current
            }
            stillAllowed()
            this.refuseUnwanted(sessionId, { stillWanted: input.stillWanted }, agent, written)
        }
        const finalCheck = { refuseDraft: input.refuseDraft && !input.force, stillWanted: input.stillWanted }
        const refreshBeforeWrite = async (program = !!input.requireForeground): Promise<void> => {
            if (input.force) {
                knowsScreen = knowsScreen && (await this.deps.mirror.flush(sessionId)) !== false
                return program ? checkBot() : undefined
            }
            if (!program) return readScreen()
            const looked = await this.lookBeforeWrite(sessionId, async () => {
                await checkBot()
                return true
            })
            if (looked === 'behind') throw screenBehind(written)
        }
        /** The session's Mac is asked before the first key, and first: that can take seconds. The screen has the last word. */
        const beforeWrite = async (text = '', program?: boolean): Promise<void> => {
            const asked = !!input.holdFromShell && !written
            if (asked) {
                const reader = await this.refuseShell(sessionId, input, () => outOfYoungShell(() => this.inFront(sessionId, command)))
                if (reader === 'unaskable' || (reader === null && input.holdFromShell === 'known')) input.onUnaskable?.()
            }
            await refreshBeforeWrite(program)
            if (!asked) return
            if (input.force) await this.deps.mirror.flush(sessionId)
            stillAllowed()
            // keys and `force` are for the question that was up when they were sent, not for one that came up since
            if (!hadQuestion) refuseQuestion()
            if (text && !hadDraft && this.holdsDraft(sessionId, agent)) throw inputBusy(DRAFT_WOULD_MIX)
        }
        let typedSince: number | undefined
        let isUnderQuote = false
        /** Right after `beforeWrite`, which leaves the screen read: nothing is waited for between the last check and the key. */
        const refuseNewQuestion = (text: string): void => {
            if (typedSince !== undefined) this.checkUncovered(sessionId, agent, typedSince, hadWindow || !knowsScreen)
            else if (!hadWindow && knowsScreen && this.showsWindow(sessionId, agent)) throw windowOpen()
            if (hadQuestion || !knowsScreen) return
            const asked = written
                ? this.deps.mirror.showsAwaitingInput(sessionId, 'guard', text, { agent: agent ?? this.agentOf(sessionId) }) ||
                    (isUnderQuote && this.deps.hookStatus(sessionId)?.awaitingInput === true)
                : asks(sessionId)
            if (asked) throw newQuestion()
            if (!written) isUnderQuote = quotesPass && this.deps.mirror.showsAwaitingInput(sessionId)
        }
        const mixed = (text: string): boolean =>
            !!finalCheck.refuseDraft && !input.appLine && input.noticeSince === undefined && typedSince !== undefined &&
            this.deps.terminals.personTypedSince?.(sessionId, typedSince) &&
            hasExtraWords(this.promptBox(sessionId, agent ?? this.agentOf(sessionId)), text)
        let unsent = ''
        let submitted = true
        if (input.text !== undefined) {
            const submit = input.submit !== false
            let text = submit ? input.text.replace(/[\r\n]+$/, '') : input.text
            const kind = agent ?? this.agentOf(sessionId)
            const bot = input.botPreamble && submit ? this.botOwingPreamble(sessionId, text) : null
            if (!bot && input.botPreamble && submit && input.otherwise !== undefined) text = input.otherwise
            if (kind === 'opencode') requireOpenCodeBody(text)
            if (bot) {
                text = withBotPreamble(bot, text)
                if (text.length > MAX_TEXT_LENGTH) throw new ControlApiError(413, BOT_PREAMBLE_TOO_LONG_CODE, botPreambleTooLong(text.length - MAX_TEXT_LENGTH))
                this.preambleClaims.add(sessionId)
            }
            try {
                let recordedText = text
                const notice = input.noticeSince !== undefined && (kind === 'codex' || kind === 'claude')
                const interrupted = () => input.noticeSince !== undefined && this.deps.terminals.noticeInterruptedSince(sessionId, input.noticeSince)
                const placeholdersBefore = !notice && text.length > 0 && submit ? await this.pastePlaceholders(sessionId, kind) : 0
                if (text.length > 0) {
                    await this.settleAfterEscape(sessionId)
                    if (!await this.lookOnceSettled(sessionId, kind, ready, () => beforeWrite(text))) throw terminalUsed()
                    refuseNewQuestion(text)
                    stillAllowed()
                    this.refuseUnwanted(sessionId, finalCheck, agent)
                    if (interrupted() || (input.appLine && this.deps.terminals.noticeInterruptedSince(sessionId, received.at))) throw inputBusy(DRAFT_WOULD_MIX)
                    if (notice && noticeBox(this.promptBox(sessionId, kind), text, kind) !== 'empty') throw screenBehind(false)
                    const shell = kind === 'opencode' && !/[\r\n]/.test(text) && text.startsWith('!')
                    if (shell) {
                        // Even forced input must not turn a question or a person's draft into a shell command.
                        if (!knowsScreen) throw screenBehind(false)
                        if (hadQuestion || this.deps.mirror.showsAwaitingInput(sessionId)) throw newQuestion()
                        if (this.showsWindow(sessionId, kind)) throw windowOpen()
                        if (this.deps.mirror.opencodeInput(sessionId)?.typed !== '') throw inputBusy(DRAFT_WOULD_MIX)
                    }
                    // End a mention before Enter can select it. Keep unsent drafts editable.
                    const mention = kind === 'opencode' && submit && !shell && /(?:^|\s)@\S*$/.test(text)
                    if (mention && this.deps.mirror.bracketedPaste(sessionId)) recordedText += ' '
                    const encoded = this.encodeText(sessionId, recordedText, !!input.checkCronTarget, kind, shell)
                    typedSince = performance.now()
                    const since = typedSince
                    const box = this.promptBox(sessionId, kind)
                    if (submit && !box?.typed.trim() && !box?.hiddenAbove) {
                        this.typing.set(sessionId, { words: recordedText, isUntouched: () => !this.deps.terminals.personTypedSince?.(sessionId, since) })
                    }
                    write(encoded)
                    typed = true
                    if (!submit) unsent = text
                }
                let idleDraft = false
                let enterAt = 0
                let atEnter: OpenCodeAtEnter | undefined
                /** Over a dropped link the screen stays as it was, which reads like an input that was taken. */
                const requireHeard = async (): Promise<void> => {
                    const asked = own.remote && text.trim() ? this.deps.terminals.arrivedAtHost?.(sessionId) : null
                    if (!asked) return
                    let heard = false
                    void asked.then((arrived) => { heard = arrived })
                    const until = Date.now() + SUBMIT_CONFIRM_MS
                    while (!heard && Date.now() < until) await sleep(SUBMIT_GONE_POLL_MS)
                    if (!heard || this.deps.remoteInputRefusal?.(sessionId)) throw new HostUnheardError()
                }
                const pressEnter = async (retry = false, completed?: string, guard?: () => boolean): Promise<boolean> => {
                    if (retry && (notice || kind === 'opencode')) await requireHeard()
                    if (notice) {
                        const front = await this.lookBeforeWrite(sessionId, async () => guard
                            ? await this.deps.terminals.foregroundProgram(sessionId) === input.noticeDraft?.program
                            : this.noticeCanProceed(sessionId))
                        if (front !== 'ready' || this.deps.mirror.hasExited(sessionId)) return false
                    } else await beforeWrite()
                    // No await between the last screen, question and human-input checks and the write.
                    refuseNewQuestion(text)
                    stillAllowed()
                    if (text.length === 0) this.refuseUnwanted(sessionId, finalCheck, agent)
                    if (interrupted() || mixed(text)) return false
                    if (notice && retry && noticeBox(this.promptBox(sessionId, kind), text, kind) !== 'exact') return false
                    if (guard && !guard()) return false
                    if (!retry && (kind === 'claude' || kind === 'codex') && !text.trimStart().startsWith('/')) {
                        const box = this.promptBox(sessionId, kind)
                        idleDraft = !!box && !box.clipped && !box.hiddenAbove && holdsOnly(box, text) &&
                            this.deps.mirror.screenStatus?.(sessionId).busy === false
                    }
                    if (retry && kind === 'opencode') {
                        if (!knowsScreen) throw submissionUnknown()
                        this.checkOpenCodeEnter(sessionId, text, typedSince ?? 0, completed)
                    }
                    if (!retry) enterAt = Date.now()
                    write('\r')
                    if (!text || text.startsWith('/')) this.commandAt.set(sessionId, performance.now())
                    if (!retry && kind === 'opencode') atEnter = this.openCodeAtEnter(sessionId, text)
                    await requireHeard()
                    return true
                }
                if (submit) {
                    await sleep(submitDelay(text.length))
                    if (notice) {
                        const recorded = () => own.cliSessionId && !own.remote
                            ? this.recordedAfterEnter(sessionId, own.cliSessionId, kind, text, enterAt) : Promise.resolve(false)
                        const result = await this.submitNotice(sessionId, text, kind, interrupted, pressEnter, recorded)
                        if (result === 'stranded' && input.noticeDraft && !own.remote) {
                            const mark = this.deps.terminals.inputMark?.(sessionId)
                            if (mark) input.noticeDraft.retry = this.noticeRetry(sessionId, text, kind, input.noticeDraft, {
                                mark, conversation: own.cliSessionId, interrupted, released, recorded,
                                enter: guard => pressEnter(true, undefined, guard)
                            })
                        }
                        stillAllowed()
                        if (result === 'unknown' || this.deps.mirror.hasExited(sessionId)) throw submissionUnknown()
                        submitted = result === 'sent'
                    } else {
                        const conversation = !own.remote && !keys.length && !input.force && !input.checkCronTarget ? own.cliSessionId : undefined
                        submitted = await pressEnter()
                        if (submitted && text.length > 0) {
                            try {
                                submitted = await this.confirmSubmitted(sessionId, text, pressEnter, placeholdersBefore, kind, { idleDraft, requireHeard, atEnter })
                            } catch (error) {
                                if (!(error instanceof ControlApiError) || error.code !== OUTCOME_UNKNOWN_CODE || !conversation ||
                                    !await this.recordedAfterEnter(sessionId, conversation, kind, recordedText, enterAt)) throw error
                                submitted = true
                            }
                        }
                        if (!submitted && mixed(text)) return false
                    }
                    // a shell in front now: the box is empty because the agent ended, which does not say it took the text
                    if (input.requireForeground === 'not-shell' && await this.shellLeft(sessionId, command)) throw agentEnded()
                }
            } catch (error) {
                if (typed && input.noticeSince !== undefined) {
                    this.noteWorkInput(sessionId)
                    throw inputStopped(OUTCOME_UNKNOWN_CODE, 'Could not confirm submission of the notice. Check the input box.', true)
                }
                if (typed && input.checkCronTarget &&
                    (error instanceof CronChangedError || (error instanceof ControlApiError && error.status === 409))) {
                    throw new CronChangedError('typed')
                }
                throw error
            } finally {
                if (bot) this.preambleClaims.delete(sessionId)
            }
            if (typed && input.noticeSince !== undefined && !submitted) this.noteWorkInput(sessionId)
            if (bot && submitted) {
                // still owed on record: the next message finds the conversation begun, and settles it then
                try { this.settleBotPreamble(sessionId) } catch (error) { console.warn('[control-api] could not record the bot preamble', error) }
            }
        }

        for (const key of keys) {
            await sleep(KEY_GAP_MS)
            // Escape followed by any key would read as Alt+key, not two presses.
            // Escape twice stays fast: Claude Code reads a double Escape as its own gesture.
            if (key !== ESCAPE) await this.settleAfterEscape(sessionId)
            await beforeWrite('', input.requireForeground === 'not-shell')
            // the first keys after text that was not submitted are for that text; what a key opened, the next ones answer
            if (unsent) refuseNewQuestion(unsent)
            if (key === '\r' && unsent && mixed(unsent)) return false
            const isLate = (typedSince ?? received.at) <= (this.cardAnsweredAt.get(sessionId) ?? 0)
            if (isLate || this.typing.get(sessionId) === 'card') {
                throw inputStopped('awaiting_input', `The question on the screen ${isLate ? 'was' : 'is being'} answered on its Chat card${written ? ', so the keys after what was already typed were not pressed' : '. Nothing was typed'}. Read the screen before you send keys again.`, written)
            }
            this.typing.set(sessionId, 'keys')
            write(key)
            if (key === '\r') this.commandAt.set(sessionId, performance.now())
            unsent = unsent && EDITS_THE_LINE.test(key) ? unsent + key.trim() : ''
        }

        return submitted
    }

    private agentOf(sessionId: string): string | undefined {
        const session = this.findSession(sessionId)?.session
        return session?.cliToolName ?? this.deps.pendingAgent?.(sessionId)
            ?? session?.remote?.conversation?.agent
            ?? agentOfCommand(session?.remote?.command ?? session?.initialCommand) ?? undefined
    }

    private holdsDraft(sessionId: string, agent: string | undefined): boolean {
        return !!this.promptBox(sessionId, agent ?? this.agentOf(sessionId))?.typed.trim()
    }

    /** Text in the input box on the current mirror. Callers near a write must flush it first. */
    private boxHoldsText(sessionId: string, agent: string | undefined): boolean {
        const box = this.promptBox(sessionId, agent)
        return !!box?.typed.trim() || (box?.clipped === true && agent !== 'codex' && agent !== 'opencode')
    }

    /** Text a close would lose. A session with no agent, or whose terminal exited, has none. Same mirror rule. */
    hasDraft(sessionId: string, agent: string | undefined): boolean {
        return !!agent && !this.deps.mirror.hasExited(sessionId) && this.boxHoldsText(sessionId, agent)
    }

    /** refuseDraft: text left in the input box → 409 input_busy. stillWanted false → 409 superseded. Reads the mirror as flushed. */
    private refuseUnwanted(sessionId: string, input: Pick<SendInputInput, 'refuseDraft' | 'stillWanted'>, agent?: string, written = false): void {
        if (input.refuseDraft && this.boxHoldsText(sessionId, agent ?? this.agentOf(sessionId))) throw inputBusy(DRAFT_WOULD_MIX)
        if (input.stillWanted && !input.stillWanted()) {
            throw inputStopped('superseded', 'A newer request replaced this one before it was sent.', written)
        }
    }

    private refuseRemote(sessionId: string, written: boolean): void {
        const refusal = this.deps.remoteInputRefusal?.(sessionId)
        if (refusal) throw inputStopped(refusal === REMOTE_AGENT_STARTING ? AGENT_STARTING_CODE : 'remote_disconnected', refusal, written)
    }

    /** What decides a key is read from the mirror: one that is behind the terminal decides nothing. */
    private async requireCaughtUp(sessionId: string, written: boolean): Promise<void> {
        if ((await this.deps.mirror.flush(sessionId)) === false) throw screenBehind(written)
    }

    /**
     * The screen and the program in front, both as they are when this returns: asking `ps` takes a while, and what the
     * terminal printed meanwhile is read before a key goes.
     */
    private async lookBeforeWrite(sessionId: string, programStands: () => Promise<boolean>): Promise<'ready' | 'behind' | 'program'> {
        for (let look = 1; ; look++) {
            if ((await this.deps.mirror.flush(sessionId)) === false) return 'behind'
            if (look > LOOKS_BEFORE_WRITE) return 'ready'
            if (!(await programStands())) return 'program'
            if (!this.deps.mirror.isBehind?.(sessionId)) return 'ready'
        }
    }

    private write(sessionId: string, data: string, begun: boolean): boolean {
        this.refuseRemote(sessionId, begun)
        const written = this.deps.terminals.writeInput(sessionId, data, 'control')
        if (data === ESCAPE) this.lastEscapeAt.set(sessionId, Date.now())
        return written !== false
    }

    private async settleAfterEscape(sessionId: string): Promise<void> {
        const since = Date.now() - (this.lastEscapeAt.get(sessionId) ?? 0)
        if (since < ESCAPE_SETTLE_MS) await sleep(ESCAPE_SETTLE_MS - since)
    }

    private promptBox(sessionId: string, agent = this.findSession(sessionId)?.session.cliToolName ?? this.deps.pendingAgent?.(sessionId)): ReturnType<TerminalMirror['inputBox']> {
        if (agent === 'opencode') return this.deps.mirror.opencodeInput(sessionId)
        if (agent === 'codex') return this.deps.mirror.codexInput(sessionId)
        return this.deps.mirror.inputBox(sessionId)
    }

    /** null: the program reads no keys yet — no input box drawn, no bracketed paste asked for. */
    private async pastePlaceholders(sessionId: string, agent?: string): Promise<number | null> {
        await this.deps.mirror.flush(sessionId)
        const box = this.promptBox(sessionId, agent)
        return box || this.deps.mirror.bracketedPaste(sessionId) ? countPastePlaceholders(box?.typed ?? '') : null
    }

    /** Match the check before typing the notice. Only a known shell stops it. */
    private async noticeCanProceed(sessionId: string): Promise<boolean> {
        if (this.requireSession(sessionId).session.remote) {
            const reader = await this.deps.remoteForegroundReader?.(sessionId, FOREGROUND_READ_MS).catch(() => null)
            return reader !== 'shell'
        }
        return (await this.frontIsShell(sessionId)) !== true
    }

    private noticeRetry(sessionId: string, text: string, agent: string, draft: NoticeDraft, attempt: {
        mark: string
        conversation?: string
        interrupted(): boolean
        released(): boolean
        recorded(): Promise<boolean>
        enter(guard: () => boolean): Promise<boolean>
    }): NoticeRetry {
        const { terminals, mirror } = this.deps
        return active => this.inTypingLane(sessionId, async () => {
            const unchanged = () => active() && !attempt.released() && !attempt.interrupted() && terminals.inputMark(sessionId) === attempt.mark &&
                !mirror.hasExited(sessionId) && this.agentOf(sessionId) === agent && !this.firstPromptUnderway(sessionId) &&
                this.findSession(sessionId)?.session.cliSessionId === attempt.conversation
            const intact = () => {
                if (!unchanged() || mirror.asksQuestion(sessionId) || mirror.showsAwaitingInput(sessionId)) return false
                const box = this.promptBox(sessionId, agent)
                return !!box && noticeBox(box, text, agent) === 'exact' &&
                    (box.typedWithCuts !== undefined || box.typed === text.replace(/\s+/g, ' ').trim())
            }
            const idle = () => {
                const hook = this.deps.hookStatus(sessionId)
                return draft.chatIdle() && !mirror.screenStatus(sessionId).busy && !hook?.awaitingInput &&
                    !hookSaysRunning(hook, { idleBox: false }, Date.now()) &&
                    Date.now() - (mirror.lastScreenChangeAt(sessionId) ?? mirror.lastOutputAt(sessionId)) >= draft.quietMs
            }
            if (!unchanged()) return 'stop'
            if (await attempt.recorded()) return 'sent'
            if (await mirror.flush(sessionId) === false || !intact()) return 'stop'
            if (!idle()) return 'wait'
            let entered = false
            const enter = async () => {
                entered = await attempt.enter(() => intact() && idle())
                return entered
            }
            try {
                const outcome = await this.submitNotice(sessionId, text, agent, attempt.interrupted, enter, attempt.recorded, true)
                if (!entered) return 'stop'
                if (outcome === 'unknown' || attempt.released() || mirror.hasExited(sessionId)) return 'unknown'
                return outcome === 'sent' ? 'sent' : 'stop'
            } catch {
                return entered ? 'unknown' : 'stop'
            }
        })
    }

    /** A paste can wrap, fold or scroll out of view. That can delay the first Enter, never veto it.
     * A second Enter needs continuous proof of the exact draft. Never type the body again. */
    private async submitNotice(
        sessionId: string, text: string, agent: string, interrupted: () => boolean,
        enter: (retry: boolean) => Promise<boolean>, recorded: () => Promise<boolean>, lastTry = false
    ): Promise<'sent' | 'left' | 'stranded' | 'unknown'> {
        let sawDraft = false
        const read = async () => {
            await this.requireCaughtUp(sessionId, true)
            const box = this.promptBox(sessionId, agent)
            sawDraft ||= !!(box?.typed.trim() || box?.clipped || box?.hiddenAbove)
            return noticeBox(box, text, agent)
        }
        const until = Date.now() + SUBMIT_CONFIRM_MS
        let state = await read()
        if (lastTry && state !== 'exact') return 'unknown'
        while (agent === 'codex' && state !== 'exact' && state !== 'fold' && Date.now() < until) {
            if (interrupted()) return 'unknown'
            await sleep(SUBMIT_GONE_POLL_MS)
            state = await read()
        }
        let continuous = state === 'exact'
        let retryable = continuous
        for (let attempt = 0; attempt <= (lastTry ? 0 : SUBMIT_RETRIES); attempt++) {
            if (!(await enter(attempt > 0))) return 'unknown'
            const deadline = Date.now() + SUBMIT_CONFIRM_MS
            let empty = false
            let expired = false
            for (;;) {
                state = await read()
                // Background work can start while the notice is still in the box.
                const busy = this.deps.mirror.screenStatus(sessionId).busy
                const draftRemains = state === 'exact' || state === 'fold'
                if ((!expired && busy && !draftRemains) || (sawDraft && state === 'empty' && empty)) {
                    return await this.noticeCanProceed(sessionId) ? 'sent' : 'unknown'
                }
                if (interrupted()) return 'unknown'
                empty = state === 'empty'
                if (state !== 'exact') continuous = false
                if (busy || !continuous) retryable = false
                if (expired && (!sawDraft || !empty)) break
                const due = Date.now() + SUBMIT_CONFIRM_POLL_MS
                await sleep(SUBMIT_CONFIRM_POLL_MS)
                const lateMs = Date.now() - due
                const late = lateMs >= SUBMIT_CONFIRM_POLL_MS
                if (late) appLog.event('notice-poll-late', { lateMs })
                if (lateMs > NOTICE_MAX_POLL_DELAY_MS) break
                if (!expired && Date.now() >= deadline) {
                    const missedPoll = late && due < deadline
                    if (!missedPoll) break
                    expired = true
                }
            }
            if ((state === 'exact' || state === 'fold') && await recorded()) return 'sent'
            if (!retryable) break
        }
        if (continuous && state === 'exact') return 'stranded'
        return state === 'exact' || state === 'fold' ? 'left' : 'unknown'
    }

    /** A fast question can cover the composer before the first empty frame. Only a new, matching
     * user turn on this Mac can confirm it. A remote clock cannot be compared with our Enter. */
    private async recordedAfterEnter(sessionId: string, conversation: string, agent: string | undefined, text: string, enterAt: number): Promise<boolean> {
        if (!this.deps.conversationSnapshot || !enterAt || !agent || text.trimStart().startsWith('/')) return false
        try {
            const snapshot = await this.deps.conversationSnapshot(sessionId, 4)
            const current = this.findSession(sessionId)?.session
            if (snapshot.unavailable || snapshot.remoteHost || snapshot.agent !== agent || snapshot.conversationId !== conversation ||
                current?.cliSessionId !== conversation || current.remote) return false
            const user = snapshot.turns.findLast(turn => turn.role === 'user')
            const part = user?.parts[0]
            const recordedAt = user?.ts ? Date.parse(user.ts) : 0
            return recordedAt > enterAt && recordedAt <= Date.now() && user?.parts.length === 1 && part?.kind === 'text' && part.text === text
        } catch {
            return false
        }
    }

    /** A window over OpenCode's input takes the text and the keys meant for it. One started by hand has no agent name yet. */
    private showsWindow(id: string, agent = this.agentOf(id)): boolean {
        return (agent === 'opencode' || agent === undefined) && this.deps.mirror.opencodeWindow?.(id) === true
    }

    /**
     * Waits until what was clicked or typed in OpenCode's terminal before the text was received shows on the screen,
     * then runs `look`, the last checks before text is typed. False: do not type. Someone used the terminal after that,
     * so the input may hold their words or belong to another conversation, or what they did just before it opened one.
     */
    private async lookOnceSettled(id: string, agent: string | undefined, received: Received, look: () => Promise<void>): Promise<boolean> {
        const { terminals } = this.deps
        const hands = agent === 'opencode' || this.showsWindow(id, agent)
        const used = (since: number): boolean => hands &&
            (terminals.mouseButtonSince?.(id, since) === true || terminals.noticeInterruptedSince?.(id, since) === true)
        while (!used(received.at) && used(performance.now() - (this.showsWindow(id, agent) ? WINDOW_CLOSE_MS : HANDS_SETTLE_MS))) {
            await sleep(SUBMIT_GONE_POLL_MS)
        }
        if (used(received.at)) return false
        await look()
        // a /new or a tab someone used just before; one an Enter of ours may have opened since is where the next text belongs
        const before = used(Math.max(received.at - WINDOW_CLOSE_MS, this.commandAt.get(id) ?? 0)) && received.conversation
        return !used(received.at) && (!before || this.received(id).conversation === before)
    }

    private stillOpening(id: string): boolean {
        return !this.deps.terminals.hasTerminal(id) || (this.reopening.has(id) && !this.deps.mirror.showsComposer(id))
    }

    private received(id: string): Received {
        const session = this.findSession(id)?.session
        return { at: performance.now(), conversation: session?.remote?.conversation?.id ?? session?.cliSessionId }
    }

    /** Text is in the input: before each Enter, called after the last flush without yielding before the write. */
    private checkUncovered(id: string, agent = this.agentOf(id), typedSince: number, hadWindow = false): void {
        // A press or a release can open a window over the input, and a late screen does not show it yet.
        if (agent === 'opencode' && this.deps.terminals.mouseButtonSince?.(id, typedSince)) {
            throw submissionUnknown('The mouse was used in the terminal after the text was typed, so Enter was not pressed after that. Check the input box.')
        }
        if (!hadWindow && this.showsWindow(id, agent)) {
            throw submissionUnknown('A window opened over the input after the text was typed, so Enter was not pressed after that. Close it, then check the input box.')
        }
    }

    /** Called after the last flush, without yielding before the write. */
    private checkOpenCodeEnter(id: string, text: string, since: number, completed?: string): void {
        const box = this.promptBox(id, 'opencode')
        if (!completed) return checkOpencodeRetry(box, text)
        if (box?.completedCommand !== completed || this.deps.mirror.showsAwaitingInput(id) ||
            this.deps.terminals.noticeInterruptedSince?.(id, since)) {
            throw submissionUnknown('The command or screen changed after completion. Check the input box.')
        }
    }

    /** The prompt left the input after Enter; if it never did, Enter is pressed again (a lost Enter, T19 · T305). */
    private async confirmSubmitted(
        sessionId: string, text: string, pressEnter: (retry: boolean, completed?: string) => Promise<boolean | void>,
        placeholdersBefore: number | null = 0, agent?: string,
        { plainLoop, idleDraft = false, requireHeard, atEnter }: { plainLoop?: string[]; idleDraft?: boolean; requireHeard?: () => Promise<void>; atEnter?: OpenCodeAtEnter } = {}
    ): Promise<boolean> {
        const head = text.replace(/\s+/g, ' ').trim().slice(0, SUBMIT_HEAD_CHARS)
        if (!head) return true
        const covered = () => submissionUnknown(SUBMISSION_COVERED)
        // the first Enter is out: a later one that is withheld leaves it open whether that one took
        const pressAgain = (completed?: string): Promise<boolean | void> => pressEnter(true, completed).catch((error: unknown) => {
            if (error instanceof ControlApiError && error.code === 'awaiting_input') throw covered()
            throw error instanceof ControlApiError && error.code === SCREEN_BEHIND_CODE ? submissionUnknown() : error
        })
        const kind = agent ?? this.findSession(sessionId)?.session.cliToolName ?? this.deps.pendingAgent?.(sessionId)
        // the stored tool name outlives the agent: with only the shell left in front, a command is a shell command
        const boxRead = (kind === 'claude' || kind === 'codex') && (await this.frontIsShell(sessionId)) !== true
        const pictureInPrompt = boxRead && kind === 'claude' && isInputPhotoPath(text.trim().split(/\r?\n/)[0].trim())
        let started = placeholdersBefore !== null
        const slashMenu = () => boxRead && started && head.startsWith('/')
        const input = async (): Promise<ReturnType<TerminalMirror['inputBox']>> => {
            if ((await this.deps.mirror.flush(sessionId)) === false) throw submissionUnknown()
            // A question can hide a draft. Codex even marks the selected option with its input glyph.
            // A slash command in a running Claude or Codex can itself open the panel.
            const box = this.promptBox(sessionId, kind)
            if ((boxRead || kind === 'opencode') && !slashMenu() && this.deps.mirror.showsAwaitingInput(sessionId, 'guard', text, { agent: kind })) {
                if (boxRead && box && holdsOnly(box, text)) {
                    throw inputStopped('awaiting_input', 'A question appeared and the text is still in the input box. Enter was not pressed again.', true)
                }
                throw covered()
            }
            return box
        }
        const holds = (box: ReturnType<TerminalMirror['inputBox']>): boolean =>
            box !== null && (holdsWords(box, head) || countPastePlaceholders(box.typed) > (placeholdersBefore ?? 0))
        if (kind === 'opencode') {
            return this.confirmOpencodeSubmitted(sessionId, text, input, holds, pressAgain, atEnter)
        }
        let retryUnsafe = false
        let workStarted = false
        const readBox = async (): Promise<'in' | 'gone' | 'unread'> => {
            const box = await input()
            // An agent whose box this app reads and that shows none now: gone only when the screen moved on — a turn
            // working or a `/` command's panel (not from an agent still starting).
            // A blank or unread screen proves nothing, and Enter is not pressed into it again.
            if (box === null) {
                if (!boxRead || slashMenu() || this.deps.mirror.screenStatus(sessionId).busy) return 'gone'
                if (plainLoop) {
                    const rows = this.deps.mirror.screen(sessionId)
                    const echo = `> ${head}`
                    if (rows.at(-1)?.trim() === '>' && rows.some((row, i) => row !== plainLoop[i] && row.trimStart().startsWith(echo))) return 'gone'
                }
                return 'unread'
            }
            started = true
            // A newly busy agent and the visible, emptied draft are independent evidence of submission.
            workStarted = idleDraft && boxRead && !box.clipped && !box.hiddenAbove && !box.typed.trim() &&
                this.deps.mirror.screenStatus(sessionId).busy
            const tail = showsTailOf(box, text)
            const picture = pictureInPrompt && /\[Image #\d+\]/.test(box.typed)
            // A photo marker can be someone else's draft and cannot justify another Enter.
            // A collapsed paste (including one with a trailing newline swallowed by Codex)
            // still occupies the box. Its character count cannot prove whose text is there.
            retryUnsafe ||= picture || tail || (kind === 'codex' && box.typed.includes('[Pasted Content '))
            return picture || tail ? 'unread' : holds(box) ? 'in' : 'gone'
        }
        const goneTwice = async (): Promise<boolean> => {
            if ((await readBox()) !== 'gone') return false
            if (workStarted) return true
            await sleep(SUBMIT_CONFIRM_POLL_MS)
            return (await readBox()) === 'gone'
        }
        for (let attempt = 0; attempt <= SUBMIT_RETRIES; attempt++) {
            const deadline = Date.now() + SUBMIT_CONFIRM_MS
            while (Date.now() < deadline) {
                if (await goneTwice()) return true
                await sleep(SUBMIT_CONFIRM_POLL_MS)
            }
            if (attempt === SUBMIT_RETRIES) break
            await requireHeard?.()
            // read again: the screen may have gone unread or asked since the last look
            if ((await readBox()) !== 'in' || retryUnsafe) continue
            console.warn(`[control-api] prompt still in the input box of ${sessionId}; pressing Enter again`)
            if ((await pressAgain()) === false) return false
        }
        return goneTwice()
    }

    private openCodeAtEnter(sessionId: string, text: string): OpenCodeAtEnter {
        return { at: performance.now(), undo: text === '/undo' && !this.openCodeRevertShown(sessionId) }
    }

    private openCodeRevertShown(sessionId: string): boolean {
        return this.deps.mirror.screen(sessionId).some((line, index, rows) =>
            /^\s*┃\s+\d+ messages? reverted\s*$/.test(line) && /^\s*┃\s+ctrl\+x r or \/redo to restore\s*$/.test(rows[index + 1] ?? ''))
    }

    /**
     * OpenCode 2.5.1 empties its input on Enter and, when the turn ends before an answer, puts the prompt back about
     * 300ms later (QA 12-17 e901c83a): an input seen drawn and empty twice in a row took the Enter, and the prompt
     * coming back is not a lost Enter — pressing again sent it once more. Other words in the input are the next draft,
     * unless ours can change there (a command, a shell line, a mention). No input drawn (null, a redraw) is not
     * «empty». A missing input at the retry deadline also cannot justify another Enter.
     */
    private async confirmOpencodeSubmitted(
        sessionId: string, text: string,
        input: () => Promise<ReturnType<TerminalMirror['inputBox']>>,
        holds: (box: ReturnType<TerminalMirror['inputBox']>) => boolean,
        pressEnter: (completed?: string) => Promise<boolean | void>,
        atEnter = this.openCodeAtEnter(sessionId, text)
    ): Promise<boolean> {
        const command = /^\/\S+$/.test(text)
        const ours = text.replace(/\s/g, '')
        const plain = !/^[/!]/.test(ours) && !/@\S*$/.test(text.trimEnd())
        const isNextDraft = (box: NonNullable<ReturnType<TerminalMirror['inputBox']>>): boolean => {
            const shown = box.typed.replace(/\s/g, '')
            return plain && !holds(box) && !ours.includes(shown) && !shown.includes(ours.slice(-SUBMIT_HEAD_CHARS))
        }
        const started = Date.now()
        const read = async () => {
            const box = await input()
            if (command && this.deps.terminals.noticeInterruptedSince?.(sessionId, atEnter.at)) throw submissionUnknown()
            return box
        }
        attempts: for (let attempt = 0; attempt <= SUBMIT_RETRIES; attempt++) {
            const deadline = Date.now() + SUBMIT_CONFIRM_MS
            let emptyLooks = 0
            let sawDraft = false
            let completion: string | undefined
            while (Date.now() < deadline) {
                const box = await read()
                if (box !== null) {
                    if (box.typed === '') {
                        // With slow output we may still see the empty prompt from before typing.
                        // Once we see the draft, two empty reads suffice even for a bare path.
                        const settled = !command || sawDraft || Date.now() - started >= 2 * SUBMIT_CONFIRM_POLL_MS
                        if (++emptyLooks >= 2 && settled) return true
                    } else if (isNextDraft(box)) {
                        if (++emptyLooks >= 2 && Date.now() - started >= 2 * SUBMIT_CONFIRM_POLL_MS) return true
                    } else {
                        // A different draft alone could be another completion. Require
                        // OpenCode's new revert notice and never resubmit a restored command.
                        if (atEnter.undo && this.openCodeRevertShown(sessionId)) {
                            if (box.typed.startsWith('/')) throw submissionUnknown()
                            return true
                        }
                        const word = box.completedCommand
                        if (completion) {
                            if (emptyLooks || word !== completion) throw submissionUnknown()
                            if ((await pressEnter(completion)) === false) return false
                            continue attempts
                        }
                        sawDraft = true
                        emptyLooks = 0
                        // /rot can become /ops/rotate. Re-read after the screen settles:
                        // /etc/hosts also looks like a completion until the first Enter clears it.
                        if (command && attempt === 0 && word &&
                            (word.startsWith(text) || word.slice(word.lastIndexOf('/')).startsWith(text))) {
                            completion = word
                            await sleep(SUBMIT_CONFIRM_POLL_MS)
                            continue
                        }
                    }
                }
                await sleep(SUBMIT_GONE_POLL_MS)
            }
            const last = await read()
            // A native rejection with the exact original draft is proof of non-submission.
            // Return the words to Chat without pressing Enter on an autocomplete menu.
            if (sawDraft && last?.unmatchedCommand === text) return false
            checkOpencodeRetry(sawDraft ? last : null, text)
            if (attempt === SUBMIT_RETRIES) break
            console.warn(`[control-api] prompt still in the input box of ${sessionId}; pressing Enter again`)
            if ((await pressEnter()) === false) return false
        }
        return false
    }

    private async frontIsShell(sessionId: string): Promise<boolean | null> {
        if (typeof this.deps.terminals.foregroundProgram !== 'function') return null
        return (await this.deps.terminals.foregroundProgram(sessionId)) === null
    }

    /** On another machine's session this Mac's processes are only the connection (a /bin/sh that keeps ssh up): «cannot tell». */
    private async inFront(sessionId: string, command: string | undefined, expectedAgent?: ConversationAgent | null): Promise<InFront> {
        if (this.workspaces().some((workspace) => workspace.sessions.some((session) => session.id === sessionId && session.remote))) return null
        return this.deps.terminals.foregroundBotProcess(sessionId, command, expectedAgent)
    }

    /**
     * Asked of the Mac the session runs on: an agent that ended can leave its input box on screen. Before the first key
     * only; what was begun is then finished. `known`: no answer this time is a refusal too, which `force` lifts.
     */
    private async refuseShell(sessionId: string, { holdFromShell, force, askedBy = Infinity }: SendInputInput, letAgentStart: () => Promise<unknown>): Promise<ForegroundReader | null> {
        const remote = this.requireSession(sessionId).session.remote
        const withinMs = holdFromShell === 'known' ? Math.max(FOREGROUND_READ_MS, Math.min(KNOWN_WITHIN_MS, askedBy - Date.now())) : FOREGROUND_READ_MS
        const ask = async (): Promise<ForegroundReader | null> =>
            await (remote ? this.deps.remoteForegroundReader?.(sessionId, withinMs) : this.deps.terminals.foregroundReader?.(sessionId))?.catch(() => null) ?? null
        let reader = await ask()
        if (reader === 'shell' && !remote) {
            await letAgentStart()
            reader = await ask()
        }
        if (reader === 'shell') throw inputStopped('no_foreground', `The agent has ended: only a shell is in front in that session${remote ? ' on its Mac' : ''}.`, false)
        if (reader === null && holdFromShell === 'known' && !force) {
            throw inputStopped('foreground_unknown', `Could not tell what is in front in that session${remote ? ': its Mac did not say' : ''}. Nothing was typed. Read the screen; if the agent is there, pass force: true.`, false)
        }
        return reader
    }

    /** A shell certainly reads what is typed here (TerminalManager.isShellInput); «cannot tell» is not a yes. */
    private async shellLeft(sessionId: string, command: string | undefined): Promise<boolean> {
        return typeof ((await this.inFront(sessionId, command)) ?? '') === 'object'
    }

    /** The agent ended and left its shell. An agent stopped with Ctrl+Z is still the shell's child, and «cannot tell» is not a yes. */
    async onlyShellLeft(sessionId: string): Promise<boolean> {
        const { terminals } = this.deps
        return terminals.hasTerminal(sessionId) && !(await terminals.hasChildProcess(sessionId, true))
            && (await this.frontIsShell(sessionId)) === true
    }

    async waitForIdle(sessionId: string, input: WaitInput = {}, afterInput?: { generation: number }): Promise<ApiWaitResult> {
        // Only a new wait may take control. A release during submission ends the whole request.
        if (!afterInput) this.markAiControlled(sessionId, input.client)
        const generation = afterInput?.generation ?? this.controlGeneration(sessionId)
        const checkWait = (): TerminalSession => {
            const { session } = this.requireSession(sessionId)
            if (!session.aiControl || this.controlGeneration(sessionId) !== generation) {
                const advice = afterInput
                    ? 'Stop working in it. The input may already be in the terminal. Do not send it again unless the user asks.'
                    : 'Stop working in it unless the user asks you to continue.'
                throw new ControlApiError(
                    409,
                    'disconnected',
                    `This session was released while you were waiting, or its terminal was replaced by a new one. ${advice}`
                )
            }
            return session
        }
        if (afterInput) checkWait()
        const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 120_000, 0), MAX_WAIT_MS)
        const quietMs = Math.max(input.quietMs ?? DEFAULT_QUIET_MS, MIN_QUIET_MS)
        const started = Date.now()
        let sleptMs = 0
        const elapsed = (): number => Date.now() - started - sleptMs

        let timedOut = false
        let agentsRun = false
        for (;;) {
            const caughtUp = (await this.deps.mirror.flush(sessionId)) !== false
            const state = this.stateOf(checkWait(), quietMs)
            const quiet = state === 'idle' && caughtUp && elapsed() >= quietMs
            const late = elapsed() >= timeoutMs
            const atRest = quiet || (late && this.stateOf(checkWait(), DEFAULT_QUIET_MS) === 'idle')
            agentsRun = atRest && !!this.deps.mirror.showsRunningAgents?.(sessionId) && !this.deps.lastTurnError?.(sessionId) && await this.deps.terminals.claudeInFront(sessionId)
            if ((quiet && !agentsRun) || state === 'exited') break
            if (input.signal?.aborted) break
            if (late) {
                timedOut = true
                break
            }
            const before = Date.now()
            await sleep(WAIT_POLL_MS)
            const gap = Date.now() - before - WAIT_POLL_MS
            if (gap >= SLEPT_WHEN_POLL_LATE_BY_MS) sleptMs += gap
        }

        let output: ApiOutput
        try {
            output = await this.readOutput(sessionId, { lines: input.lines, mode: 'screen', client: input.client, controlledOnly: true })
        } finally {
            checkWait()
        }
        if (timedOut && agentsRun && output.session.state === 'idle') output.session.state = 'busy'
        // only a wait that saw the end, and whose caller is there for the answer, has read how the work ended
        if (!timedOut && !input.signal?.aborted) this.noteRead(sessionId, input.caller)
        return { ...output, timedOut, waitedMs: Date.now() - started, sleptMs }
    }

    /** `asked`: internal, never from the API. */
    focusSession(sessionId: string, client?: string, caller?: string, asked: Pick<ControlApiSessionChange, 'byPerson' | 'terminal'> = {}): ApiSession {
        const { workspace, session } = this.markAiControlled(sessionId, client)
        this.revealSession(sessionId)
        this.emit({ type: 'focus', workspaceId: workspace.id, sessionId, ...asked })
        return this.describe(workspace, session)
    }

    revealSession(sessionId: string): boolean {
        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (!session) continue
            if (!session.hidden) return false
            delete session.hidden
            this.deps.store.set('workspaces', workspaces)
            this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            return true
        }
        return false
    }

    hiddenSessionIds(): string[] {
        return this.workspaces().flatMap((w) => (w.sessions ?? []).filter((s) => s.hidden).map((s) => s.id))
    }

    /** Closes a background session that shows an unused input box and carries nothing of anyone's; false: kept. */
    async closeIfUntouched(sessionId: string): Promise<boolean> {
        if ((await this.deps.mirror.flush(sessionId)) === false) return false
        const session = this.findSession(sessionId)?.session
        if (
            !session?.hidden || [session.memo, ...(session.memoPages ?? [])].some((page) => page?.trim()) ||
            this.typingLanes.has(sessionId) || this.deps.hasOtherApiInput?.(sessionId, '') ||
            this.deps.mirror.hasExited(sessionId) || this.deps.mirror.showsAwaitingInput(sessionId) ||
            !this.deps.mirror.showsUnusedInputBox(sessionId)
        ) return false
        this.closeSession(sessionId)
        return true
    }

    private readonly hostFileFolders = new Map<string, { hostId: string; target: string; cwd: string }>()
    private readonly metadataReads = new Map<string, Set<string>>()
    private readonly metadataWrites = new Map<string, Promise<ApiSession>>()
    private readonly hostAiSeen = new Map<string, number>()
    private readonly memos = new HostMemos({
        workspaces: () => this.workspaces(),
        save: (workspaces) => this.deps.store.set('workspaces', workspaces),
        changed: (workspaceId, session, memoWritten) => this.emit({ type: 'updated', workspaceId, sessionId: session.id, session, ...(memoWritten ? { memoWritten } : {}) }),
        starred: (sessionId, stars) => this.deps.memoStarred?.(sessionId, stars),
        send: async (target, sessionId, memo) => {
            const host = this.metadataHost(target)
            if (!host) throw new ControlApiError(409, 'host_unavailable', 'The host is not enabled.')
            const dated = Buffer.from(JSON.stringify(memo))
            const body = dated.length > MEMO_SEND_MAX_BYTES ? Buffer.from(JSON.stringify({ ...memo, editedAt: undefined })) : dated
            if (body.length > MEMO_SEND_MAX_BYTES) return { status: 413, body: Buffer.alloc(0) }
            return this.forwardToHost(host.hostId, {
                method: 'POST', path: '/v1/sessions/' + encodeURIComponent(sessionId) + '/memo', body,
                contentType: 'application/json', client: 'host-sessions', ownMemo: true
            })
        },
        sending: (target, sessionId) => void this.metadataReads.get(target)?.add(sessionId)
    })
    private checkedStoredHostMarks = false

    private metadataHost(target: string): HostSessionsHost | undefined {
        return hostSessionsHosts(this.deps.remoteHosts?.() ?? []).find(host => host.target === target)
    }

    remoteFileSession(sessionId: string): RemoteFileSession | null {
        const remote = this.findSession(sessionId)?.session.remote
        if (!remote) return null
        const { host } = remote
        if (!remote.hostOwned) return { host, cwd: remote.cwd }
        const saved = this.hostFileFolders.get(sessionId)
        const current = saved?.target === host && saved.hostId === this.metadataHost(host)?.hostId
        return { host, hostOwned: true, cwd: current ? saved.cwd : undefined }
    }

    async refreshHostMetadata(target: string): Promise<void> {
        const host = this.metadataHost(target)
        if (!host || this.metadataReads.has(target)) return
        const skip = new Set([...this.metadataWrites.keys(), ...this.memos.sendingIds()])
        this.metadataReads.set(target, skip)
        try {
            const response = await this.forwardToHost(host.hostId, {
                method: 'GET', path: '/v1/sessions?scope=all&view=host-metadata', client: 'host-sessions'
            })
            if (response.status !== 200 || this.metadataHost(target)?.hostId !== host.hostId) return
            const rows: unknown = JSON.parse(response.body.toString())
            if (!Array.isArray(rows)) return
            const fresh = rows.filter(isHostMetadata).filter(row => !skip.has(row.id))
            this.mergeHostMetadata(target, fresh, { hostId: host.hostId, skip })
            this.memos.take(target, new Map(fresh.map(row => [row.id, isMemoPages(row.sharedMemo) ? row.sharedMemo : undefined])),
                new Map(fresh.flatMap(row => isEditTime(row.sharedMemoAt) ? [[row.id, row.sharedMemoAt]] : [])))
        } catch {
            return
        } finally {
            this.metadataReads.delete(target)
        }
    }

    async shareApiInput(sessionId: string, entry: ApiInputEntry): Promise<void> {
        const remote = this.findSession(sessionId)?.session.remote
        if (remote?.via !== 'daemon') return
        const host = this.metadataHost(remote.host)
        const macId = this.deps.macRunning?.()
        if (!host || !macId) return
        const { photoHash: _localPhotoHash, ...sharedEntry } = entry
        await this.forwardToHost(host.hostId, {
            method: 'POST', path: '/v1/sessions/' + encodeURIComponent(sessionId) + '/api-inputs',
            body: Buffer.from(JSON.stringify({ macId, entry: sharedEntry })), contentType: 'application/json',
            client: 'host-sessions', ownApiInput: true
        }).catch(() => undefined)
    }

    receiveApiInput(sessionId: string, body: Record<string, unknown>, client: string, forwarded: boolean): { ok: true } {
        const { macId } = body
        if (!forwarded || !client.startsWith('host-sessions@') || typeof macId !== 'string' || !macId ||
            !hostSessionsHosts(this.deps.remoteHosts?.() ?? []).some(host => this.deps.macRunning?.({ host: host.target }) === macId)) {
            throw new ControlApiError(403, 'forbidden', 'Only a listed Mac can report what it typed.')
        }
        if (this.requireSession(sessionId).session.remote) throw new ControlApiError(409, 'not_local', 'This session runs on another Mac.')
        const entry = readSharedApiInput(body.entry)
        if (!entry) throw new ControlApiError(400, 'bad_input', 'Expected the message hashes, time and sender.')
        if (!this.deps.receiveApiInput) throw new ControlApiError(503, 'unavailable', 'This Mac cannot record the sender.')
        this.deps.receiveApiInput(sessionId, entry)
        return { ok: true }
    }

    /** Who typed into a session that runs on `target`, as that Mac noted it; null when it did not answer (or is older). */
    async readHostApiInputs(target: string, sessionId: string): Promise<ApiInputEntry[] | null> {
        const host = this.metadataHost(target)
        if (!host) return null
        try {
            const response = await this.forwardToHost(host.hostId, {
                method: 'GET', path: '/v1/sessions/' + encodeURIComponent(sessionId) + '/api-inputs', client: 'host-sessions'
            })
            if (response.status !== 200) return null
            const entries = (JSON.parse(response.body.toString()) as { entries?: unknown } | null)?.entries
            return Array.isArray(entries) ? readApiInputEntries(entries) : null
        } catch {
            return null
        }
    }

    /** What the API typed into a session here: hashes, times and senders — never the words. */
    listApiInputs(sessionId: string): { sessionId: string; entries: ApiInputEntry[] } {
        this.requireSession(sessionId)
        const names = new Map(this.workspaces().flatMap((w) => w.sessions.map((s) => [s.id, s.name] as const)))
        const entries = (this.deps.apiInputs?.(sessionId) ?? []).map((entry) => {
            const fromName = (entry.from && names.get(entry.from)) || entry.fromName
            return { ...entry, ...(fromName ? { fromName } : {}) }
        })
        return { sessionId, entries }
    }

    private mergeHostMetadata(target: string, rows: IncomingHostMetadata[], poll?: { hostId: string; skip: ReadonlySet<string> }): void {
        const byId = new Map(rows.map(row => [row.id, row]))
        const now = Date.now()
        this.updateHostRows(session => {
            if (session.remote?.host !== target) return false
            const row = byId.get(session.id)
            if (poll && !poll.skip.has(session.id)) {
                const cwd = hostFileFolder(row?.fileCwd)
                if (cwd) this.hostFileFolders.set(session.id, { hostId: poll.hostId, target, cwd })
                else this.hostFileFolders.delete(session.id)
            }
            if (!row) return false
            if (row.aiControlled) this.hostAiSeen.set(session.id, now)
            else this.hostAiSeen.delete(session.id)
            const changed = applyHostMetadata(session, row)
            return applyHostHidden(session, row) || changed
        })
    }

    expireHostAiMarks(now = Date.now()): void {
        const checkMarks = !this.checkedStoredHostMarks || this.hostAiSeen.size > 0
        if (!checkMarks && !this.hostFileFolders.size) return
        const entries = this.deps.remoteHosts?.() ?? []
        if (this.hostFileFolders.size) {
            const targets = new Map(entries.map(entry => [entry.id, remoteHostDestination(entry.target)]))
            for (const [id, folder] of this.hostFileFolders) {
                if (targets.get(folder.hostId) !== folder.target) this.hostFileFolders.delete(id)
            }
        }
        if (!checkMarks) return
        this.checkedStoredHostMarks = true
        const enabled = new Set(hostSessionsHosts(entries).map(host => host.target))
        for (const [id, seen] of this.hostAiSeen) {
            if (now - seen >= HOST_AI_MAX_AGE_MS) this.hostAiSeen.delete(id)
        }
        this.updateHostRows(session => {
            if (!session.hostAiControl) return false
            if (this.hostAiSeen.has(session.id) && session.remote && enabled.has(session.remote.host)) return false
            this.hostAiSeen.delete(session.id)
            delete session.hostAiControl
            return true
        })
    }

    /** Another Mac's app, showing a session of this Mac, asks for its own window's size. */
    sizeForAnotherMac(sessionId: string, body: Record<string, unknown>, client: string, forwarded: boolean): SizeAnswer {
        this.requireSession(sessionId)
        const answer = this.deps.sizes?.().lend(sessionId, body.cols, body.rows, client, forwarded)
        if (!answer) throw new ControlApiError(503, 'unavailable', 'Sizes cannot be changed in this build.')
        if ('status' in answer) throw new ControlApiError(answer.status, answer.code, answer.message)
        return answer
    }

    private updateHostRows(update: (session: TerminalSession) => boolean): void {
        const workspaces = this.workspaces()
        const updates: ControlApiSessionEvent[] = []
        for (const workspace of workspaces) {
            for (const session of workspace.sessions) {
                if (!session.remote?.hostOwned || !update(session)) continue
                updates.push({ type: 'updated', workspaceId: workspace.id, sessionId: session.id, session: { ...session } })
            }
        }
        if (!updates.length) return
        this.deps.store.set('workspaces', workspaces)
        for (const update of updates) this.emit(update)
    }

    private async editHostSession(sessionId: string, target: string, action: 'rename' | 'labels', change: object, forwarded: boolean): Promise<ApiSession> {
        const host = this.metadataHost(target)
        if (!host) throw new ControlApiError(409, 'host_unavailable', 'Enable the remote CLI Manager host to edit this session.')
        if (forwarded) throw new ControlApiError(403, 'forwarded_call', 'A forwarded edit cannot be sent to another Mac.')
        const save = async (): Promise<ApiSession> => {
            const current = this.requireSession(sessionId).session.remote
            if (!current?.hostOwned || current.host !== target || this.metadataHost(target)?.hostId !== host.hostId) {
                throw new ControlApiError(409, 'host_changed', 'The host changed before the edit.')
            }
            const path = '/v1/sessions/' + encodeURIComponent(sessionId)
            const response = await this.forwardToHost(host.hostId, {
                method: 'POST', path: path + '/' + action, body: Buffer.from(JSON.stringify(change)),
                contentType: 'application/json', client: 'host-sessions'
            })
            if (response.status !== 200) throw new ControlApiError(response.status >= 400 ? response.status : 502, 'host_edit_failed', 'The host did not confirm the edit.')
            if (this.metadataHost(target)?.hostId !== host.hostId) throw new ControlApiError(409, 'host_changed', 'The host changed during the edit.')
            const unverified = new ControlApiError(502, 'host_read_failed', 'Could not verify the session after the edit. Check the host before retrying.')
            let row: unknown
            try {
                const read = await this.forwardToHost(host.hostId, { method: 'GET', path, client: 'host-sessions' })
                if (read.status !== 200) throw unverified
                row = JSON.parse(read.body.toString())
            } catch {
                throw unverified
            }
            const { remote } = this.requireSession(sessionId).session
            if (!isHostMetadata(row) || row.id !== sessionId) throw unverified
            if (!remote?.hostOwned || remote.host !== target || this.metadataHost(target)?.hostId !== host.hostId) throw unverified
            this.mergeHostMetadata(target, [row])
            return this.getSession(sessionId)
        }
        this.metadataReads.get(target)?.add(sessionId)
        const previous = this.metadataWrites.get(sessionId)
        const pending = previous ? previous.then(save, save) : save()
        this.metadataWrites.set(sessionId, pending)
        try {
            return await pending
        } finally {
            if (this.metadataWrites.get(sessionId) === pending) this.metadataWrites.delete(sessionId)
        }
    }

    async renameSession(sessionId: string, name: string, options: { forwarded?: boolean; workspaceId?: string } = {}): Promise<ApiSession> {
        const trimmed = name.trim().slice(0, MAX_NAME_LENGTH)
        if (!trimmed) throw new ControlApiError(400, 'bad_request', 'name must not be empty.')

        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (!session) continue
            if (options.workspaceId !== undefined && workspace.id !== options.workspaceId) break
            if (session.remote?.hostOwned) return this.editHostSession(sessionId, session.remote.host, 'rename', { name: trimmed }, !!options.forwarded)
            session.name = options.workspaceId === undefined ? trimmed : name
            this.deps.store.set('workspaces', workspaces)
            this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            return this.describe(workspace, session)
        }
        throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
    }

    /** Written on the phone: the windows are told. */
    setSessionMemo(sessionId: string, pages: string[]): boolean {
        return this.memos.write(sessionId, pages, { tell: true })
    }

    /** Written in a window; `morePages` and `seen` are absent from a caller that knows of page 1 only. */
    saveWindowMemo(sessionId: string, memo: string, morePages?: string[], seen?: string[], edit?: MemoEdit): boolean {
        const session = this.findSession(sessionId)?.session
        return session !== undefined && this.memos.write(sessionId, [memo, ...(morePages ?? session.memoPages ?? [])], { seen, edit })
    }

    starMemoPage(sessionId: string, pages: string[], index: number, on: boolean): MemoStars | null {
        return this.memos.star(sessionId, pages, index, on)
    }

    /** The same for a session whose end waits (decision 0036): its record is not in the store. */
    writeMemoInto(session: TerminalSession, pages: string[], seen?: string[], edit?: MemoEdit): void {
        this.memos.writeInto(session, pages, seen, edit)
    }

    sendWaitingMemo(sessionId: string): void {
        this.memos.sendWaiting(sessionId)
    }

    /** `POST /v1/sessions/:id/memo` — the app on another Mac saves the memo of a session it shows from here. */
    writeMemoFromAnotherMac(sessionId: string, body: Record<string, unknown>, client: string, forwarded: boolean): { ok: true } {
        if (!forwarded || !client.startsWith('host-sessions@')) throw memoNotWritable()
        const { session } = this.requireSession(sessionId)
        if (session.remote) throw new ControlApiError(409, 'not_here', 'This session runs on another Mac.')
        const { pages, base, editedAt } = body
        if (!isMemoPages(pages) || !isMemoPages(base) || pages.length > MEMO_PAGES_MAX) throw new ControlApiError(400, 'bad_memo', 'Give pages and base, each a list of texts.')
        const answer = this.memos.writeFromAfar(sessionId, pages, base, isEditTime(editedAt) ? editedAt : undefined)
        if (answer === 'gone') throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
        if (answer !== 'saved') throw new ControlApiError(409, 'memo_changed', 'The memo changed here meanwhile.', { pages: answer.conflict })
        return { ok: true }
    }

    pinSession(sessionId: string, pinned: unknown): ApiSession {
        if (typeof pinned !== 'boolean') throw new ControlApiError(400, 'bad_request', 'pinned must be a boolean.')
        this.setSessionPinned(sessionId, pinned)
        return this.getSession(sessionId)
    }

    setSessionPinned(sessionId: string, pinned: boolean): boolean {
        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (!session) continue
            if ((session.isPinned === true) === pinned) return true
            if (pinned) session.isPinned = true
            else delete session.isPinned
            this.deps.store.set('workspaces', workspaces)
            this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            return true
        }
        return false
    }

    async setSessionLabels(sessionId: string, change: { role?: unknown; tags?: unknown }, forwarded = false): Promise<ApiSession> {
        const role = change.role === undefined ? undefined : this.checkRole(change.role)
        if (change.tags !== undefined && !Array.isArray(change.tags)) {
            throw new ControlApiError(400, 'bad_request', 'tags must be an array of strings.')
        }
        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (!session) continue
            if (session.remote?.hostOwned) return this.editHostSession(sessionId, session.remote.host, 'labels', { role, tags: change.tags }, forwarded)
            if (applySessionLabels(session, { role, tags: change.tags })) {
                this.deps.store.set('workspaces', workspaces)
                this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            }
            return this.describe(workspace, session)
        }
        throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
    }

    /** Writes the bot mark (BotService checks the name and that the bot has no other session). */
    assignSessionBot(sessionId: string, bot: string | null): void {
        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (!session) continue
            if ((session.bot ?? null) === bot) return
            if (bot) session.bot = bot
            else delete session.bot
            this.deps.store.set('workspaces', workspaces)
            this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            return
        }
        throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
    }

    /**
     * The bot whose preamble `text` carries now, or null: the session owes it, none is being typed, the text is not a
     * `/` command or `!` line, and the conversation holds none of the person's words yet — typed in the terminal they
     * were its first message: then the mark goes and the conversation is kept as the bot's last.
     */
    private botOwingPreamble(sessionId: string, text: string): string | null {
        const session = this.findSession(sessionId)?.session
        if (!session?.bot || !session.botPreamble || this.preambleClaims.has(sessionId)) return null
        if (this.deps.botConversationStarted?.(sessionId)) {
            this.settleBotPreamble(sessionId)
            return null
        }
        return !text.trim() || briefSkips(text) ? null : session.bot
    }

    /** The preamble went (or is no longer owed): deletes TerminalSession.botPreamble and keeps the conversation in the bot's home. */
    private settleBotPreamble(sessionId: string): void {
        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (!session) continue
            if (session.botPreamble) {
                delete session.botPreamble
                this.deps.store.set('workspaces', workspaces)
                this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            }
            this.deps.bots?.()?.noteSession(session)
            return
        }
    }

    private webhooks(): BotWebhooks {
        if (!this.deps.botWebhooks) throw new ControlApiError(503, 'unavailable', 'Webhooks are not available in this build.')
        return this.deps.botWebhooks()
    }

    botWebhooks(): BotWebhookState {
        return this.webhooks().view()
    }

    listBotWebhooks(bot: string): BotWebhookList {
        if (!isBotName(bot)) throw new ControlApiError(400, 'bad_name', 'Expected a bot name.')
        const { enabled, listening, error, hooks } = this.botWebhooks()
        return { enabled, listening, ...(error ? { error } : {}), hooks: hooks.filter(h => h.bot === bot) }
    }

    async changeBotWebhooks(input: Record<string, unknown>): Promise<BotWebhookState> {
        await this.webhooks().change(input)
        return this.botWebhooks()
    }

    private botService(): BotService {
        const bots = this.deps.bots?.()
        if (!bots) throw new ControlApiError(503, 'unavailable', 'Bots are not available in this build.')
        return bots
    }

    listBots(): { root: string; bots: BotView[]; incomplete: Array<{ name: string; path: string }> } {
        return this.botService().list()
    }

    createBot(body: { name?: unknown; soul?: unknown; command?: unknown }): { bot: BotView } {
        return { bot: this.botService().create({ name: body.name, soul: body.soul, command: body.command }) }
    }

    /** `personWords`: the person wrote the line in the app, here or on another Mac. */
    wakeBot(name: unknown, prompt: unknown, origin: { client: string; caller?: string }, personWords = false): Promise<BotWakeResult> {
        return this.botService().wake(name, prompt, 'api', origin, personWords ? { personWords: true } : {})
    }

    sendExpectedCron(expected: CronRunExpectation, prompt: string, checkJob: () => void): Promise<boolean> {
        const watchingFrom = performance.now()
        const { bot, sessionId, controlledBy, connectedAt } = expected
        const checkLead = (): void => {
            const session = this.findSession(sessionId)?.session
            if (session?.bot !== bot || session.role !== 'lead' || session.aiControl?.client !== controlledBy ||
                session.aiControl.since !== Date.parse(connectedAt) || !this.deps.terminals.hasTerminal(sessionId)) {
                throw new CronChangedError()
            }
        }
        checkLead()
        return this.botService().sendToCurrentLead(bot, sessionId, async checkBinding => {
            const checkCronTarget = (): void => {
                checkJob()
                checkBinding()
                checkLead()
                if (this.deps.terminals.personTypedSince(sessionId, watchingFrom)) throw new CronChangedError()
            }
            checkCronTarget()
            const typedAt = Date.now()
            const submitted = await this.typeAndSubmit(sessionId, { text: prompt, submit: true, refuseDraft: true, botPreamble: true, requireForeground: true, checkCronTarget, reopenWaitMs: REOPEN_REQUEST_MS })
            if (submitted) this.noteSubmittedInput(sessionId, prompt, { client: 'autocron' }, typedAt)
            return submitted
        })
    }

    openBot(name: unknown, origin: { client: string; caller?: string }): Promise<BotOpenResult> {
        return this.botService().open(name, origin)
    }

    /** `GET /v1/bots/:name` — the bot's list row and what its screen shows: the wake command, SOUL.md and MEMORY.md. */
    botDetails(name: string, forwarded = false): { bot: BotView; details: BotDetails } {
        const bots = this.botService()
        try {
            const details = bots.details(name)
            return { bot: bots.view(details.name), details }
        } catch (error) {
            const owners = !forwarded && error instanceof ControlApiError && error.code === 'bot_not_found' ? (this.deps.botCopies?.() ?? []).filter((copy) => copy.bot.id === name) : []
            if (!owners.length) throw error
            throw new ControlApiError(404, 'bot_not_found', `${(error as Error).message} One of that name runs on ${owners.map((copy) => copy.ownerName).join(', ')}: GET /v1/bot-copies/<Mac>/${name} has a copy of its notes, to read.`)
        }
    }

    /** `GET /v1/bot-copies` — read only, here and there: no call changes, wakes or makes a bot of one (decision 0041). */
    listBotCopies(forwarded: boolean): { copies: BotCopySummary[] } {
        return { copies: listBotCopies(this.keptBotCopies(forwarded)) }
    }

    /** `GET /v1/bot-copies/:mac/:name` — with both texts. */
    botCopy(mac: string, name: string, forwarded: boolean): BotCopyWhole {
        const copies = this.keptBotCopies(forwarded)
        const macs = this.deps.macGroup ? this.meAndMembers(this.deps.macGroup.view()) : []
        return findBotCopy(copies, macs.map(({ id }) => id), mac, name)
    }

    private keptBotCopies(forwarded: boolean): readonly KeptBotCopy[] {
        // a copy goes from its owner to a Mac of the group and no further
        if (forwarded) throw new ControlApiError(403, 'forwarded_call', 'A copy is read on the Mac that keeps it. For another Mac\'s bot, ask that Mac: GET /v1/hosts/<host>/api/v1/bots/<name>.')
        return this.deps.botCopies?.() ?? []
    }

    async saveBotText(name: unknown, file: unknown, input: { text: unknown; revision: unknown }): Promise<{ bot: BotView; details: BotDetails }> {
        const bots = this.botService()
        const details = await bots.saveText(name, file, input)
        return { bot: bots.view(details.name), details }
    }

    async saveBotCommand(name: unknown, input: { command: unknown; revision: unknown }): Promise<{ bot: BotView; details: BotDetails }> {
        const bots = this.botService()
        const details = await bots.saveCommand(name, input)
        return { bot: bots.view(details.name), details }
    }

    /** `POST /v1/bots/:name/profile` — the shown name and picture. */
    async saveBotProfile(name: unknown, input: { displayName?: unknown; picture?: unknown; picturePath?: unknown }): Promise<{ bot: BotView }> {
        return { bot: await this.botService().saveProfile(name, input) }
    }

    /** `GET /v1/bots/:name/picture` — the picture as a data URL, its version and what it is; both null without one. */
    botPicture(name: unknown): (BotPictureView & { picture: string }) | { revision: null; picture: null } {
        return this.botService().picture(name) ?? { revision: null, picture: null }
    }

    botMemory(name: string): { memory: BotMemoryView } {
        return { memory: this.botService().memory(name) }
    }

    tidyBotMemory(name: string, input: { draft?: unknown; dry?: boolean }): Promise<BotTidyResult> {
        return this.botService().tidyMemory(name, input)
    }

    undoBotMemoryTidy(name: unknown): Promise<BotUndoResult> {
        return this.botService().undoMemoryTidy(name)
    }

    async setSessionBot(sessionId: string, bot: unknown): Promise<ApiSession> {
        await this.botService().setSessionBot(sessionId, bot)
        return this.getSession(sessionId)
    }

    /**
     * After an answer: tells the item's assignee — a bot is woken (wakeBot), a session gets the same line typed
     * (the Control API's input rules). Returns at once: `wake` is `pending` (null when the item has no assignee)
     * and `done` settles with the outcome. Both are kept on the answer (`answer.wake`); a failed wake never undoes
     * the answer. Callers do not wait — opening a bot's session can take a minute.
     */
    startWakeAfterAnswer(ref: string, itemRef: unknown, client: string, caller?: string): { wake: ApiItemWake | null; done: Promise<ApiItemWake | null> } {
        const target = this.requireChecklist(ref)
        const itemId = this.requireItem(target, itemRef)
        const index = target.items.findIndex((i) => i.id === itemId)
        const item = target.items[index]
        if (!item?.answer?.wake) return { wake: null, done: Promise.resolve(null) }
        const wake = this.describeWake(item.answer.wake)
        if (wake.status !== 'pending') return { wake, done: Promise.resolve(wake) }
        const done = this.finishWakeAfterAnswer(target.id, itemId, item, index + 1, client, caller).catch((error) => {
            console.warn('[bots] wake after answer:', error)
            return null
        })
        return { wake, done }
    }

    /** startWakeAfterAnswer, waited for (tests and callers that want the outcome). */
    wakeAfterAnswer(ref: string, itemRef: unknown, client: string, caller?: string): Promise<ApiItemWake | null> {
        return this.startWakeAfterAnswer(ref, itemRef, client, caller).done
    }

    private describeWake(wake: ChecklistAnswerWake): ApiItemWake {
        return { status: wake.status, sessionId: wake.sessionId ?? null, note: wake.note ?? null, at: new Date(wake.at).toISOString(), ...(wake.resend ? { resend: true } : {}) }
    }

    /**
     * Read again by the item's id right before typing: it still holds this answer (not answered again, cleared or
     * deleted), still has the same assignee and state, and still sits at number `n` — the line names "Item #n" and
     * goes to that assignee, so a removed item above or a new assignee makes it stale.
     */
    private answerIsCurrent(checklistId: string, itemId: string, answer: AnswerRef, sent?: { n: number; assignee: ChecklistAssignee; state: ItemState }): boolean {
        const items = this.deps.checklists.get(checklistId)?.items ?? []
        const index = items.findIndex((i) => i.id === itemId)
        const now = items[index]
        if (!now?.answer || !sameAnswer(now.answer, answer)) return false
        if (!sent) return true
        return index + 1 === sent.n && sameAssignee(answerGoesTo(now) ?? undefined, sent.assignee) && itemState(now) === sent.state
    }

    /**
     * A newer answer to the same item makes this one's wake stale: it is dropped before its turn and checked again
     * right before anything is typed (stillWanted), so the assignee gets the newest answer only.
     */
    private async finishWakeAfterAnswer(checklistId: string, itemId: string, item: ChecklistItem, n: number, client: string, caller?: string): Promise<ApiItemWake | null> {
        const assignee = answerGoesTo(item)
        if (!assignee || !item.answer) return null
        const line = itemAnsweredLine(n, item.text, item.answer.text)
        const answer: AnswerRef = { id: item.answer.id, at: item.answer.at }
        const sent = { n, assignee, state: itemState(item) }
        const stillWanted = (): boolean => this.answerIsCurrent(checklistId, itemId, answer, sent)
        let wake: ChecklistAnswerWake
        try {
            if (assignee.kind === 'bot') {
                const result = await this.botService().wake(assignee.name, line, 'answer', { client, ...(caller ? { caller } : {}) }, { stillWanted })
                wake = { status: result.status, sessionId: result.sessionId, ...(result.note ? { note: result.note } : {}), at: Date.now() }
                if (!result.promptSent) wake = { ...wake, status: 'failed', note: result.note ?? 'The answer was not typed.' }
            } else {
                const sessionId = assignee.id
                if (!this.hasSession(sessionId)) {
                    wake = { status: 'failed', sessionId, note: 'The assignee session is closed.', resend: true, at: Date.now() }
                } else {
                    const typedAt = Date.now()
                    const note = (): void => void this.noteSubmittedInput(sessionId, line, { caller, client }, typedAt)
                    const submitted = await this.typeAndSubmit(sessionId, { text: line, submit: true, caller, refuseDraft: true, stillWanted, holdFromShell: 'sure' }).catch((error: unknown) => {
                        if (error instanceof HostUnheardError) note()
                        throw error
                    })
                    if (submitted) note()
                    wake = submitted
                        ? { status: 'typed', sessionId, at: Date.now() }
                        : { status: 'failed', sessionId, note: 'The line is in the input box but was not submitted.', at: Date.now() }
                }
            }
        } catch (error) {
            const note = error instanceof ControlApiError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error)
            const untyped = error instanceof ControlApiError && (error.details?.written === false || (error.details?.written === undefined && REFUSED_UNTYPED.has(error.code)))
            wake = { status: 'failed', ...(assignee.kind === 'session' ? { sessionId: assignee.id } : {}), note, ...(untyped ? { resend: true } : {}), at: Date.now() }
        }
        this.deps.checklists.noteAnswerWake(checklistId, itemId, wake, answer)
        return this.describeWake(wake)
    }

    checkRole(value: unknown): SessionWorkRole | null {
        const role = parseSessionWorkRole(value)
        if (role === 'invalid') {
            throw new ControlApiError(400, 'bad_role', `role must be one of ${SESSION_WORK_ROLES.join(', ')}, or null to clear it.`)
        }
        return role
    }

    releaseSession(sessionId: string): void {
        this.requireSession(sessionId)
        this.clearAiControl(sessionId)
    }

    /** This session when its agent certainly ended, or else those it gave work to whose agent did: nothing is waited for from them. */
    async agentsLeft(sessionId: string): Promise<ReadonlySet<string>> {
        return new Set(await this.agentLeft(sessionId) ? [sessionId] : await this.deps.delegatedToEnded?.(sessionId))
    }

    /** Certainly only a shell is in front, here or on its Mac: what the ended agent left on screen is nobody's draft, and no result reaches it. */
    private async agentLeft(sessionId: string): Promise<boolean> {
        if (!this.hasDraft(sessionId, this.agentOf(sessionId)) && !this.deps.delegatedTo?.(sessionId).length) return false
        return this.findSession(sessionId)?.session.remote
            ? (await this.deps.remoteForegroundReader?.(sessionId, FOREGROUND_READ_MS).catch(() => null)) === 'shell'
            : this.onlyShellLeft(sessionId)
    }

    /** Subagents of a Claude Code of this Mac still run after its turn. A narrow or low pane shows no clock of theirs, so it reads as rest. */
    async agentsRun(sessionId: string): Promise<boolean> {
        return !!this.deps.mirror.showsRunningAgents?.(sessionId) && this.deps.terminals.claudeInFront(sessionId)
    }

    /** Only where the person can still open that Chat to send or clear it. */
    private keptByChat(sessionId: string): [reason: string, message: string] | null {
        const session = this.findSession(sessionId)?.session
        if (!(chatAgentOf(session?.cliToolName) ?? session?.remote?.conversation ?? this.deps.pendingAgent?.(sessionId))) return null
        if (this.deps.hasChatDraft?.(sessionId) && (!this.deps.mirror.hasExited(sessionId) || this.deps.terminals.awaitsNewShell(sessionId))) return ['chat_draft', CHAT_DRAFT_KEEPS_SESSION]
        const left = this.deps.chatMessagesLeft?.(sessionId)
        return left ? ['chat_unsent', `Its Chat holds messages that have not gone (${left}), so the session was not closed. Ask the person about them: only they can send or discard them there.`] : null
    }

    private openQuestion(sessionId: string) {
        return this.deps.checklists.items({ states: ['needs_you'] }).find(({ item }) =>
            sameAssignee(answerGoesTo(item) ?? undefined, { kind: 'session', id: sessionId }))
    }

    /** A close by the app would lose words in its Chat, or the session an answer goes to. */
    waitsOnPerson(sessionId: string): boolean {
        return !!(this.deps.hasChatDraft?.(sessionId) || this.deps.chatMessagesLeft?.(sessionId) || this.openQuestion(sessionId))
    }

    async closeOwnedWorkAtRest(sessionId: string, caller?: string): Promise<{ ok: true }> {
        const agentsLeft = await this.agentsLeft(sessionId)
        if (!this.deps.mirror.showsRunningAgents?.(sessionId)) return this.closeOwnedWork(sessionId, caller, agentsLeft)
        this.checkOwnedWork(sessionId, caller, agentsLeft)
        const agentsRun = await this.agentsRun(sessionId)
        const leftSince = await this.agentsLeft(sessionId)
        return this.closeOwnedWork(sessionId, caller, leftSince, agentsRun && !leftSince.has(sessionId))
    }

    closeOwnedWork(sessionId: string, caller?: string, agentsLeft: ReadonlySet<string> = new Set(), agentsRun = false): { ok: true } {
        this.checkOwnedWork(sessionId, caller, agentsLeft, agentsRun)
        this.closeSession(sessionId)
        return { ok: true }
    }

    private checkOwnedWork(sessionId: string, caller: string | undefined, agentsLeft: ReadonlySet<string>, agentsRun = false): void {
        function refuse(reason: string, message: string): never {
            throw new ControlApiError(409, 'unsafe_close', message, { reason })
        }
        if (!caller) refuse('missing_caller', 'The caller session is missing.')
        if (caller === sessionId) refuse('self', 'A session cannot close itself here.')
        if (!this.findSession(caller) || !this.deps.terminals.hasTerminal(caller) || this.deps.mirror.hasExited(caller)) {
            refuse('caller_inactive', 'The caller session is no longer running.')
        }
        const target = this.findSession(sessionId)
        if (!target) refuse('missing_session', 'The work session was not found.')
        const current = this.describe(target.workspace, target.session)
        if (!current.openedBy) refuse('unknown_opener', 'The original opener is unknown.')
        if (current.openedBy !== caller) refuse('not_opener', 'The caller is not the original opener.')
        if (!target.session.aiControl) refuse('released', 'The session has no local AI control mark.')
        if (current.role !== 'work') refuse('not_work', 'The session does not have the work role.')
        if (current.bot !== null) refuse('bot', 'The session belongs to a bot.')
        if (this.deps.remoteInputRefusal?.(sessionId)) refuse('host_unavailable', 'The host is not ready for input.')
        if (current.state !== 'idle') refuse('not_idle', `The session is ${current.state}.`)
        if (agentsRun && this.deps.mirror.showsRunningAgents?.(sessionId)) refuse('not_idle', 'Its subagents still run.')
        if (this.deps.mirror.isBehind?.(sessionId) || !this.deps.terminals.showsLiveScreen(sessionId)) {
            refuse('screen_behind', 'The terminal screen is not current.')
        }
        if (current.awaitingInput !== false || this.deps.mirror.showsAwaitingInput(sessionId)) {
            refuse('awaiting_input', 'The session may be waiting for an answer.')
        }
        if (current.memoPages.some(page => page.trim())) refuse('memo', 'The session has a memo.')
        if (this.typingLanes.has(sessionId)) refuse('typing', 'Only idle work can be closed. Input is still pending.')
        if (this.deps.hasOtherApiInput?.(sessionId, caller)) refuse('other_input', 'Input came from another or unknown caller.')
        if (this.openedBy.get(sessionId)?.intervened) refuse('intervened', 'The session received outside input or was released.')
        const question = this.openQuestion(sessionId)
        if (question) refuse('question_open', `Item #${question.n} of checklist "${question.checklist.title}" still needs an answer that goes to this session. Leave it open for the person to answer. If the answer is no longer needed here, assign the item to yourself or cancel it, and the session can be closed.`)
        const agentLeft = agentsLeft.has(sessionId)
        if (!agentLeft && this.hasDraft(sessionId, this.agentOf(sessionId))) {
            refuse('draft', 'The input box holds text, and whose it is is not known. Read the screen: send or clear it only if you typed it, otherwise leave the session open and say so.')
        }
        const chat = this.keptByChat(sessionId)
        if (chat) refuse(...chat)
        const awaited = agentLeft ? undefined : this.deps.delegatedTo?.(sessionId).find((id) => !agentsLeft.has(id))
        if (awaited) {
            refuse('delegated_work', `It waits for the result of work it gave to session "${this.findSession(awaited)?.session.name ?? ''}" (${awaited}). Try again once that session has finished.`)
        }
    }

    async closeSessionUnlessDraft(sessionId: string, handTo?: string): Promise<{ handedOver: number; detached?: true }> {
        const closeSince = performance.now()
        const before = this.deps.terminals.inputMark?.(sessionId)
        await this.refuseOverDraft(sessionId, closeSince)
        if (this.deps.mirror.showsRunningAgents?.(sessionId) && !this.findSession(sessionId)?.session.fromOtherMac) {
            const agentsRun = await this.agentsRun(sessionId)
            await this.refuseOverDraft(sessionId, closeSince)
            if (agentsRun) throw new ControlApiError(409, 'agents_running', AGENTS_KEEP_SESSION)
        }
        const mark = this.deps.terminals.inputMark?.(sessionId)
        if (mark && mark !== before) throw inputBusy(JUST_TYPED_KEEPS_SESSION)
        return this.closeSession(sessionId, handTo)
    }

    private async refuseOverDraft(sessionId: string, closeSince: number): Promise<void> {
        this.requireSession(sessionId)
        const refuseOverChat = (): void => {
            const chat = this.keptByChat(sessionId)
            if (chat) throw inputBusy(chat[1])
        }
        refuseOverChat()
        const caughtUp = (await this.deps.mirror.flush(sessionId)) !== false
        const agent = this.agentOf(sessionId)
        const mayHoldDraft = caughtUp ? this.hasDraft(sessionId, agent) : !!agent && !this.deps.mirror.hasExited(sessionId)
        const taskRuns = caughtUp && agent === 'agy' && !this.deps.mirror.hasExited(sessionId) && listsAgyTasks(this.deps.mirror.screen(sessionId))
        const agentLeft = (mayHoldDraft || taskRuns) && !(await this.onlyShellLeft(sessionId))
        const draft = mayHoldDraft && agentLeft
        if (draft && !caughtUp) throw new ControlApiError(409, SCREEN_BEHIND_CODE, SCREEN_BEHIND_KEEPS_SESSION)
        if (draft || this.deps.terminals.personTypedSince(sessionId, closeSince)) throw inputBusy(DRAFT_KEEPS_SESSION)
        if (taskRuns && agentLeft) throw inputBusy(TASK_KEEPS_SESSION)
        refuseOverChat()
    }

    closeSession(sessionId: string, handTo?: string, source: SessionRemovalSource = 'api'): { handedOver: number; detached?: true } {
        const { workspace, session } = this.requireSession(sessionId)
        const detached = session.fromOtherMac || session.remote?.hostOwned ||
            (session.remote?.tmux?.socket === 'default' && this.deps.remoteConnection?.(sessionId)?.state === 'connected')
        if (handTo !== undefined) {
            if (handTo === sessionId) throw new ControlApiError(400, 'bad_request', 'handTo must be a different session.')
            this.requireSession(handTo)
        }
        const handedOver = handTo !== undefined ? this.deps.relations.inherit(sessionId, handTo) : 0
        this.endControlGeneration(sessionId)
        this.deps.terminals.killTerminal(sessionId)
        this.deps.mirror.detach(sessionId)
        this.hostFileFolders.delete(sessionId)
        this.deps.onSessionForgotten?.(sessionId, handTo, source)
        this.deps.terminals.forgetSession(sessionId)
        this.lastEscapeAt.delete(sessionId)
        this.commandAt.delete(sessionId)
        this.openedBy.delete(sessionId)
        this.deps.relations.forget(sessionId, { present: this.sessionIds(), bridge: handTo === undefined })

        const workspaces = this.workspaces()
        const target = workspaces.find((w) => w.id === workspace.id)
        if (target) target.sessions = target.sessions.filter((s) => s.id !== sessionId)
        this.deps.store.set('workspaces', workspaces)

        this.emit({ type: 'closed', workspaceId: workspace.id, sessionId })
        if (target) this.afterSessionClosed(target)
        return detached ? { handedOver, detached: true } : { handedOver }
    }

    listSessionFolders(): ApiSessionFolder[] {
        const workspaces = this.workspaces()
        return this.deps.sessionFolders.list().map((f) => ({
            id: f.id,
            name: f.name,
            createdAt: new Date(f.createdAt).toISOString(),
            sessions: workspaces.flatMap((w) =>
                (w.sessions ?? []).filter((s) => s.sessionFolderId === f.id).map((s) => ({ id: s.id, name: s.name, workspaceName: w.name }))
            )
        }))
    }

    createSessionFolder(name: string): { folder: ApiSessionFolder; created: boolean } {
        const made = this.deps.sessionFolders.createOrGet(name.slice(0, MAX_NAME_LENGTH))
        if (!made) throw new ControlApiError(400, 'bad_request', 'name must not be empty.')
        if (made.created) this.broadcastFolders()
        return { folder: this.describeFolder(made.folder.id), created: made.created }
    }

    renameSessionFolder(ref: string, name: string): ApiSessionFolder {
        const folder = this.requireSessionFolder(ref)
        const trimmed = name.trim().slice(0, MAX_NAME_LENGTH)
        if (!trimmed) throw new ControlApiError(400, 'bad_request', 'name must not be empty.')
        if (this.deps.sessionFolders.findByName(trimmed).some((f) => f.id !== folder.id)) {
            throw new ControlApiError(409, 'name_taken', `Another session folder is already named "${trimmed}".`)
        }
        this.deps.sessionFolders.rename(folder.id, trimmed)
        this.broadcastFolders()
        return this.describeFolder(folder.id)
    }

    deleteSessionFolder(ref: string): { removed: true; releasedSessions: number } {
        const folder = this.requireSessionFolder(ref)
        const members = this.deps.sessionFolders.sessionIdsIn(folder.id)
        this.deps.sessionFolders.remove(folder.id)
        this.broadcastFolders()
        for (const id of members) this.emitUpdated(id)
        return { removed: true, releasedSessions: members.length }
    }

    moveSessionToFolder(sessionId: string, ref: string | null): ApiSession {
        const { workspace, session } = this.requireSession(sessionId)
        const folder = ref === null ? null : this.requireSessionFolder(ref)
        this.deps.sessionFolders.moveSession(sessionId, folder ? folder.id : null)
        this.emitUpdated(sessionId)
        return this.describe(workspace, this.requireSession(sessionId).session)
    }

    sessionRelations(sessionId: string): { sessionId: string; relations: ApiRelation[] } {
        this.requireSession(sessionId)
        const relations: ApiRelation[] = []
        for (const r of this.deps.relations.list()) {
            if (r.from !== sessionId && r.to !== sessionId) continue
            const outgoing = r.from === sessionId
            const otherId = outgoing ? r.to : r.from
            const other = this.findSession(otherId)
            if (!other) continue
            relations.push({
                sessionId: otherId,
                name: other.session.name,
                workspaceName: other.workspace.name,
                kind: r.kind,
                direction: outgoing ? 'outgoing' : 'incoming',
                at: new Date(r.at).toISOString()
            })
        }
        return { sessionId, relations }
    }

    addRelation(parentId: string, childId: unknown): { added: boolean; sessionId: string; relations: ApiRelation[] } {
        if (typeof childId !== 'string' || !childId.trim()) throw new ControlApiError(400, 'bad_request', 'Give child: the id of the session to put under this one.')
        if (childId === parentId) throw new ControlApiError(400, 'bad_request', 'A session cannot be related to itself.')
        this.requireSession(parentId)
        this.requireSession(childId)
        const shown = this.deps.relations.list()
        const known = shown.some((r) => (r.from === parentId && r.to === childId) || (r.from === childId && r.to === parentId))
        if (!known && wouldMakeLoop(shown, parentId, childId, this.workspaces())) {
            throw new ControlApiError(409, 'would_loop', `${parentId} already sits below ${childId} in the tree; putting ${childId} under it would make a loop.`)
        }
        const outcome = this.deps.relations.addFromApi(parentId, childId)
        if (outcome === 'removed_by_user') {
            throw new ControlApiError(409, 'removed_by_user', 'The user removed this pair by hand. Only they can add it back (Map tab › Related).')
        }
        return { added: outcome === 'added', ...this.sessionRelations(parentId) }
    }

    removeRelation(sessionId: string, otherId: string): { removed: boolean; sessionId: string; relations: ApiRelation[] } {
        this.requireSession(sessionId)
        const outcome = otherId === sessionId ? 'none' : this.deps.relations.deleteFromApi(sessionId, otherId)
        if (outcome === 'added_by_user') {
            throw new ControlApiError(409, 'added_by_user', 'The user added this pair by hand. Only they can remove it (Map tab › Related).')
        }
        if (outcome === 'reply_thread') {
            throw new ControlApiError(409, 'reply_thread', 'This pair is a reply thread (a fork of a reply). Only the user can remove it (Map tab › Related).')
        }
        return { removed: outcome === 'removed', ...this.sessionRelations(sessionId) }
    }

    unregisterWorkspace(workspaceId: string): void {
        const workspace = this.workspaces().find((w) => w.id === workspaceId)
        if (!workspace) throw new ControlApiError(404, 'workspace_not_found', `No workspace with id ${workspaceId}.`)
        if (!workspace.aiRegistration || workspace.isHome || workspace.isPlayground) {
            throw new ControlApiError(
                403,
                'not_ai_registered',
                'The user added this workspace; only workspaces the API registered can be unregistered. Ask the user to remove it.'
            )
        }
        if (workspace.sessions.length > 0) {
            throw new ControlApiError(
                409,
                'has_sessions',
                `The workspace still has ${workspace.sessions.length} open session(s). Close them first.`
            )
        }
        if (this.workspaces().some((w) => w.parentWorkspaceId === workspaceId)) {
            throw new ControlApiError(409, 'has_worktrees', 'Worktree workspaces are registered under this one. Remove them first.')
        }
        this.removeWorkspace(workspaceId)
    }

    notifyInbox(input: NotifyInboxInput): { request: ApiInboxRequest; created: boolean } {
        const check = checkInboxInput(input)
        if (!check.ok) throw new ControlApiError(400, 'bad_request', check.message)
        const sessionId = input.sessionId?.trim() || input.caller
        if (!sessionId) {
            throw new ControlApiError(
                400,
                'session_required',
                'Say which session is asking: pass sessionId, or send X-Caller-Session (the CLIMANAGER_SESSION_ID of the terminal you run in).'
            )
        }
        this.requireSession(sessionId)
        const { request, created } = this.deps.inbox.add({
            sessionId,
            kind: check.kind,
            text: check.text,
            ...(check.url ? { url: check.url } : {}),
            client: input.client
        })
        return { request: this.describeInbox(request), created }
    }

    listRemoteHosts(): { hosts: ApiRemoteHost[] } {
        return { hosts: (this.deps.remoteHosts?.() ?? []).map(toApiRemoteHost) }
    }

    addRemoteHost(body: unknown): { host: ApiRemoteHost } {
        const store = this.hostStore()
        const result = store.add(remoteHostInputFrom(body), Date.now(), 'api')
        if (!result.ok) throw remoteHostError(result.error)
        return { host: toApiRemoteHost(result.host) }
    }

    updateRemoteHost(ref: string, body: unknown): { host: ApiRemoteHost } {
        const store = this.hostStore()
        const entry = this.knownHost(ref)
        const input = remoteHostInputFrom(body)
        const lets = input.enabled === false || (input.runsCliManager === false && entry.runsCliManager) || (input.target !== undefined && input.target !== entry.target)
        if (lets && this.deps.macGroup?.holds(entry.id)) throw inGroup(entry.name)
        const result = store.update(entry.id, input)
        if (!result.ok) throw remoteHostError(result.error)
        return { host: toApiRemoteHost(result.host) }
    }

    removeRemoteHost(ref: string): { removed: boolean; host: ApiRemoteHost } {
        const store = this.hostStore()
        const entry = this.knownHost(ref)
        if (this.deps.macGroup?.holds(entry.id)) throw inGroup(entry.name)
        return { removed: store.remove(entry.id), host: toApiRemoteHost(entry) }
    }

    private groupOfMacs(): NonNullable<ControlApiDeps['macGroup']> {
        if (!this.deps.macGroup) throw new ControlApiError(503, 'unavailable', 'This build has no group of Macs.')
        return this.deps.macGroup
    }

    /** `members`, `candidates` and `leaving` are what Settings › Remote hosts › My Macs shows. */
    macGroup(): GroupInfo & { members: MacGroupView['macs']; candidates: MacGroupView['candidates']; leaving: MacGroupView['leaving'] } {
        const group = this.groupOfMacs()
        const { macs: members, candidates, leaving } = group.view()
        return { ...group.info(), members, candidates, leaving }
    }

    /**
     * Macs that already open each other become one group, or join it. No ssh login is written for a caller: the person
     * agrees to those in My Macs.
     */
    async addToMacGroup(body: Record<string, unknown>, forwarded = false): Promise<{ added: string[]; already: string[]; leftOut: string[]; group: GroupInfo['group'] }> {
        const group = this.groupOfMacs()
        if (forwarded) throw groupFromElsewhere()
        const { macs } = body
        const unknown = Object.keys(body).filter((key) => key !== 'macs')
        if (unknown.length || !Array.isArray(macs) || !macs.length || !macs.every((ref) => typeof ref === 'string' && ref.trim())) {
            throw new ControlApiError(400, 'bad_request', `${unknown.length ? `"${unknown.join('", "')}" is not known here. ` : ''}Give macs only: a list of Macs by id or name, from GET /v1/group candidates.`)
        }
        const view = group.view()
        const known = [...this.meAndMembers(view), ...view.candidates]
        const picked = new Map(macs.map((ref: string) => groupMac(ref, known, this.deps.remoteHosts?.())).map((mac) => [mac.id, mac.name]))
        const answer = await group.join([...picked.keys()])
        if (!answer.ok && (answer.update?.length || answer.silent?.length)) throw new ControlApiError(409, 'needs_update', answer.message, { update: answer.update, silent: answer.silent })
        if (!answer.ok && answer.needs) throw new ControlApiError(409, 'needs_logins', `${answer.message} A Mac that has an entry for the other one with runsCliManager off counts as one that cannot open it: turn that on there first. CLI Manager can make these ssh logins once the person agrees: Settings › Remote hosts › My Macs.`, { needs: answer.needs })
        if (!answer.ok) throw new ControlApiError(409, 'group_refused', answer.message)
        const names = (ids: string[]): string[] => ids.map((id) => picked.get(id) ?? id)
        return { added: names(answer.joined), already: names(answer.already), leftOut: answer.leftOut, group: group.info().group }
    }

    /** What taking it out does, in words too: some of it cannot be brought back by adding the Mac again. */
    macRemoval(ref: string): { plan: ApiGroupRemoval } {
        const group = this.groupOfMacs()
        const view = group.view()
        const { me, macs } = view
        const mac = groupMac(ref, this.meAndMembers(view))
        if (mac.id === me.id) throw new ControlApiError(409, 'this_mac', 'A Mac is taken out on another Mac of the group, not on itself.')
        const plan = group.removePlan(mac.id)
        if (!plan) throw new ControlApiError(404, 'unknown_mac', `"${ref}" is not in the group any more.`)
        const ids = macs?.find((entry) => entry.id === mac.id)?.hostIds ?? []
        const entries = (this.deps.remoteHosts?.() ?? []).filter((host) => ids.includes(host.id)).map(toApiRemoteHost)
        return {
            plan: {
                ...plan, entries,
                effects: [
                    `Every Remote hosts entry for ${plan.name} goes, on each member, and the members' entries go on ${plan.name}: also ones the person added, with their folder and Claude account. entries lists the ones on this Mac.`,
                    `Sessions running on ${plan.name} leave the lists of the others. They go on there; one over plain ssh, without tmux or CLI Manager there, may end.`,
                    ...(plan.madeLogins ? [`The ssh logins CLI Manager made between ${plan.name} and the others go, and connections open over them are closed.`] : []),
                    ...(plan.ownInto.length ? [`${plan.name} can still sign in on ${macNames(plan.ownInto)} with a key the person added (~/.ssh/authorized_keys there): that one stays.`] : []),
                    ...(plan.ownFrom.length ? [`${macNames(plan.ownFrom)} can still sign in on ${plan.name} with a key the person added: that one stays.`] : []),
                    ...(plan.unknownInto.length ? [`It is not known whether ${plan.name} has a key of the person's on ${macNames(plan.unknownInto)}. If it has, that key stays.`] : []),
                    ...(plan.unknownFrom.length ? [`It is not known whether ${macNames(plan.unknownFrom)} can still sign in on ${plan.name} with a key of the person's.`] : []),
                    `Notices, jobs, checklists, loops and the inbox are not shared with ${plan.name} any more.`,
                    'To take it in again it has to be registered again first, on both sides.'
                ]
            }
        }
    }

    /** `plan` is what it was just before. */
    removeFromMacGroup(ref: string, forwarded = false): { removed: true; plan: ApiGroupRemoval } {
        if (forwarded) throw groupFromElsewhere()
        const { plan } = this.macRemoval(ref)
        const answer = this.groupOfMacs().remove(plan.id)
        if (!answer.ok) throw new ControlApiError(409, 'group_refused', answer.message)
        return { removed: true, plan }
    }

    private meAndMembers({ me, macs }: Pick<MacGroupView, 'me' | 'macs'>): Parameters<typeof groupMac>[1] {
        const hosts = this.deps.remoteHosts?.() ?? []
        return [me, ...(macs ?? []).map(({ id, name, hostIds }) => ({ id, name, hostIds, otherNames: hosts.filter((host) => hostIds.includes(host.id)).map((host) => host.name) }))]
    }

    listClosedHere(): ClosedHereSession[] {
        return this.closedHere().list().map(({ id, name, host, mac }) => ({ id, name, host, mac }))
    }

    async restoreClosedHere(id: unknown, mac?: unknown): Promise<{ ok: true }> {
        if (typeof id !== 'string' || !id.trim()) throw new ControlApiError(400, 'bad_request', 'Send the full session id.')
        if (mac !== undefined && (typeof mac !== 'string' || !mac.trim())) throw new ControlApiError(400, 'bad_request', 'Use the mac value from the removed sessions list or omit it.')
        const removed = this.closedHere()
        if (!removed.list().some(row => row.id === id && (mac === undefined || row.mac === mac))) {
            throw new ControlApiError(404, 'not_found', 'No matching session is listed as removed. Check the list again.')
        }
        const result = await removed.restore(id)
        if (result === 'duplicate') throw new ControlApiError(409, 'duplicate_session_id', 'More than one Mac has this session id')
        if (result === 'waiting') throw new ControlApiError(409, 'undo_pending', 'The session is waiting to close. Choose Undo in the app to keep it.')
        if (result !== true) throw new ControlApiError(409, 'session_unavailable', 'The session could not be restored. Check the list again.')
        return { ok: true }
    }

    private closedHere(): NonNullable<ControlApiDeps['closedHere']> {
        if (!this.deps.closedHere) throw new ControlApiError(503, 'unavailable', 'Restoring removed sessions is unavailable.')
        return this.deps.closedHere
    }

    sessionsFromOtherMacs(): { enabled: boolean } {
        return { enabled: this.otherMacsSwitch().get().enabled }
    }

    setSessionsFromOtherMacs(body: unknown): { enabled: boolean } {
        const enabled = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).enabled : undefined
        if (typeof enabled !== 'boolean') throw new ControlApiError(400, 'bad_request', 'Send { "enabled": true } or { "enabled": false }.')
        return { enabled: this.otherMacsSwitch().set(enabled).enabled }
    }

    /** `GET /v1/resources`: this Mac's CPU, memory and disk now, and how its history is being kept. */
    resources(): ResourcesNow {
        return this.resourceLog().current()
    }

    /** `GET /v1/resources/history`: a stretch as evenly spaced points, and what happened in it. */
    resourceHistory(raw: Record<string, unknown>): ResourceHistoryView {
        const asked = readHistoryRequest(raw, Date.now())
        if (!asked.ok) throw new ControlApiError(400, 'bad_request', asked.message)
        return this.resourceLog().history(asked.value)
    }

    /** `GET /v1/resources/at`: who used this Mac at a moment, and how much more than an hour before. */
    resourcesAt(raw: Record<string, unknown>): ResourcesAtView {
        const asked = readAtRequest(raw, Date.now())
        if (!asked.ok) throw new ControlApiError(400, 'bad_request', asked.message)
        return this.resourceLog().at(asked.value.time, asked.value.limit)
    }

    private resourceLog(): ResourceHistory {
        const log = this.deps.resources?.()
        if (!log) throw new ControlApiError(503, 'unavailable', 'This build keeps no resource history.')
        return log
    }

    /** `GET /v1/settings`: each setting's saved value (null: the default applies), whether the API may change it, and the settings with routes of their own. */
    async getSettings(forwarded = false): Promise<ApiSettingsView> {
        const store = this.settingsStore()
        return { settings: settingValues(store.get()), keys: settingKeysView(), elsewhere: await this.settingsElsewhere(forwarded) }
    }

    /** `PATCH /v1/settings`: only the keys sent; all or nothing. Saved and applied as Settings › Save does, and the open windows follow. */
    async updateSettings(body: unknown, forwarded = false): Promise<ApiSettingsView & { changed: string[] }> {
        const changed = this.applySettings(body)
        return { ...(await this.getSettings(forwarded)), changed }
    }

    private applySettings(body: unknown): string[] {
        const store = this.settingsStore()
        const result = applySettingsPatch(store.get(), body)
        if (!result.ok) throw new ControlApiError(result.status, result.code, result.message, result.details)
        if (result.changed.length > 0) store.commit(result.next, result.changed, result.previous)
        return result.changed
    }

    chatVisibility(kind?: string) {
        const messageVisibility = effectiveVisibility(this.settingsStore().get()?.chat)
        if (kind === undefined) return { messageVisibility }
        if (!isMessageKind(kind)) throw new ControlApiError(404, 'unknown_message_kind', 'Read /v1/chat-visibility for the available kinds.')
        return { kind, action: messageVisibility[kind] }
    }

    setChatVisibility(kind: string, body: Record<string, unknown>) {
        if (!isMessageKind(kind)) throw new ControlApiError(404, 'unknown_message_kind', 'Read /v1/chat-visibility for the available kinds.')
        if (Object.keys(body).length !== 1 || !['show', 'dim', 'hide'].some(action => action === body.action))
            throw new ControlApiError(400, 'bad_request', 'Send action: show, dim or hide.')
        this.applySettings({ chat: { messageVisibility: { [kind]: body.action } } })
        return this.chatVisibility(kind)
    }

    previewChatVisibility(body: Record<string, unknown>) {
        const { text, kind } = body
        if (typeof text !== 'string' || (kind !== undefined && !isMessageKind(kind)) || Object.keys(body).some(key => key !== 'text' && key !== 'kind'))
            throw new ControlApiError(400, 'bad_request', 'Send text and optionally a message kind.')
        return previewMessage(this.settingsStore().get()?.chat ?? {}, text, kind)
    }

    hideRules(id?: string) {
        const rows = (this.settingsStore().get()?.chat?.hideRules ?? []).map(ruleRow)
        if (id === undefined) return { rules: rows }
        const rule = rows.find(row => row.id === id)
        if (!rule) throw new ControlApiError(404, 'hide_rule_not_found', 'No such rule. Read the list again.')
        return { rule }
    }

    changeHideRule(operation: 'add' | 'update' | 'remove', id: string | undefined, body: Record<string, unknown>) {
        const result = changeHideRule(this.settingsStore().get()?.chat?.hideRules ?? [], operation, id, body)
        if (!result.ok) throw new ControlApiError(result.status, result.code, result.message)
        if (result.created !== false) this.applySettings({ chat: { hideRules: result.rules } })
        const rules = result.rules.map(ruleRow)
        return { rules, ...(result.created !== undefined ? { created: result.created } : {}), ...(result.id ? { rule: rules.find(row => row.id === result.id) } : {}) }
    }

    /** `GET /v1/quick-replies`: Settings › Chat «Quick replies», with whether this Mac's Chat and its phones show them. */
    quickReplies(): ApiQuickReplies & { from: QuickReplyMac | null } {
        const source = this.deps.quickReplySource?.()
        return { ...quickRepliesView(source ? source.chat() : this.settingsStore().get()?.chat), from: source?.from ?? null }
    }

    /** Without a body only read; `PATCH { from }`: a Mac of the group by id or name, or null for this Mac's own list. Each Mac chooses for itself. */
    quickReplySource(body?: Record<string, unknown>, forwarded = false): QuickReplySourceView {
        const source = this.deps.quickReplySource?.()
        if (!source) throw new ControlApiError(503, 'unavailable', 'Choosing whose quick replies are used is not available in this build.')
        if (!body) return source.view()
        if (forwarded) throw new ControlApiError(403, 'forwarded_call', 'Whose quick replies a Mac uses is chosen on that Mac.')
        if (typeof body.from !== 'string' && body.from !== null) throw new ControlApiError(400, 'bad_request', 'Send { "from": "<a Mac of the group>" }, or null for this Mac\'s own.')
        const done = source.choose(body.from)
        if (done === 'ambiguous') throw new ControlApiError(409, 'ambiguous_mac', `More than one Mac is named "${body.from}". Send its id: GET ${QUICK_REPLY_SOURCE_PATH} lists them.`)
        if (done === 'unknown') throw new ControlApiError(404, 'mac_not_in_group', `No other Mac "${body.from}" in this Mac's group. GET ${QUICK_REPLY_SOURCE_PATH} lists them.`)
        return source.view()
    }

    /** The chat settings an edit of this Mac's own list starts from. */
    private ownQuickReplies(): UserSettings['chat'] {
        const from = this.deps.quickReplySource?.().from
        if (from) throw new ControlApiError(409, 'quick_replies_from_another_mac', `This Mac uses the quick replies of ${from.name}. Change them on that Mac, or send { "from": null } to ${QUICK_REPLY_SOURCE_PATH} to use this Mac's own.`, { from })
        return this.settingsStore().get()?.chat
    }

    /** `POST /v1/quick-replies`: one more reply, at the end or at `index`. */
    addQuickReply(body: unknown): ApiQuickReplies & { quickReply: ApiQuickReply } {
        return this.saveQuickReplies(addQuickReply(this.ownQuickReplies(), body))
    }

    /** `PATCH /v1/quick-replies/:reply`: that reply's text, colour or place; the others stay. */
    updateQuickReply(ref: string, body: unknown): ApiQuickReplies & { quickReply: ApiQuickReply } {
        return this.saveQuickReplies(updateQuickReply(this.ownQuickReplies(), ref, body))
    }

    /** `DELETE /v1/quick-replies/:reply`. */
    removeQuickReply(ref: string): ApiQuickReplies {
        const change = removeQuickReply(this.ownQuickReplies(), ref)
        if (!change.ok) throw new ControlApiError(change.status, change.code, change.message)
        this.applySettings({ chat: change.patch })
        return this.quickReplies()
    }

    private saveQuickReplies(change: QuickReplyChange): ApiQuickReplies & { quickReply: ApiQuickReply } {
        if (!change.ok) throw new ControlApiError(change.status, change.code, change.message)
        this.applySettings({ chat: change.patch })
        const view = this.quickReplies()
        return { quickReply: view.quickReplies.find((reply) => reply.id === change.id)!, ...view }
    }

    /** `GET /v1/keyboard-shortcuts`: every action of Settings › Keyboard with the keys in effect and its default. */
    keyboardShortcuts(): ApiShortcuts {
        return shortcutsView(this.settingsStore().get()?.keyboard)
    }

    /** `GET /v1/keyboard-shortcuts/:action`. */
    keyboardShortcut(action: string): { shortcut: ApiShortcut } {
        if (!isShortcutAction(action)) throw new ControlApiError(404, 'unknown_shortcut', `There is no shortcut "${action}". GET /v1/keyboard-shortcuts lists them.`)
        return { shortcut: shortcutView(this.settingsStore().get()?.keyboard, action) }
    }

    /** `PATCH` and `DELETE /v1/keyboard-shortcuts/:action`: that action's keys; `null` puts its default back. */
    setKeyboardShortcut(action: string, binding: unknown): { shortcut: ApiShortcut } {
        const saved = this.settingsStore().get()?.keyboard?.shortcuts as Record<string, unknown> | undefined
        const change = changeShortcuts(saved, { [action]: binding })
        if (!change.ok) throw new ControlApiError(change.status, change.code, change.message, { action, ...(change.usedBy ? { usedBy: change.usedBy } : {}) })
        if (binding !== null || saved?.[action] !== undefined) this.applySettings({ keyboard: { shortcuts: { [action]: binding } } })
        return this.keyboardShortcut(action)
    }

    private settingsStore(): NonNullable<ControlApiDeps['settings']> {
        if (!this.deps.settings) throw new ControlApiError(503, 'unavailable', 'Settings are not available in this build.')
        return this.deps.settings
    }

    private settingsElsewhere(forwarded: boolean): Promise<ApiSettingElsewhere[]> {
        const valueOf: Record<string, () => unknown> = {
            sessionsFromOtherMacs: () => this.sessionsFromOtherMacs(),
            claudeAccountOnThisMac: () => this.localClaudeAccount(),
            botWebhooks: () => this.botWebhooks(),
            textHooks: () => this.listTextHooks(forwarded),
            remoteHosts: () => this.listRemoteHosts()
        }
        return Promise.all(SETTINGS_ELSEWHERE.map(async (entry) => {
            let value: unknown = null
            try {
                value = (await valueOf[entry.name]?.()) ?? null
            } catch {
                value = null
            }
            return { ...entry, value }
        }))
    }

    /** `GET /v1/claude-account`: the account new local sessions start with — its name and whether its file is there. */
    localClaudeAccount(): LocalClaudeAccountView {
        return this.localAccountSetting().view()
    }

    setLocalClaudeAccount(body: unknown): LocalClaudeAccountView {
        const result = this.localAccountSetting().set(body)
        if (!result.ok) throw new ControlApiError(400, 'bad_account', 'Send { "mode": "none" } or { "mode": "fixed", "name": "<name>" } — a name is letters, digits, - and _ (at most 64).')
        return result.view
    }

    private localAccountSetting(): NonNullable<ControlApiDeps['localClaudeAccount']> {
        if (!this.deps.localClaudeAccount) throw new ControlApiError(503, 'unavailable', '«Claude account on this Mac» is not available in this build.')
        return this.deps.localClaudeAccount
    }

    private otherMacsSwitch(): NonNullable<ControlApiDeps['sessionsFromOtherMacs']> {
        if (!this.deps.sessionsFromOtherMacs) throw new ControlApiError(503, 'unavailable', '«Sessions from other Macs» is not available in this build.')
        return this.deps.sessionsFromOtherMacs
    }

    private hostStore(): NonNullable<ControlApiDeps['remoteHostStore']> {
        if (!this.deps.remoteHostStore) throw new ControlApiError(503, 'unavailable', 'Editing hosts is not available in this build.')
        return this.deps.remoteHostStore
    }

    private knownHost(ref: string): RemoteHost {
        const entry = findRemoteHost(this.deps.remoteHosts?.() ?? [], ref)
        if (!entry) throw new ControlApiError(404, 'unknown_host', `No host "${ref}" in Settings › Remote hosts.`)
        return entry
    }

    async checkRemoteHost(ref: string): Promise<{ host: ApiRemoteHost; check: RemoteHostCheckResult }> {
        const entry = findRemoteHost(this.deps.remoteHosts?.() ?? [], ref)
        if (!entry) throw new ControlApiError(404, 'unknown_host', `No host "${ref}" in Settings › Remote hosts.`)
        if (!this.deps.checkRemoteHost) throw new ControlApiError(503, 'unavailable', 'Host checks are not available in this build.')
        const destination = remoteHostDestination(entry.target)
        if (!destination) throw new ControlApiError(409, 'bad_remote', 'The host entry does not hold a valid ssh destination.')
        return { host: toApiRemoteHost(entry), check: await this.deps.checkRemoteHost(destination) }
    }

    /**
     * `ANY /v1/hosts/:host/api/<path>` and MCP `host_api`: a call to the Control API of CLI Manager on a host in
     * Settings › Remote hosts. Only an entry that is on; a destination in no entry is refused (unlike open_session's
     * `host`). Refusals here run no ssh.
     */
    async forwardToHost(ref: string, input: { method: string; path: unknown; body?: Buffer; contentType?: string; client: string; signal?: AbortSignal; forwarded?: boolean; ownMemo?: true; ownApiInput?: true }): Promise<RemoteApiResponse> {
        if (input.forwarded) {
            throw new ControlApiError(403, 'forwarded_call', 'This call was passed on from another Mac; it is not passed on again. Call that host from the Mac that has it in its list.')
        }
        const entry = findRemoteHost(this.deps.remoteHosts?.() ?? [], ref)
        if (!entry) throw new ControlApiError(404, 'unknown_host', `No host "${ref}" in Settings › Remote hosts.`)
        if (!entry.enabled) throw new ControlApiError(409, 'host_disabled', `The host "${entry.name}" is turned off in Settings › Remote hosts.`)
        const destination = remoteHostDestination(entry.target)
        if (!destination) throw new ControlApiError(409, 'bad_remote', 'The host entry does not hold a valid ssh destination.')
        const method = input.method.toUpperCase()
        if (!REMOTE_API_METHODS.has(method)) throw new ControlApiError(400, 'bad_method', `${input.method} is not forwarded: use GET, POST, PATCH, PUT or DELETE.`)
        const path = remoteApiPath(input.path)
        if (!path) {
            throw new ControlApiError(400, 'bad_path', "The path on the host must be one of its REST routes, /v1/… — not /mcp or /v1/hosts/…/api, which would pass the call on again.")
        }
        if (/^\/v1\/plugin-installs\/?(?:\?|$)/i.test(path)) throw new ControlApiError(403, 'forbidden', 'Only group members can exchange plugin approvals directly.')
        if (/^\/v1\/hook-copies\/?(?:\?|$)/i.test(path)) throw new ControlApiError(403, 'forbidden', 'Only group members can exchange hooks directly.')
        if (!input.ownMemo && method !== 'GET' && isMemoRoute(path)) throw memoNotWritable()
        if (!input.ownApiInput && method === 'POST' && /^\/v1\/sessions\/[^/]+\/api-inputs\/?$/i.test(path.split('?')[0])) {
            throw new ControlApiError(403, 'forbidden', 'Only the app can pass on a sender.')
        }
        if (!this.deps.remoteApi) throw new ControlApiError(503, 'unavailable', 'Calling another Mac\'s API is not available in this build.')
        const required = checklistFeatures(method, path, input.body)
        if (needsNoticeReply(method, path, input.body)) required.push([NOTICE_REPLY_FEATURE, NOTICE_REPLY_UNSUPPORTED])
        if (required.length) {
            const health = await this.forwardToHost(ref, { method: 'GET', path: '/v1/health', client: input.client, signal: input.signal })
            let features: unknown
            try {
                features = JSON.parse(health.body.toString('utf8'))?.features
            } catch {
                features = undefined
            }
            for (const [feature, message] of required) {
                if (health.status !== 200 || !Array.isArray(features) || !features.includes(feature)) {
                    throw new ControlApiError(409, 'needs_update', message)
                }
            }
        }
        try {
            return await this.deps.remoteApi(destination, entry.name, { method, path, body: input.body, contentType: input.contentType, client: input.client, signal: input.signal })
        } catch (error) {
            if (!(error instanceof RemoteApiError)) throw error
            // a read may be sent again as it is
            if (!error.mayHaveReached || method === 'GET') throw new ControlApiError(error.status, error.code, error.message, error.details)
            const said = /[.!?]$/.test(error.message) ? error.message : `${error.message}.`
            throw new ControlApiError(error.status, error.code, `${said} The request may have reached it — look before sending it again.`, { ...error.details, mayHaveReached: true })
        }
    }

    async pluginInstalls(body: Record<string, unknown>, client: string, forwarded: boolean): Promise<unknown> {
        const reply = await this.deps.pluginInstalls?.(body, client, forwarded)
        if (!reply) throw new ControlApiError(403, 'forbidden', 'A direct connection to a group member is required.')
        return reply
    }

    async hookCopies(body: Record<string, unknown>, client: string, forwarded: boolean): Promise<unknown> {
        const reply = await this.deps.hookCopies?.(body, client, forwarded)
        if (!reply) throw new ControlApiError(403, 'forbidden', 'A direct connection to a group member is required.')
        return reply
    }

    private textHookStore(): TextHooks {
        if (!this.deps.textHooks) throw new ControlApiError(503, 'unavailable', 'Hooks are not available in this build.')
        return this.deps.textHooks
    }

    async listTextHooks(forwarded = false): Promise<TextHooksState & { removed: TextHookView[] }> {
        const { hooks, problem, group, receiving, recovery } = await this.textHookStore().stateWithFiles()
        const visible = forwarded ? hooks.filter(localHook).map(forwardedHook) : hooks.map(withHookScope)
        return {
            hooks: visible.filter((hook) => hook.change.what !== 'removed'),
            removed: visible.filter((hook) => hook.change.what === 'removed'),
            ...(forwarded ? {} : { group, receiving: receiving ?? true }),
            ...(!forwarded && recovery ? { recovery } : {}),
            ...(problem ? { problem } : {})
        }
    }

    async changeTextHook(change: HookRequest['change'], id: string | undefined, body: Record<string, unknown>, client: string, caller?: string, forwarded = false): Promise<{ hook?: TextHookView | Pick<TextHookView, 'id' | 'ownerId' | 'rev' | 'macs'>; receiving?: boolean; recovered?: true; problem?: string }> {
        const store = this.textHookStore()
        const { ownerId, rev, ...input } = body
        if (ownerId !== undefined && (typeof ownerId !== 'string' || !ownerId.trim())) throw new ControlApiError(400, 'bad_request', 'Give the ownerId from GET /v1/hooks.')
        if (rev !== undefined && (typeof rev !== 'string' || !rev.trim())) throw new ControlApiError(400, 'bad_request', 'Give the rev from GET /v1/hooks.')
        if (id === undefined && (ownerId !== undefined || rev !== undefined)) throw new ControlApiError(400, 'bad_request', 'ownerId and rev refer to an existing hook.')
        if (change === 'recover') {
            if (typeof input.token !== 'string' || !input.token.trim() || Object.keys(input).length !== 1) throw new ControlApiError(400, 'bad_request', 'Send only the recovery token from GET /v1/hooks.')
        } else if (change === 'receive' || change === 'mute') {
            const field = change === 'receive' ? 'receiving' : 'muted'
            if (typeof input[field] !== 'boolean' || Object.keys(input).length !== 1) throw new ControlApiError(400, 'bad_request', `Send only ${field} as true or false.`)
        } else if ((change === 'remove' || change === 'undo') && Object.keys(input).length) {
            throw new ControlApiError(400, 'bad_request', 'Only ownerId and rev apply here.')
        }
        const denied = new ControlApiError(403, 'forwarded_call', 'Only local hooks can be managed through a forwarded call.')
        if (forwarded && (ownerId !== undefined || change === 'receive' || change === 'recover' || change === 'mute' || (input.macs !== undefined && input.macs !== 'local'))) throw denied
        let owner = ownerId
        if (id !== undefined) {
            const { hooks, group } = store.state()
            const matches = hooks.filter((hook) => hook.id === id && (!owner || hook.ownerId === owner))
            if (matches.length > 1) throw new ControlApiError(409, 'ambiguous_hook', 'Give the ownerId from GET /v1/hooks.')
            const current = matches[0]
            if (!current && !(change === 'undo' && owner && owner !== group?.me && !forwarded)) throw new ControlApiError(404, 'unknown_hook', `No hook ${id}. GET /v1/hooks lists them.`)
            if (forwarded && (!localHook(current) || (change === 'undo' && current.before?.macs && current.before.macs !== 'local'))) throw denied
            owner ??= current?.ownerId
        }
        const who: TextHookWho = { via: 'api', by: (caller && this.listSessionsForHooks().get(caller)) || client }
        const request = { change, id, ownerId: owner, rev, input }
        const result = this.deps.changeTextHook && !forwarded ? await this.deps.changeTextHook(request, who) : await store.changeWithFiles(request, who)
        if (!result.ok) {
            const status = result.status ?? 400
            const code = status === 409 ? ITEM_CHANGED_CODE : status === 404 ? 'unknown_hook' : status === 403 ? 'forbidden' : status >= 500 ? 'unavailable' : 'bad_request'
            throw new ControlApiError(status, code, result.message)
        }
        const { hook } = (await store.resultWithFiles(result)) as { hook?: TextHookView }
        const { problem, receiving } = store.state()
        const warning = problem ? { problem } : {}
        if (change === 'receive') return { receiving: receiving ?? true, ...warning }
        if (change === 'recover') return { recovered: true, ...warning }
        if (result.scope && !hook && !forwarded) return { hook: result.scope, ...warning }
        if (!hook) throw new ControlApiError(502, 'unavailable', 'Read the hook list before making another change.')
        if (forwarded && !localHook(hook)) throw denied
        return { hook: forwarded ? forwardedHook(hook) : withHookScope(hook), ...warning }
    }

    private listSessionsForHooks(): Map<string, string> {
        return new Map(((this.deps.store.get('workspaces') as Workspace[] | undefined) ?? []).flatMap((workspace) => (workspace.sessions ?? []).map((session) => [session.id, session.name] as const)))
    }

    listNotices(options: { session?: string } = {}): { notices: ApiNotice[] } {
        const store = this.noticeStore()
        const sessions = this.noticeSessionList()
        const names = this.nameIndex()
        if (options.session === undefined) {
            this.deps.noticesLookedAt?.()
            return { notices: store.list().map((n) => this.describeNotice(n.id, sessions, names)!) }
        }
        const session = sessions.find((s) => s.id === options.session)
        if (!session) throw new ControlApiError(404, 'not_found', `No session with id ${options.session}. It may have been closed.`)
        const now = new Date()
        const macs = this.deps.noticeMacs?.() ?? []
        const mine = store.list().filter((n) => noticeActive(n, now) && targetMatches(n.target, session) && (wasReached(n, session.id) || typedFromHere(n, session, macs)))
        store.noteRead(mine.map((n) => n.id), session.id)
        return {
            notices: mine.map((n) => {
                const notice = this.describeNotice(n.id, sessions, names)!
                return { ...notice, sessions: notice.sessions.filter((row) => row.sessionId === session.id) }
            })
        }
    }

    getNotice(id: string): ApiNotice {
        return this.describeNotice(this.requireNotice(id))!
    }

    createNotice(body: Record<string, unknown>, client: string, caller?: string, fromWindow = false): { notice: ApiNotice } {
        const store = this.noticeStore()
        const text = checkNoticeText(body.text)
        if (!text.ok) throw new ControlApiError(400, 'bad_request', text.message)
        const until = checkNoticeUntil({ until: body.until, days: body.days, untilReleased: body.untilReleased }, { required: true })
        if (!until.ok) throw new ControlApiError(400, 'bad_request', until.message)
        const target = this.checkTarget(body.to ?? body.target)
        const notice = store.create({
            text: text.text,
            requestReply: noticeReply(body.requestReply),
            target,
            macs: this.checkMacs(body.macs, target),
            macsChosen: body.macs !== undefined,
            until: until.until ?? null,
            client,
            fromWindow,
            ...(caller && this.hasSession(caller) ? { createdBy: caller } : {})
        })
        if (!notice) throw new ControlApiError(409, 'too_many', 'Too many notices. Remove ended ones first.')
        return { notice: this.describeNotice(notice.id)! }
    }

    updateNotice(id: string, body: Record<string, unknown>, fromWindow = false): { notice: ApiNotice } {
        const store = this.noticeStore()
        const notice = store.get(this.requireNotice(id))!
        if (notice.releasedAt !== undefined) throw new ControlApiError(409, 'released', 'This notice was released; make a new one.')
        const patch: NoticePatch = {}
        if (body.requestReply !== undefined) patch.requestReply = noticeReply(body.requestReply)
        if (body.text !== undefined) {
            const text = checkNoticeText(body.text)
            if (!text.ok) throw new ControlApiError(400, 'bad_request', text.message)
            patch.text = text.text
        }
        const until = checkNoticeUntil({ until: body.until, days: body.days, untilReleased: body.untilReleased }, { required: false })
        if (!until.ok) throw new ControlApiError(400, 'bad_request', until.message)
        if (until.until !== undefined) patch.until = until.until
        if (body.to !== undefined || body.target !== undefined) {
            patch.target = this.checkTarget(body.to ?? body.target)
        }
        // which Macs follows who it is for, unless somebody chose them
        if (notice.macs !== undefined && (patch.target || body.macs !== undefined)) {
            const target = patch.target ?? notice.target
            const chosen = body.macs ?? (notice.macsChosen && !target.folderIds?.length ? notice.macs : undefined)
            patch.macs = this.checkMacs(chosen, target)
            patch.macsChosen = body.macs !== undefined
        }
        if (Object.keys(patch).length === 0) throw new ControlApiError(400, 'bad_request', 'Give text, requestReply, to, until, days or untilReleased to change.')
        store.update(notice.id, { ...patch, fromWindow })
        return { notice: this.describeNotice(notice.id)! }
    }

    releaseNotice(id: string, body: Record<string, unknown>, fromWindow = false): { notice: ApiNotice } {
        const store = this.noticeStore()
        const noticeId = this.requireNotice(id)
        const refs = body.sessions === undefined || body.sessions === null ? [] : body.sessions
        if (!Array.isArray(refs) || refs.some((r) => typeof r !== 'string')) throw new ControlApiError(400, 'bad_request', 'sessions must be a list of session ids')
        if (body.text !== undefined && body.text !== null && typeof body.text !== 'string') throw new ControlApiError(400, 'bad_request', 'text must be a string')
        const releaseText = typeof body.text === 'string' && body.text.trim() ? checkNoticeText(body.text) : null
        if (releaseText && !releaseText.ok) throw new ControlApiError(400, 'bad_request', releaseText.message)
        const to: string[] = []
        for (const ref of refs as string[]) {
            const sessionId = this.resolveSessionRef(ref) ?? this.sessionElsewhere(noticeId, ref)
            if (!sessionId) throw new ControlApiError(404, 'not_found', `No session "${ref}".`)
            if (!to.includes(sessionId)) to.push(sessionId)
        }
        const macs = this.deps.noticeMacs?.() ?? []
        const notice = store.get(noticeId)!
        const here = this.noticeSessionList().filter((session) => to.includes(session.id) && releasedFromHere(notice, session, macs)).map((session) => session.id)
        const result = store.release(noticeId, { to, fromWindow, ...(notice.macs === undefined ? {} : { here }), ...(releaseText?.ok ? { text: releaseText.text } : {}) })
        if (result === 'already') throw new ControlApiError(409, 'released', 'This notice was already released.')
        return { notice: this.describeNotice(noticeId)! }
    }

    removeNotice(id: string): { removed: true } {
        this.noticeStore().remove(this.requireNotice(id))
        return { removed: true }
    }

    /**
     * A change of a notice from a window or a caller: here when it was made here, else asked of the Mac it was made on
     * (decision 0034) — that Mac brings it back to this one.
     */
    async changeNotice(id: string, change: 'update' | 'release' | 'remove', body: Record<string, unknown> = {}, fromWindow = false): Promise<{ notice: ApiNotice } | { removed: true }> {
        id = this.requireNotice(id)
        const { origin } = this.noticeStore().get(id)!
        if (origin && change === 'release' && body.here === true) {
            this.noticeStore().stopHere(id)
            return { notice: this.describeNotice(id)! }
        }
        if (!origin) return change === 'update' ? this.updateNotice(id, body, fromWindow) : change === 'release' ? this.releaseNotice(id, body, fromWindow) : this.removeNotice(id)
        if (!this.deps.askOwner) throw new ControlApiError(409, 'made_elsewhere', `This notice was made on ${origin.name}; change it there.`)
        if (change === 'update' && body.requestReply !== undefined) {
            noticeReply(body.requestReply)
            const health = await this.deps.readOwner?.(origin.id, '/v1/health')
            if (health && !health.ok) throw new ControlApiError(health.status ?? 502, health.code ?? `owner_${health.why}`, health.message)
            if (!supportsNoticeReply(health?.body)) throw new ControlApiError(409, 'needs_update', NOTICE_REPLY_UNSUPPORTED)
        }
        const path = `/v1/notices/${encodeURIComponent(id)}`
        const result = await this.deps.askOwner(origin.id, change === 'remove'
            ? { method: 'DELETE', path }
            : { method: 'POST', path: change === 'release' ? `${path}/release` : path, body })
        if (!result.ok) throw new ControlApiError(result.why === 'refused' || result.why === 'changed' ? 409 : 502, result.code ?? `owner_${result.why}`, result.message)
        return result.body as { notice: ApiNotice } | { removed: true }
    }

    /** `POST /v1/notice-copies`: the notices made on another Mac that this one should have; the rest of its copies go. */
    keepNoticeCopies(body: Record<string, unknown>): { copies: Array<{ id: string; version: number; sessions: NoticeSessionView[] }> } {
        const origin = noticeOrigin(body.origin)
        const keep = body.keep
        if (!Array.isArray(keep) || keep.length > NOTICE_LIST_MAX || keep.some((id) => typeof id !== 'string')) throw badNotice('keep must be a list of ids')
        const kept = this.noticeStore().keepCopies(origin, new Set(keep as string[]))
        const sessions = this.noticeSessionList()
        return { copies: kept.map((notice) => ({ id: notice.id, version: notice.updatedAt, sessions: this.ownRows(notice, sessions) })) }
    }

    /** `POST /v1/notice-copies/:id`: a notice made on another Mac, or a newer version of it. Taking it twice changes nothing. */
    receiveNotice(id: string, body: Record<string, unknown>): { sessions: NoticeSessionView[] } {
        const store = this.noticeStore()
        const origin = noticeOrigin(body.origin)
        const sent = (body.notice && typeof body.notice === 'object' ? body.notice : {}) as Record<string, unknown>
        // the end of a notice it was given before is taken from any Mac it had it from
        if (sent.releasedAt === undefined || !store.hadCopy(id, origin)) this.checkNoticeSender(origin.id)
        if (!NOTICE_ID.test(id)) throw badNotice('id is not a notice id')
        const text = checkNoticeText(sent.text)
        if (!text.ok) throw badNotice(text.message)
        if (sent.until !== null && (typeof sent.until !== 'string' || !isDayKey(sent.until))) throw badNotice('until must be a date or null')
        const ids = (key: string): string[] => {
            const list = sent[key] ?? []
            if (!Array.isArray(list) || list.length > NOTICE_LIST_MAX || list.some((v) => typeof v !== 'string' || !NOTICE_ID.test(v))) throw badNotice(`${key} must be a list of session ids`)
            return list as string[]
        }
        // sessions are named by id: one that does not run here simply matches nothing
        const target = checkNoticeTarget(sent.target, { session: (ref) => (NOTICE_ID.test(ref) ? ref : null), folder: () => null })
        if (!target.ok) throw badNotice(target.message)
        const time = (key: string): number | undefined => {
            const at = sent[key]
            if (at !== undefined && (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0)) throw badNotice(`${key} must be a time`)
            return at
        }
        const [createdAt, updatedAt, releasedAt] = [time('createdAt'), time('updatedAt'), time('releasedAt')]
        if (!createdAt || !updatedAt) throw badNotice('createdAt and updatedAt are required')
        const releaseText = sent.releaseText === undefined ? undefined : checkNoticeText(sent.releaseText)
        if (releaseText && !releaseText.ok) throw badNotice(releaseText.message)
        const sessions = this.noticeSessionList()
        const taken = store.receive({
            id, text: text.text, requestReply: noticeReply(sent.requestReply), target: target.target, until: sent.until as string | null, createdAt, updatedAt, reached: ids('reached'),
            ...(releasedAt ? { releasedAt, releaseTo: ids('releaseTo') } : {}), ...(releaseText?.ok ? { releaseText: releaseText.text } : {})
        }, origin, new Set(sessions.filter((session) => !session.runsOn).map((session) => session.id)))
        if (taken === 'full') throw new ControlApiError(409, 'too_many', 'Too many notices here. Remove ended ones first.')
        if (taken === 'not_yours') throw new ControlApiError(409, 'not_yours', 'A notice with this id was made on another Mac.')
        return { sessions: this.ownRows(store.get(id)!, sessions) }
    }

    private checkNoticeSender(macId: string): void {
        if (this.deps.macGroup?.takesFrom(macId) === false) throw new ControlApiError(409, 'not_in_group', 'This Mac takes notices only from the Macs of its group (Settings › Remote hosts › My Macs).')
    }

    private ownRows(notice: Notice, sessions: NoticeSessionInfo[]): NoticeSessionView[] {
        return viewNotice(notice, sessions, { folder: () => undefined, session: () => undefined }).sessions.map(noticeRowForMac)
    }

    /**
     * Which Macs a new notice is for: every listed one unless the caller says otherwise. Session folders exist on one
     * Mac only. Chosen sessions go to the Macs they run on, so the others are not shown a notice for nobody of theirs.
     */
    private checkMacs(value: unknown, target: NoticeTarget): NoticeMacs {
        const macs = (this.deps.noticeMacs?.() ?? []).filter((mac) => !mac.outside)
        if (target.folderIds?.length) {
            if (value !== undefined && value !== 'this') throw new ControlApiError(400, 'bad_target', FOLDERS_ARE_LOCAL)
            return 'this'
        }
        if (value === 'this') return 'this'
        if (Array.isArray(value)) {
            const ids = value.map((ref) => macs.find((mac) => mac.id === ref || (typeof ref === 'string' && mac.name.toLowerCase() === ref.trim().toLowerCase()))?.id)
            if (!ids.length || ids.some((id) => !id)) throw new ControlApiError(400, 'bad_target', `macs must be "all", "this", or names of Macs listed here: ${macs.filter((mac) => mac.id).map((mac) => mac.name).join(', ') || 'none'}`)
            return [...new Set(ids as string[])]
        }
        if (value !== undefined && value !== 'all') throw new ControlApiError(400, 'bad_target', 'macs must be "all", "this", or a list of Macs')
        const onlySessions = target.sessionIds?.length && !target.all && !target.tags?.length && !target.roles?.length
        if (!onlySessions) return 'all'
        const destinations = this.noticeSessionList().filter((session) => target.sessionIds!.includes(session.id)).flatMap((session) => session.runsOn ?? [])
        if (!destinations.length) return 'this'
        const ids = destinations.map((destination) => macs.find((mac) => mac.targets.includes(destination))?.id)
        return ids.every((id): id is string => !!id) ? [...new Set(ids)] : 'all'
    }

    /** A session of another Mac as that Mac's rows name it, by id or the start of one. */
    private sessionElsewhere(noticeId: string, ref: string): string | null {
        const ids = [...new Set(Object.values(this.noticeStore().get(noticeId)?.delivered ?? {}).flatMap((mac) => mac.rows.map((row) => row.sessionId)))]
        if (ids.includes(ref)) return ref
        const matches = ref.length < 8 ? [] : ids.filter((id) => id.startsWith(ref))
        return matches.length === 1 ? matches[0] : null
    }

    private noticeStore(): NoticeStore {
        if (!this.deps.notices) throw new ControlApiError(404, 'not_found', 'Session notices are not available in this build.')
        return this.deps.notices
    }

    private requireNotice(id: string): string {
        if (!this.noticeStore().get(id)) throw new ControlApiError(404, 'notice_not_found', `No notice with id ${id}.`)
        return id
    }

    private checkTarget(value: unknown): NoticeTarget {
        const checked = checkNoticeTarget(value, {
            session: (ref) => this.resolveSessionRef(ref),
            folder: (ref) => {
                const found = this.deps.sessionFolders.resolve(ref)
                if (found === 'ambiguous') throw this.ambiguousFolder(ref)
                return found ? found.id : null
            }
        })
        if (!checked.ok) throw new ControlApiError(400, 'bad_target', checked.message)
        return checked.target
    }

    /** A session's id, or a prefix of it of 8 characters or more that names one session (what a session link shows). */
    private resolveSessionRef(ref: string): string | null {
        const ids = [...this.sessionIds()]
        if (ids.includes(ref)) return ref
        if (ref.length < 8) return null
        const matches = ids.filter((id) => id.startsWith(ref))
        return matches.length === 1 ? matches[0] : null
    }

    private noticeSessionList(): NoticeSessionInfo[] {
        return this.deps.noticeSessions?.() ?? []
    }

    private describeNotice(id: string, sessions = this.noticeSessionList(), names = this.nameIndex()): ApiNotice | null {
        const notice = this.noticeStore().get(id)
        if (!notice) return null
        const view = viewNotice(notice, sessions, {
            folder: (folderId) => this.deps.sessionFolders.list().find((f) => f.id === folderId)?.name,
            session: (sessionId) => names.sessions.get(sessionId)
        }, new Date(), this.deps.noticeMacs?.() ?? [])
        const iso = (at: number | undefined | null): string | null => (typeof at === 'number' ? new Date(at).toISOString() : null)
        return {
            ...view,
            line: noticeLine(notice),
            createdAt: iso(view.createdAt)!,
            updatedAt: iso(view.updatedAt)!,
            releasedAt: iso(view.releasedAt),
            sessions: view.sessions.map(({ at, sentAt, readAt, release, ...row }) => ({
                ...row,
                at: iso(at),
                sentAt: iso(sentAt),
                readAt: iso(readAt),
                release: release ? { ...release, at: iso(release.at)! } : null
            }))
        }
    }

    listInbox(options: { unreadOnly?: boolean } = {}): { unreadCount: number; requests: ApiInboxRequest[] } {
        return {
            unreadCount: this.deps.inbox.unreadCount(),
            requests: this.deps.inbox.list(options).map((r) => this.describeInbox(r))
        }
    }

    readInbox(requestId: string): ApiInboxRequest {
        const request = this.deps.inbox.markRead(requestId)
        if (!request) throw new ControlApiError(404, 'not_found', `No inbox request with id ${requestId}.`)
        return this.describeInbox(request)
    }

    /** Requests read on another Mac. */
    readInboxSeen(input: unknown): { read: number } {
        if (!Array.isArray(input) || input.length > INBOX_READS_MAX) throw new ControlApiError(400, 'bad_request', `requests must be a list of at most ${INBOX_READS_MAX} { id, seenAt }.`)
        const requests = input.map((entry): ReadRequest => {
            const { id, seenAt, clear } = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
            if (typeof id !== 'string' || typeof seenAt !== 'number' || !Number.isFinite(seenAt)) throw new ControlApiError(400, 'bad_request', 'Each request needs an id and seenAt.')
            return { id, seenAt, ...(clear === true ? { clear } : {}) }
        })
        return { read: this.deps.inbox.markSeen(requests) }
    }

    private describeInbox(request: InboxRequest): ApiInboxRequest {
        const { at, createdAt, readAt, ...rest } = request
        const found = this.workspaces()
            .flatMap((workspace) => workspace.sessions.map((session) => ({ workspace, session })))
            .find(({ session }) => session.id === request.sessionId)
        return {
            ...rest,
            sessionName: found?.session.name ?? '',
            workspaceName: found?.workspace.name ?? '',
            read: Boolean(readAt),
            at: new Date(at).toISOString(),
            createdAt: new Date(createdAt).toISOString(),
            readAt: readAt ? new Date(readAt).toISOString() : null
        }
    }

    listChecklists(options: { status?: ChecklistStatus; project?: string; tag?: string } = {}): { checklists: ApiChecklist[] } {
        const workspaceId = options.project ? this.requireProject(options.project).id : undefined
        const names = this.nameIndex()
        return {
            checklists: this.deps.checklists
                .list({ status: options.status ?? 'open', workspaceId, tag: options.tag })
                .map((c) => this.describeChecklist(c, names))
        }
    }

    getChecklist(ref: string): ApiChecklist {
        return this.describeChecklist(this.requireChecklist(ref))
    }

    createChecklist(input: CreateChecklistInput): { checklist: ApiChecklist; created: boolean } {
        const check = checkChecklistInput(input, { requireTitle: true })
        if (!check.ok) throw new ControlApiError(400, 'bad_request', check.message)
        const items = input.items === undefined ? { ok: true as const, items: [] } : checkNewItems(input.items)
        if (!items.ok) throw new ControlApiError(400, 'bad_request', items.message)
        for (const item of items.items) this.requireAssignee(item.assignee)
        const workspaceId = this.projectOf(input.project)
        const result = this.deps.checklists.create({
            title: check.title!,
            tags: check.tags,
            starred: check.starred,
            ...(check.due ? { due: check.due } : {}),
            ...(workspaceId ? { workspaceId } : {}),
            items: items.items,
            client: input.client,
            ...(input.caller && this.hasSession(input.caller) ? { createdBy: input.caller } : {}),
            isBot: !!input.caller && !!this.findSession(input.caller)?.session.bot
        })
        if (!result) throw this.tooMany()
        return { checklist: this.describeChecklist(result.checklist), created: result.created }
    }

    updateChecklist(ref: string, input: { starred?: unknown; tags?: unknown; title?: unknown; due?: unknown; project?: unknown }): ApiChecklist {
        const check = checkChecklistInput(input, { requireTitle: false })
        if (!check.ok) throw new ControlApiError(400, 'bad_request', check.message)
        const { ok: _ok, ...patch } = check
        const project = input.project === undefined ? undefined : input.project === null || input.project === '' ? null : this.projectOf(input.project)
        if (Object.keys(patch).length === 0 && project === undefined) {
            throw new ControlApiError(400, 'bad_request', 'Send at least one of title, due, project, starred or tags.')
        }
        const target = this.requireChecklist(ref)
        const updated = this.deps.checklists.update(target.id, { ...patch, ...(project !== undefined ? { workspaceId: project } : {}) })
        return this.describeChecklist(updated ?? target)
    }

    removeChecklist(ref: string): void {
        this.deps.checklists.remove(this.requireChecklist(ref).id)
    }

    addChecklistItems(ref: string, itemsInput: unknown): { checklist: ApiChecklist; added: number } {
        const items = checkNewItems(itemsInput)
        if (!items.ok) throw new ControlApiError(400, 'bad_request', items.message)
        if (items.items.length === 0) throw new ControlApiError(400, 'bad_request', 'items is empty')
        for (const item of items.items) this.requireAssignee(item.assignee)
        const target = this.requireChecklist(ref)
        const result = this.deps.checklists.addItems(target.id, items.items)
        if (!result) throw this.tooMany()
        return { checklist: this.describeChecklist(result.checklist), added: result.added }
    }

    /** Digests of what an edit would change, for `?rev=` (decision 0034). */
    /** By its id only: what is removed as it was seen is never another that has this id for its title. */
    checklistRev(id: string): string {
        const target = this.deps.checklists.get(id)
        if (!target) throw new ControlApiError(404, 'checklist_not_found', `No checklist "${id}".`)
        return checklistRev(target)
    }

    checklistHeadRev(ref: string): string {
        return checklistHeadRev(this.requireChecklist(ref))
    }

    /** A checklist with the digests of all of it, read at one moment. */
    checklistWithRevs(ref: string): { checklist: ApiChecklist } & ChecklistRevs {
        const target = this.requireChecklist(ref)
        return {
            checklist: this.describeChecklist(target), rev: checklistRev(target), headRev: checklistHeadRev(target),
            itemRevs: Object.fromEntries(target.items.map((item) => [item.id, checklistItemRev(item)]))
        }
    }

    checklistItemRev(ref: string, itemRef: unknown): string {
        const target = this.requireChecklist(ref)
        const itemId = this.requireItem(target, itemRef)
        return checklistItemRev(target.items.find((item) => item.id === itemId)!)
    }

    /** Who asks, for the Mac a question is passed on to: the session, and the Mac it runs on. */
    askerHere(sessionId: string | undefined): { askedBy?: string; askedOn?: string } {
        return sessionId ? { askedBy: sessionId, askedOn: this.deps.macRunning?.(this.findSession(sessionId)?.session.remote) } : {}
    }

    /**
     * The session a passed-on question came from, when this Mac shows that Mac's session. One under the same id on
     * another Mac, or here (one Mac's data copied to another), is a different one: the answer must not be typed there.
     */
    askerElsewhere(sessionId: unknown, macId: unknown): string | undefined {
        const remote = typeof sessionId === 'string' ? this.findSession(sessionId)?.session.remote : undefined
        return remote && typeof macId === 'string' && this.deps.macRunning?.(remote) === macId ? (sessionId as string) : undefined
    }

    /**
     * Text, done, and the work fields of one item: assignee ("bot:<name>" / "session:<id>" / null),
     * status, doneMeans, wait, due and ask (needs_you). `caller` is recorded as who asked.
     */
    /** `dueSeen`: the deadline the edit was made from, null for none. Another one set meanwhile is not written over. */
    updateChecklistItem(ref: string, itemRef: unknown, input: ItemEditInput, caller?: string, dueSeen?: string | null): ApiChecklist {
        const target = this.requireChecklist(ref)
        const itemId = this.requireItem(target, itemRef)
        const patch: { text?: string; done?: boolean } = {}
        if (input.text !== undefined) {
            if (typeof input.text !== 'string' || !cleanText(input.text)) throw new ControlApiError(400, 'bad_request', 'text must be a non-empty string')
            patch.text = cleanText(input.text)
        }
        if (input.done !== undefined) {
            if (typeof input.done !== 'boolean') throw new ControlApiError(400, 'bad_request', 'done must be true or false')
            patch.done = input.done
        }
        const work = checkItemWork(input)
        if (!work.ok) throw this.workError(work)
        const hasWork = Object.keys(work.patch).length > 0
        const status = work.patch.status
        // Only the state can conflict: done says done or not, status says which state — they must agree.
        if (patch.done !== undefined && status !== undefined && patch.done !== (status === 'done')) {
            throw new ControlApiError(400, 'bad_request', `done: ${patch.done} and status: ${status} say different things — send one.`)
        }
        if (Object.keys(patch).length === 0 && !hasWork) {
            throw new ControlApiError(400, 'bad_request', 'Send text, done, assignee, status, doneMeans, wait, due or ask.')
        }
        this.requireAssignee(work.patch.assignee)
        const due = target.items.find((item) => item.id === itemId)?.due ?? null
        if (dueSeen !== undefined && due !== dueSeen && due !== work.patch.due) {
            throw new ControlApiError(409, ITEM_CHANGED_CODE, 'Its deadline was changed meanwhile. What it says now is shown — look, then try again.')
        }
        const asker = caller && this.hasSession(caller) ? caller : undefined
        const result = this.deps.checklists.setItemWork(target.id, itemId, work.patch, asker, Date.now(), patch)
        if (result === 'missing') throw new ControlApiError(404, 'item_not_found', `No item ${String(itemRef)} in "${target.title}".`)
        if (!result.ok) throw this.workError(result)
        return this.describeChecklist(result.checklist)
    }

    /** The user's (or a lead's) answer to a needs_you item: the item goes back to working. */
    answerChecklistItem(ref: string, itemRef: unknown, text: unknown, client: string, expect: { itemId?: unknown; askId?: unknown; anyway?: true; recordOnly?: true } = {}): ApiChecklist {
        const answer = checkAnswer(text)
        if (!answer.ok) throw this.workError(answer)
        for (const key of ['itemId', 'askId'] as const) {
            if (expect[key] !== undefined && (typeof expect[key] !== 'string' || !expect[key])) {
                throw new ControlApiError(400, 'bad_request', `${key} must be a non-empty string`)
            }
        }
        const { target, itemId } = this.expectedItem(ref, itemRef, expect.itemId)
        const result = this.deps.checklists.answerItem(target.id, itemId, answer.text, client, Date.now(), expect.askId as string | undefined, expect.anyway, expect.recordOnly)
        if (result === 'missing') throw new ControlApiError(404, 'item_not_found', `No item ${String(itemRef)} in "${target.title}".`)
        if (!result.ok) throw this.workError(result)
        return this.describeChecklist(result.checklist)
    }

    /** The question of a needs_you item is read, or unread again: only what counts as waiting for a look changes. */
    markChecklistQuestionRead(ref: string, itemRef: unknown, input: { read?: unknown; itemId?: unknown; askId?: unknown } = {}, caller?: string): ApiChecklist {
        const { read = true, itemId: expectedItem, askId } = input
        if (typeof read !== 'boolean') throw new ControlApiError(400, 'bad_request', 'read must be true or false')
        for (const [key, value] of Object.entries({ itemId: expectedItem, askId })) {
            if (value !== undefined && (typeof value !== 'string' || !value)) throw new ControlApiError(400, 'bad_request', `${key} must be a non-empty string`)
        }
        const { target, itemId } = this.expectedItem(ref, itemRef, expectedItem)
        const waiting = target.items.find((item) => item.id === itemId && itemState(item) === 'needs_you')?.ask
        if (read && caller && waiting?.by === caller && (askId ?? waiting.id) === waiting.id) {
            throw new ControlApiError(409, 'own_question', 'This session asked the question, so it cannot mark it read. The user does that in the app.')
        }
        const result = this.deps.checklists.markAskRead(target.id, itemId, read, askId as string | undefined)
        if (result === 'missing') throw new ControlApiError(404, 'item_not_found', `No item ${String(itemRef)} in "${target.title}".`)
        if (!result.ok) throw this.workError(result)
        return this.describeChecklist(result.checklist)
    }

    /** A number names whatever item is at that place now: an item removed above moves the rest up. */
    private expectedItem(ref: string, itemRef: unknown, expected: unknown): { target: Checklist; itemId: string } {
        const target = this.requireChecklist(ref)
        const itemId = this.requireItem(target, itemRef)
        if (expected !== undefined && expected !== itemId) {
            throw new ControlApiError(409, 'item_changed', `Item ${String(itemRef)} of "${target.title}" is another item now — read the checklist again.`)
        }
        return { target, itemId }
    }

    /**
     * Items across every checklist: `assignee` "bot:<name>" or "session:<id>", `status` one or
     * more states (comma-separated), `open` only planned · working · waiting · needs_you.
     */
    listChecklistItems(input: { assignee?: unknown; status?: unknown; open?: boolean } = {}): { items: ApiChecklistItemRef[] } {
        const filter: ItemFilter = {}
        if (input.assignee !== undefined) {
            const assignee = parseAssignee(input.assignee)
            if (!assignee) throw new ControlApiError(400, 'bad_request', 'assignee must be "bot:<name>" or "session:<id>"')
            filter.assignee = assignee
        }
        if (input.status !== undefined) {
            const words = Array.isArray(input.status) ? input.status : String(input.status).split(',')
            const states = words.map(parseItemState)
            if (states.length === 0 || states.some((s) => !s)) {
                throw new ControlApiError(400, 'bad_request', 'status takes planned, working, waiting, needs_you, done, canceled (comma-separated)')
            }
            filter.states = states as ItemState[]
        }
        if (input.open) filter.open = true
        const names = this.nameIndex()
        return {
            items: this.deps.checklists.items(filter).map(({ checklist, item, n }) => ({
                checklistId: checklist.id,
                checklistTitle: checklist.title,
                ...this.describeItem(item, n, names)
            }))
        }
    }

    private requireAssignee(assignee: ChecklistAssignee | null | undefined): void {
        if (assignee?.kind === 'session' && !this.hasSession(assignee.id)) {
            throw new ControlApiError(404, 'session_not_found', `No session with id ${assignee.id} to assign the item to.`)
        }
    }

    private workError(failure: Exclude<WorkCheck<object>, { ok: true }>): ControlApiError {
        return new ControlApiError(WORK_ERROR_STATUS[failure.code], failure.code, failure.message)
    }

    removeChecklistItem(ref: string, itemRef: unknown): ApiChecklist {
        const target = this.requireChecklist(ref)
        const itemId = this.requireItem(target, itemRef)
        return this.describeChecklist(this.deps.checklists.removeItem(target.id, itemId) ?? target)
    }

    /**
     * The same call on the Mac that has the checklist, when this one has none by that id or title; null: it is this Mac's
     * to answer. A checklist here wins over one of the same title elsewhere; two elsewhere are refused.
     */
    async onChecklistOwner(ref: string, call: (ref: string) => OwnerRequest | { method: 'GET'; path: string }, forwarded = false): Promise<{ body: unknown } | null> {
        if (forwarded || this.deps.checklists.resolve(ref)) return null
        const there = this.deps.checklistElsewhere?.(ref) ?? null
        if (!there || !this.deps.askOwner || !this.deps.readOwner) return null
        if ('ambiguous' in there) {
            const macs = there.ambiguous.join(', ')
            throw new ControlApiError(409, 'ambiguous_checklist', there.sameId
                ? `More than one Mac has the checklist ${ref}: ${macs}. Ask the one you mean, by that name: /v1/hosts/<name>/api/v1/checklists/…`
                : `More than one Mac has a checklist titled "${ref}": ${macs}. Use its id.`)
        }
        // by the title it was named by, when it was: its own Mac knows which checklist has that title now
        const request = call(encodeURIComponent(there.ref))
        // «delete Release» said twice removes the one here, then would go on to another Mac's of that title
        if (request.method === 'DELETE' && there.ref !== there.id && request.path.split('/').length === 4) {
            throw new ControlApiError(409, 'checklist_elsewhere', `No checklist "${ref}" on this Mac; ${there.macName} has one. To delete that one, name it by its id: ${there.id}`)
        }
        const failed = (answer: Exclude<OwnerCallResult, { ok: true }>): ControlApiError => new ControlApiError(answer.status ?? 502, answer.code ?? `owner_${answer.why}`, answer.message)
        if (request.method === 'POST' && carriesItemDue(request.path, request.body)) {
            const health = await this.deps.readOwner(there.macId, '/v1/health')
            if (!health.ok) throw failed(health)
            if (!hasFeature(health.body, CHECKLIST_ITEM_DUE_FEATURE)) throw new ControlApiError(409, 'needs_update', CHECKLIST_ITEM_DUE_UNSUPPORTED)
        }
        const patch = (request.method === 'POST' ? request.body : undefined) as { tags?: unknown; starred?: unknown } | undefined
        if (request.method === 'POST' && request.path.split('/').length === 4 && (patch?.tags !== undefined || patch?.starred !== undefined)) {
            const read = await this.deps.readOwner(there.macId, request.path)
            if (!read.ok) throw failed(read)
            const body = read.body as { checklist?: unknown; headRev?: unknown } | null
            const checklist = readOwnerChecklist(body?.checklist)
            if (patch.starred !== undefined && checklist?.starred === undefined) throw new ControlApiError(409, 'needs_update', CHECKLIST_STAR_UNSUPPORTED)
            if (patch.tags !== undefined && !checklist?.tags) throw new ControlApiError(409, 'needs_update', CHECKLIST_TAGS_UNSUPPORTED)
            if (isChecklistStarOnly(patch)) delete request.rev
            else {
                if (typeof body?.headRev !== 'string' || !body.headRev) {
                    throw new ControlApiError(409, 'needs_update', patch.starred !== undefined ? CHECKLIST_STAR_UNSUPPORTED : CHECKLIST_TAGS_UNSUPPORTED)
                }
                request.rev ??= body.headRev
            }
        }
        const result = request.method === 'GET' ? await this.deps.readOwner(there.macId, request.path) : await this.deps.askOwner(there.macId, request as OwnerRequest)
        if (!result.ok && isOlderForRead(request.path, result)) throw new ControlApiError(409, 'needs_update', CHECKLIST_READ_UNSUPPORTED)
        if (!result.ok) throw new ControlApiError(result.status ?? (result.why === 'unreachable' || result.why === 'unknown' ? 502 : 409), result.code ?? `owner_${result.why}`, result.message)
        return { body: result.body }
    }

    private requireChecklist(ref: string): Checklist {
        const found = this.deps.checklists.resolve(ref)
        if (found === 'ambiguous') {
            throw new ControlApiError(409, 'ambiguous_checklist', `More than one checklist is titled "${ref}". Use its id (checklist_list).`)
        }
        if (!found) throw new ControlApiError(404, 'checklist_not_found', `No checklist "${ref}".`)
        return found
    }

    private requireItem(checklist: Checklist, ref: unknown): string {
        if (ref === undefined || ref === null || ref === '') throw new ControlApiError(400, 'bad_request', 'item is required (its number from 1, or its id)')
        const asNumber = typeof ref === 'number' ? ref : typeof ref === 'string' && /^\d+$/.test(ref.trim()) ? Number(ref.trim()) : null
        const item =
            asNumber !== null
                ? checklist.items[asNumber - 1]
                : typeof ref === 'string'
                  ? checklist.items.find((i) => i.id === ref)
                  : undefined
        if (!item) {
            throw new ControlApiError(404, 'item_not_found', `No item ${String(ref)} in "${checklist.title}" (it has ${checklist.items.length}).`)
        }
        return item.id
    }

    private projectOf(value: unknown): string | undefined {
        if (value === undefined || value === null || value === '') return undefined
        if (typeof value !== 'string') throw new ControlApiError(400, 'bad_request', 'project must be a workspace id, name or path')
        return this.requireProject(value).id
    }

    private requireProject(ref: string): Workspace {
        const workspaces = this.workspaces()
        const byId = workspaces.find((w) => w.id === ref)
        if (byId) return byId
        if (path.isAbsolute(ref)) {
            const target = existsSync(ref) ? canonicalPath(ref) : path.resolve(ref)
            const byPath = workspaces.find((w) => (existsSync(w.path) ? canonicalPath(w.path) : path.resolve(w.path)) === target)
            if (byPath) return byPath
        }
        const needle = ref.trim().toLowerCase()
        const byName = workspaces.filter((w) => w.name.trim().toLowerCase() === needle)
        if (byName.length > 1) {
            throw new ControlApiError(409, 'ambiguous_project', `More than one workspace is named "${ref}". Use its id or path (list_workspaces).`)
        }
        if (!byName[0]) throw new ControlApiError(404, 'workspace_not_found', `No workspace "${ref}" (id, name or path).`)
        return byName[0]
    }

    private tooMany(): ControlApiError {
        return new ControlApiError(409, 'too_many', 'Too many checklists or items. Remove finished checklists first.')
    }

    private nameIndex(): { workspaces: Map<string, string>; sessions: Map<string, string> } {
        const workspaces = new Map<string, string>()
        const sessions = new Map<string, string>()
        for (const workspace of this.workspaces()) {
            workspaces.set(workspace.id, workspace.name)
            for (const session of workspace.sessions) sessions.set(session.id, session.name)
        }
        return { workspaces, sessions }
    }

    private describeChecklist(checklist: Checklist, names = this.nameIndex()): ApiChecklist {
        const done = checklist.items.filter((i) => i.doneAt !== undefined).length
        const canceled = checklist.items.filter((i) => isItemClosed(i) && i.doneAt === undefined).length
        const complete = isComplete(checklist)
        const workspaceName = checklist.workspaceId ? names.workspaces.get(checklist.workspaceId) ?? null : null
        return {
            id: checklist.id,
            title: checklist.title,
            tags: checklist.tags ?? [],
            starred: checklist.starred === true,
            workspaceId: workspaceName !== null ? checklist.workspaceId! : null,
            workspaceName,
            due: checklist.due ?? null,
            overdue: !complete && checklist.due !== undefined && checklist.due < localDateKey(),
            done,
            canceled,
            total: checklist.items.length,
            complete,
            items: checklist.items.map((item, index) => this.describeItem(item, index + 1, names)),
            client: checklist.client,
            createdBy: checklist.createdBy ?? null,
            createdByName: checklist.createdBy ? names.sessions.get(checklist.createdBy) ?? null : null,
            createdAt: new Date(checklist.createdAt).toISOString(),
            updatedAt: new Date(checklist.updatedAt).toISOString()
        }
    }

    private describeItem(item: ChecklistItem, n: number, names: { sessions: Map<string, string> }): ApiChecklistItem {
        const iso = (ms: number): string => new Date(ms).toISOString()
        const assignee = item.assignee
        return {
            id: item.id,
            n,
            text: item.text,
            done: item.doneAt !== undefined,
            doneAt: item.doneAt !== undefined ? iso(item.doneAt) : null,
            status: itemState(item),
            assignee: !assignee
                ? null
                : assignee.kind === 'bot'
                  ? { kind: 'bot', name: assignee.name }
                  : { kind: 'session', id: assignee.id, name: names.sessions.get(assignee.id) ?? null, closed: !names.sessions.has(assignee.id) },
            doneMeans: item.doneMeans ?? null,
            wait: item.wait ?? null,
            due: item.due ?? null,
            overdue: !!item.due && !isItemClosed(item) && isItemDuePast(item.due, localMinute()),
            ask: item.ask
                ? { id: item.ask.id ?? null, text: item.ask.text, replies: item.ask.replies, at: iso(item.ask.at), by: item.ask.by ?? null, byName: item.ask.by ? names.sessions.get(item.ask.by) ?? null : null, readAt: item.ask.readAt ? iso(item.ask.readAt) : null }
                : null,
            answer: item.answer
                ? {
                    text: item.answer.text,
                    at: iso(item.answer.at),
                    client: item.answer.client,
                    ...(item.answer.recordedInSession ? { recordedInSession: true as const } : {}),
                    wake: item.answer.wake ? this.describeWake(item.answer.wake) : null
                }
                : null,
            updatedAt: item.updatedAt !== undefined ? iso(item.updatedAt) : null
        }
    }

    clearAiControl(sessionId: string): boolean {
        this.endControlGeneration(sessionId)
        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions?.find((s) => s.id === sessionId)
            if (!session?.aiControl) continue
            this.noteWorkInput(sessionId)
            delete session.aiControl
            this.deps.store.set('workspaces', workspaces)
            this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            return true
        }
        return false
    }

    forgetSession(sessionId: string, source: SessionRemovalSource = 'window'): void {
        this.endControlGeneration(sessionId)
        this.deps.mirror.detach(sessionId)
        this.hostFileFolders.delete(sessionId)
        this.deps.onSessionForgotten?.(sessionId, undefined, source)
        this.deps.terminals.forgetSession(sessionId)
        this.lastEscapeAt.delete(sessionId)
        this.commandAt.delete(sessionId)
        this.openedBy.delete(sessionId)
        this.deps.relations.forget(sessionId, { present: this.sessionIds() })
    }

    async peekSessions(sessionIds: string[]): Promise<SessionPeek[]> {
        const peeks: SessionPeek[] = []
        for (const sessionId of sessionIds) {
            const session = this.findSession(sessionId)?.session
            if (!session) continue
            await this.deps.mirror.flush(sessionId)
            const hook = this.deps.hookStatus(sessionId)
            const summary = this.deps.mirror.summary(sessionId)
            peeks.push({
                sessionId,
                state: this.stateOf(session, DEFAULT_QUIET_MS),
                awaitingInput: this.awaitingQuestion(sessionId, 'status') || hook?.awaitingInput === true,
                ...(this.deps.agentsRun?.(sessionId) ? { agentsRun: true as const } : {}),
                lastLine: summary.text,
                lastLineIsRecap: summary.isRecap,
                lastOutputAt: this.deps.mirror.lastOutputAt(sessionId)
            })
        }
        return peeks
    }

    clearOpenedBy(): void {
        this.openedBy.clear()
    }

    private recordOpened(callerId: string, openedId: string): void {
        if (callerId === openedId) return
        this.openedBy.set(openedId, { caller: callerId, intervened: false })
    }

    afterSessionClosed(workspace: Workspace): void {
        if (workspace.sessions.length) return
        if (!workspace.isHome) {
            this.removeIfSpentEphemeral(workspace.id)
            return
        }
        const settings = this.deps.store.get('settings') as UserSettings | undefined
        if (settings?.showHomeWorkspace !== false || this.deps.holdsWorkspace?.(workspace.id)) return
        this.deps.store.set('workspaces', this.workspaces().filter(w => w.id !== workspace.id))
        this.emit({ type: 'workspaceRemoved', workspaceId: workspace.id })
    }

    private removeIfSpentEphemeral(workspaceId: string): boolean {
        const workspace = this.workspaces().find((w) => w.id === workspaceId)
        if (!workspace?.aiRegistration?.ephemeral || workspace.sessions.length > 0 || this.deps.holdsWorkspace?.(workspaceId)) return false
        if (this.workspaces().some((w) => w.parentWorkspaceId === workspaceId)) return false
        this.removeWorkspace(workspaceId)
        return true
    }

    pruneSpentEphemeral(): void {
        for (const workspace of this.workspaces()) this.removeIfSpentEphemeral(workspace.id)
    }

    private broadcastFolders(): void {
        this.deps.broadcast(SESSION_FOLDERS_CHANNEL, this.deps.sessionFolders.list())
    }

    private ambiguousFolder(ref: string): ControlApiError {
        return new ControlApiError(409, 'ambiguous_folder', `More than one session folder is named "${ref}". Use its id (list the folders).`)
    }

    private requireSessionFolder(ref: string): SessionFolder {
        const found = this.deps.sessionFolders.resolve(ref)
        if (found === 'ambiguous') throw this.ambiguousFolder(ref)
        if (!found) throw new ControlApiError(404, 'folder_not_found', `No session folder "${ref}".`)
        return found
    }

    private describeFolder(folderId: string): ApiSessionFolder {
        return this.listSessionFolders().find((f) => f.id === folderId)!
    }

    private findSession(sessionId: string): { workspace: Workspace; session: TerminalSession } | undefined {
        for (const workspace of this.workspaces()) {
            const session = (workspace.sessions ?? []).find((s) => s.id === sessionId)
            if (session) return { workspace, session }
        }
        return undefined
    }

    private emitUpdated(sessionId: string): void {
        const found = this.findSession(sessionId)
        if (found) this.emit({ type: 'updated', workspaceId: found.workspace.id, sessionId, session: { ...found.session } })
    }

    private folders(): WorkspaceFolder[] {
        return (this.deps.store.get('folders') as WorkspaceFolder[] | undefined) ?? []
    }

    private removeWorkspace(workspaceId: string): void {
        this.deps.onWorkspaceRemoving?.(workspaceId)
        this.deps.store.set('workspaces', this.workspaces().filter((w) => w.id !== workspaceId))
        this.deps.checklists.forgetWorkspace(workspaceId)
        this.emit({ type: 'workspaceRemoved', workspaceId })
    }

    private getWorkspace(workspaceId: string): ApiWorkspace {
        const workspace = this.workspaces().find((w) => w.id === workspaceId)
        if (!workspace) throw new ControlApiError(404, 'workspace_not_found', `No workspace with id ${workspaceId}.`)
        return this.describeWorkspace(workspace, this.folders())
    }

    private describeWorkspace(w: Workspace, folders: WorkspaceFolder[]): ApiWorkspace {
        const folder = w.folderId ? folders.find((f) => f.id === w.folderId) : undefined
        return {
            id: w.id,
            name: w.name,
            path: w.path,
            kind: w.isHome ? 'home' : w.isPlayground ? 'playground' : w.parentWorkspaceId ? 'worktree' : 'folder',
            ...(w.branchName ? { branchName: w.branchName } : {}),
            sessionCount: w.sessions?.length ?? 0,
            aiSessionCount: (w.sessions ?? []).filter(visibleAiControl).length,
            folder: folder ? { id: folder.id, name: folder.name } : null,
            registeredBy: w.aiRegistration ? 'ai' : 'user',
            registeredByClient: w.aiRegistration?.client ?? '',
            ephemeral: w.aiRegistration?.ephemeral === true
        }
    }

    private resolveFolder(requested?: string): { folder: WorkspaceFolder; created: boolean } | null {
        const name = (requested ?? this.defaultFolderName()).trim().slice(0, MAX_NAME_LENGTH)
        if (!name) return null
        const folders = this.folders()
        const found =
            folders.find((f) => f.id === name) ??
            folders.find((f) => f.name.trim().toLowerCase() === name.toLowerCase())
        if (found) return { folder: found, created: false }
        return { folder: { id: uuidv4(), name, isExpanded: true, createdAt: Date.now() }, created: true }
    }

    private defaultFolderName(): string {
        const settings = this.deps.store.get('settings') as UserSettings | undefined
        return { ...DEFAULT_CONTROL_API, ...(settings?.controlApi ?? {}) }.aiFolderName ?? ''
    }

    private workspaces(): Workspace[] {
        return ((this.deps.store.get('workspaces') as Workspace[] | undefined) ?? []).map((w) => ({
            ...w,
            sessions: w.sessions ?? []
        }))
    }

    /** Every stored session's id, from one read of the store. */
    private sessionIds(): Set<string> {
        return new Set(this.workspaces().flatMap((w) => w.sessions.map((s) => s.id)))
    }

    private hasSession(sessionId: string): boolean {
        return this.workspaces().some((w) => w.sessions.some((s) => s.id === sessionId))
    }

    private requireSession(sessionId: string): { workspace: Workspace; session: TerminalSession } {
        for (const workspace of this.workspaces()) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (session) return { workspace, session }
        }
        throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
    }

    private controlled(sessionId: string, details?: { written: boolean }): { workspace: Workspace; session: TerminalSession } {
        const found = this.requireSession(sessionId)
        if (!found.session.aiControl) throw disconnected(details)
        return found
    }

    private controlledSince(sessionId: string, generation: number): { workspace: Workspace; session: TerminalSession } {
        const found = this.controlled(sessionId)
        if (this.controlGeneration(sessionId) !== generation) {
            throw new ControlApiError(409, 'disconnected', 'The session was released or closed, or its terminal was replaced by a new one, while it was being read.')
        }
        return found
    }

    private markAiControlled(sessionId: string, client: string | undefined): { workspace: Workspace; session: TerminalSession } {
        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (!session) continue
            if (!session.aiControl) {
                session.aiControl = { client: client || 'api', since: Date.now() }
                this.deps.store.set('workspaces', workspaces)
                this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            }
            this.deps.mirror.attach(sessionId)
            return { workspace, session }
        }
        throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
    }

    private findTemplate(nameOrId: string): TerminalTemplate | undefined {
        const templates = (this.deps.store.get('customTemplates') as TerminalTemplate[] | undefined) ?? []
        const needle = nameOrId.trim().toLowerCase()
        return templates.find((t) => t.id === nameOrId) ?? templates.find((t) => t.name.trim().toLowerCase() === needle)
    }

    private opensInChat(command: string | undefined, templateOpenIn: string | undefined, remote: boolean): boolean {
        const appView = (this.deps.store.get('settings') as UserSettings | undefined)?.newSessionView
        return newSessionOpensInChat({ command, templateOpenIn, appView, remote, resolveAlias: this.deps.resolveAlias })
    }

    private resolveCommand(template?: string, command?: string): string | undefined {
        if (template && command) {
            throw new ControlApiError(400, 'bad_request', 'Pass either template or command, not both.')
        }
        if (template) {
            const found = this.findTemplate(template)
            if (!found) {
                const names = this.listTemplates().map((t) => t.name).join(', ') || 'none'
                throw new ControlApiError(404, 'template_not_found', `No template named "${template}". Available: ${names}.`)
            }
            return found.command.trim() || undefined
        }
        return command?.trim() || undefined
    }

    private resolveWorkspace(workspaceId?: string, folder?: string): { workspace: Workspace; created: boolean } {
        const workspaces = this.workspaces()

        if (workspaceId) {
            const found = workspaces.find((w) => w.id === workspaceId)
            if (!found) throw new ControlApiError(404, 'workspace_not_found', `No workspace with id ${workspaceId}.`)
            return { workspace: found, created: false }
        }

        if (!folder) throw new ControlApiError(400, 'bad_request', 'Pass path (a folder) or workspaceId.')
        if (!path.isAbsolute(folder)) throw new ControlApiError(400, 'bad_request', 'path must be absolute.')
        if (!existsSync(folder) || !statSync(folder).isDirectory()) {
            throw new ControlApiError(404, 'folder_not_found', `Folder does not exist: ${folder}`)
        }

        const target = canonicalPath(folder)
        const existing = workspaces.find((w) => canonicalPath(w.path) === target)
        if (existing) return { workspace: existing, created: false }

        const resolved = path.resolve(folder)
        return {
            workspace: {
                id: uuidv4(),
                name: path.basename(resolved) || resolved,
                path: resolved,
                sessions: [],
                createdAt: Date.now()
            },
            created: true
        }
    }

    private stateOf({ id: sessionId, remote }: TerminalSession, quietMs: number): SessionState {
        if (this.deps.mirror.hasExited(sessionId)) return 'exited'
        if (!this.deps.terminals.hasTerminal(sessionId) || (remote && this.deps.remoteInputRefusal?.(sessionId, remote))) return 'starting'
        const hook = this.deps.hookStatus(sessionId)
        const lastActivity = this.deps.mirror.lastScreenChangeAt(sessionId) ?? this.deps.mirror.lastOutputAt(sessionId)
        // Just connected: what the host shows has not come yet.
        const connectedAt = remote ? this.deps.remoteConnection?.(sessionId)?.since ?? 0 : 0
        const recentOutput = Date.now() - Math.max(lastActivity, connectedAt) < quietMs
        const hookRunning = hookSaysRunning(hook, { idleBox: this.deps.mirror.showsIdleInputBox(sessionId) }, Date.now())
            // Claude Code 2.1.358 calls StopFailure, not Stop, for a failed turn, and its usage-limit window covers the input box
            && !(this.deps.mirror.asksQuestion(sessionId) && this.deps.lastTurnError?.(sessionId, hook?.at))
        if (recentOutput || this.deps.mirror.showsBusy(sessionId) || hookRunning) {
            return 'busy'
        }
        return 'idle'
    }

    /** Decision 0030: the sessions that run on this Mac, as another Mac keeps a copy of them — no memo, no path. */
    listCatalog(): HostCatalogRow[] {
        const workspaces = this.workspaces()
        const relations = this.deps.relations.list()
        const unlisted = unlistedSessionIds(relations, workspaces)
        // a session that runs on another Mac holds its place here (one of ours may hang under it); that Mac lists it
        const forest = sessionForestFor(relations, workspaces.flatMap((workspace) => workspace.sessions
            .filter((session) => !unlisted.has(session.id))
            .map((session) => ({ session, workspace }))))
        const parents = parentsInForest(forest.rows)
        const here = new Set(workspaces.flatMap((workspace) => workspace.sessions.map((session) => session.id)))
        const openerElsewhere = (session: TerminalSession): string | null => {
            const opener = session.fromOtherMac?.openedBy?.id
            return opener && !here.has(opener) ? opener : null
        }
        return [...forest.rows, ...forest.unlinked]
            .filter(({ session }) => !session.remote)
            .map(({ session, workspace }) => {
                const summary = this.deps.mirror.summary(session.id)
                const listed = this.describe(workspace, session)
                return {
                    id: session.id,
                    name: session.name,
                    workspaceName: workspace.name,
                    sessionFolder: listed.sessionFolder?.name ?? null,
                    role: session.role ?? null,
                    tags: session.tags ?? [],
                    openedBy: parents.get(session.id) ?? openerElsewhere(session),
                    from: session.fromOtherMac?.from ?? null,
                    state: listed.state,
                    awaitingInput: listed.awaitingInput,
                    ...(this.deps.agentsRun?.(session.id) ? { agentsRun: true as const } : {}),
                    lastLine: summary.text ? maskSecretLines([summary.text], { joinLines: false, homeDir: os.homedir(), username: os.userInfo().username }).lines[0] ?? '' : '',
                    lastOutputAt: this.deps.mirror.lastOutputAt(session.id),
                    bot: session.bot ?? null
                }
            })
    }

    exchangeHostCatalog(body: Record<string, unknown>): unknown {
        if (!this.deps.hostCatalogExchange) throw new ControlApiError(503, 'no_host_catalog', 'This build keeps no catalog of other Macs')
        return this.deps.hostCatalogExchange(body)
    }

    listHostMetadata(): HostMetadata[] {
        return this.workspaces().flatMap(w => w.sessions.filter(s => !s.remote).map(s => ({
            ...this.metadata(s), remote: null, hidden: s.hidden === true, sharedMemo: memoPagesIn(s), ...(s.memoEditedAt === undefined ? {} : { sharedMemoAt: s.memoEditedAt }),
            fileCwd: s.fromOtherMac ? undefined : hostFileFolder(s.cwd || w.path)
        })))
    }

    private metadata(session: TerminalSession): Omit<HostMetadata, 'remote'> {
        const mark = visibleAiControl(session)
        return {
            id: session.id,
            name: session.name,
            role: session.role ?? null,
            tags: session.tags ?? [],
            aiControlled: !!mark,
            controlledBy: mark?.client ?? '',
            connectedAt: mark ? new Date(mark.since).toISOString() : ''
        }
    }

    private awaitingQuestion(id: string, purpose: 'guard' | 'status'): boolean {
        return this.deps.mirror.showsAwaitingInput(id, purpose) &&
            (this.agentOf(id) !== 'claude' || !this.deps.mirror.showsQuotedQuestion?.(id) ||
                (purpose === 'guard' && this.deps.hookStatus(id)?.awaitingInput === true))
    }

    private describe(workspace: Workspace, session: TerminalSession): ApiSession {
        const connection = session.remote && this.deps.remoteConnection?.(session.id)
        const hook = this.deps.hookStatus(session.id)
        return {
            ...this.metadata(session),
            createdAt: session.createdAt == null ? null : new Date(session.createdAt).toISOString(),
            terminalStarted: session.terminalStarted ?? null,
            pinned: session.isPinned === true,
            workspaceId: workspace.id,
            workspaceName: workspace.name,
            cwd: session.cwd,
            command: session.remote ? session.remote.command ?? null : session.initialCommand ?? null,
            state: this.stateOf(session, DEFAULT_QUIET_MS),
            hostLost: this.lostItsShell(session),
            awaitingInput: this.awaitingQuestion(session.id, 'status') || hook?.awaitingInput === true,
            screenPartial: this.deps.mirror.isPartial(session.id),
            memo: session.memo ?? '',
            openedBy: this.openedBy.get(session.id)?.caller ?? null,
            sessionFolder: this.sessionFolderOf(session),
            remote: session.remote
                ? {
                    host: session.remote.host, cwd: session.remote.cwd ?? null, hostId: session.remote.hostId ?? null,
                    claudeAccount: toApiClaudeAccount(session.remote.claudeAccount),
                    runsIn: session.remote.via === 'daemon' ? 'cli-manager' : 'tmux',
                    connection: connection?.state ?? null,
                    ...(session.remote.code ? {
                        commit: session.remote.code.commit, excluded: session.remote.code.excluded,
                        ...(session.remote.command ? { logPath: remoteCodeLog(session.remote.code.id) } : {}),
                        ...(session.remote.code.exitCode !== undefined ? { exitCode: session.remote.code.exitCode } : {})
                    } : {}),
                    ...(connection?.failure ? { reason: connection.failure, error: SSH_FAILURE_MESSAGE[connection.failure] } : {})
                }
                : null,
            memoPages: [session.memo ?? '', ...(session.memoPages ?? [])],
            bot: session.bot ?? null
        }
    }

    private sessionFolderOf(session: TerminalSession): ApiSession['sessionFolder'] {
        if (!session.sessionFolderId) return null
        const folder = this.deps.sessionFolders.list().find((f) => f.id === session.sessionFolderId)
        return folder ? { id: folder.id, name: folder.name } : null
    }

    private encodeText(sessionId: string, text: string, requireBracketedPaste: boolean, agent?: string, shell = false): string {
        // Codex may absorb Enter into a rapid burst of ordinary characters, even on one line.
        const multiline = /[\r\n]/.test(text)
        const afterEscape = agent === 'claude' && !CHANGED_BY_A_PASTE.test(text) && this.deps.terminals.escapedWithin?.(sessionId, ESCAPE_SETTLE_MS)
        if (!multiline && !afterEscape && agent !== 'opencode' && (text.length < CODEX_PASTE_MIN || agent !== 'codex')) return text
        // Multi-line text: a program that asked for bracketed paste receives it
        // as one paste (Claude Code keeps it as a single prompt). A carriage
        // return would instead press Enter per line.
        if (this.deps.mirror.bracketedPaste(sessionId)) {
            const lines = text.replace(/\r\n?/g, '\n')
            // Only the explicit mode switch is typed. In particular, keep numeric choices inside a paste.
            if (shell) return '!' + pasteText(lines.slice(1), agent)
            // At 160 characters even a single line folds into a placeholder and gains a space.
            // Keep the pieces together in one write, splitting only at Unicode code point boundaries.
            if (agent === 'opencode' && !multiline && text.length > 60) {
                return (text.match(/.{1,60}/gsu) ?? []).map(chunk => pasteText(chunk, agent)).join('')
            }
            return pasteText(lines, agent)
        }
        // Legacy terminals may not negotiate paste. Never type the shell switch or a numeric choice.
        if (agent === 'opencode' && (multiline || /^\s*[!0-9]/.test(text))) {
            throw inputBusy('OpenCode has not enabled bracketed paste. Nothing was typed.')
        }
        if (!multiline) return text
        if (requireBracketedPaste) throw new CronChangedError()
        return text.replace(/\r?\n/g, '\r')
    }

    /**
     * After a restart the app types each agent's own command into a new shell. Anything typed before that agent reads
     * input runs as a shell command, and the resume is then not typed at all (index.ts beforeRestoredInput).
     */
    private async waitForReopen(sessionId: string, waitMs = Infinity, stillAllowed: () => void, force = false): Promise<void> {
        const windowMs = this.deps.reopenMs ?? REOPEN_MS
        const until = Date.now() + Math.min(waitMs, windowMs)
        let waited = false
        let behindSince: number | undefined
        for (;;) {
            const opening = this.reopening.get(sessionId)
            const unopened = !this.deps.terminals.hasTerminal(sessionId) && this.deps.reopenPending?.(sessionId) === true
            if (!unopened && !opening) break
            if (opening && await this.reopenOver(sessionId, opening.since, windowMs)) {
                this.reopening.delete(sessionId)
                break
            }
            if (!waited && !(await this.startsAgent(sessionId))) break
            const reads = opening?.typed ? await this.agentReads(sessionId, opening.since) : false
            if (reads === true) {
                this.reopening.delete(sessionId)
                return
            }
            behindSince = reads === 'behind' ? (behindSince ?? Date.now()) : undefined
            if (behindSince !== undefined && (Date.now() >= until || (waitMs < windowMs && Date.now() - behindSince >= REOPEN_BEHIND_MS))) {
                if (force) return
                throw screenBehind(false)
            }
            if (Date.now() >= until) {
                throw inputStopped(AGENT_STARTING_CODE, "The app has restarted and this session's agent is not back yet, so nothing was typed. Look at its terminal, then send it again.", false)
            }
            waited = true
            await sleep(WAIT_POLL_MS)
            stillAllowed()
            this.requireSession(sessionId)
        }
        if (waited && (await this.frontIsShell(sessionId)) === true) {
            throw inputStopped('no_foreground', "This session's agent did not open again after the restart: only a shell is in front. Nothing was typed. Start the agent in it, then send it again.", false)
        }
    }

    /** The agent never came up, or something runs there that draws no input this app knows. */
    private async reopenOver(sessionId: string, since: number, windowMs: number): Promise<boolean> {
        const age = Date.now() - since
        return age >= Math.max(windowMs, REOPEN_UNREAD_MS) || (age >= windowMs && (await this.frontIsShell(sessionId)) === true)
    }

    /** What the app opens again in this session is an agent, not a plain command such as a dev server. */
    private async startsAgent(sessionId: string): Promise<boolean> {
        const { session } = this.requireSession(sessionId)
        if (session.cliSessionId || session.bot) return true
        await this.deps.aliasesReady?.().catch(() => undefined)
        return (commandAgent(session.initialCommand, this.deps.resolveAlias) ?? agentOfCommand(session.initialCommand)) != null
    }

    private async agentReads(sessionId: string, since: number): Promise<boolean | 'behind'> {
        const { mirror } = this.deps
        if (mirror.lastOutputAt(sessionId) <= since || (await this.frontIsShell(sessionId)) === true) return false
        if ((await mirror.flush(sessionId)) === false) return 'behind'
        const stillFor = Date.now() - this.startupChangeAt(sessionId)
        if (mirror.showsAwaitingInput(sessionId)) return stillFor >= REOPEN_QUESTION_MS
        // a bot's own program may draw no input box this app knows
        const { session } = this.requireSession(sessionId)
        const drawsBox = !session.bot || Boolean(session.cliToolName ?? commandAgent(session.initialCommand, this.deps.resolveAlias) ?? agentOfCommand(session.initialCommand))
        if (drawsBox && !mirror.showsComposer(sessionId)) return false
        return mirror.showsBusy(sessionId) ? drawsBox : stillFor >= STARTUP_QUIET_MS
    }

    private waitForPty(sessionId: string, timeoutMs: number): Promise<boolean> {
        if (this.deps.terminals.hasTerminal(sessionId)) return Promise.resolve(true)
        return new Promise((resolve) => {
            const onCreated = (id: string): void => {
                if (id !== sessionId) return
                cleanup()
                resolve(true)
            }
            const onFailed = (id: string): void => {
                if (id !== sessionId) return
                cleanup()
                resolve(false)
            }
            const timer = setTimeout(() => {
                cleanup()
                resolve(this.deps.terminals.hasTerminal(sessionId))
            }, timeoutMs)
            const cleanup = (): void => {
                clearTimeout(timer)
                this.deps.terminals.events.off('created', onCreated)
                this.deps.terminals.events.off('startFailed', onFailed)
            }
            this.deps.terminals.events.on('created', onCreated)
            this.deps.terminals.events.on('startFailed', onFailed)
        })
    }

    /** Snow never stops printing: with Claude's idle input box on screen only a change of the screen counts, else any output. */
    private startupChangeAt(sessionId: string): number {
        const { mirror } = this.deps
        return (mirror.showsIdleInputBox(sessionId) ? mirror.lastScreenChangeAt(sessionId) : null) ?? mirror.lastOutputAt(sessionId)
    }

    private async waitForStartup(sessionId: string, expectCommand: boolean, remote = false): Promise<boolean> {
        const openedAt = Date.now()
        await sleep(STARTUP_MIN_MS)
        const started = Date.now()
        let programSeenAt = 0
        let askedAt = 0
        while (Date.now() - started < STARTUP_TIMEOUT_MS) {
            if (remote) {
                if (this.deps.remoteInputRefusal?.(sessionId)) {
                    await sleep(WAIT_POLL_MS)
                    continue
                }
                if ((await this.deps.mirror.flush(sessionId)) === false) {
                    await sleep(WAIT_POLL_MS)
                    continue
                }
                if (this.deps.mirror.showsAwaitingInput(sessionId)) return true
                if (this.deps.mirror.showsComposer(sessionId) && Date.now() - this.startupChangeAt(sessionId) >= STARTUP_QUIET_MS && !this.deps.mirror.showsBusy(sessionId)) return true
                await sleep(WAIT_POLL_MS)
                continue
            }
            if (expectCommand) {
                if (!(await this.deps.terminals.hasChildProcess(sessionId))) {
                    programSeenAt = 0
                    await sleep(WAIT_POLL_MS)
                    continue
                }
                programSeenAt ||= Date.now()
            }
            if (expectCommand && this.deps.starts && Date.now() - askedAt >= READY_ASK_MS) {
                askedAt = Date.now()
                const ready = await this.deps.starts.ready(sessionId, openedAt)
                const caughtUp = (await this.deps.mirror.flush(sessionId)) !== false
                // without bracketed paste a line break in the prompt would press Enter
                if (ready && caughtUp && this.deps.mirror.bracketedPaste(sessionId)) return true
            }
            const caughtUp = (await this.deps.mirror.flush(sessionId)) !== false
            const quietSince = Math.max(this.startupChangeAt(sessionId), programSeenAt)
            if (caughtUp && Date.now() - quietSince >= STARTUP_QUIET_MS && !this.deps.mirror.showsBusy(sessionId)) return true
            await sleep(WAIT_POLL_MS)
        }
        return false
    }

    private emit(event: ControlApiSessionEvent): void {
        this.deps.broadcast(CONTROL_API_SESSION_CHANNEL, event)
    }
}

/** More than the inbox ever keeps. */
const INBOX_READS_MAX = 1_000
/** Refusals made before the first character. Any other one may come after it, unless it says `written: false`. */
const REFUSED_UNTYPED = new Set(['awaiting_input', 'input_busy', 'superseded', 'exited', 'not_started', 'busy', 'bot_not_found'])
const DRAFT_WOULD_MIX = 'The input box already has text someone was typing. Send or clear it first, so the two do not mix.'
const SCREEN_BEHIND_KEEPS_SESSION = "This app's copy of the screen has not caught up with the terminal, so whether its input box holds text is not known and the session was not closed. "
    + 'Look at the terminal itself. To close it all the same, only if the user agreed: force: true (MCP), --force (clim), or no refuseDraft (REST).'
const DRAFT_KEEPS_SESSION = 'The input box has text someone was typing, so the session was not closed. Send or clear it first. '
    + 'To discard it, only if the user agreed: force: true (MCP), --force (clim), or no refuseDraft (REST).'
const CHAT_DRAFT_KEEPS_SESSION = 'Its Chat box holds a draft that was not sent, so the session was not closed. Ask the person about it: only they can send or clear it there.'
const TASK_KEEPS_SESSION = 'Antigravity is still running a command in the background, so the session was not closed. Wait for it to finish. '
    + 'To stop it, only if the user agreed: force: true (MCP), --force (clim), or no refuseDraft (REST).'
const JUST_TYPED_KEEPS_SESSION = 'Something was typed into it just now, so the session was not closed. Look at it and try again.'
const AGENTS_KEEP_SESSION = 'Subagents it started still ran a moment ago, so the session was not closed. Wait for them to finish, then close it. '
    + 'To stop them, only if the user agreed: force: true (MCP), --force (clim), or no refuseDraft (REST).'

/** A key that adds to the line in the input, or completes it. */
const EDITS_THE_LINE = /^[\t\p{L}\p{N}\p{P}\p{S} ]$/u

function inputBusy(message: string): ControlApiError {
    return new ControlApiError(409, 'input_busy', message, { written: false })
}

const PROMPT_ALREADY_GIVEN = 'Not typed: this is the first prompt the session was opened with, and it goes in by itself. If the screen shows it never did, send it once more.'

const FIRST_PROMPT_NOTES: Partial<Record<FirstPromptOutcome, string>> = {
    question:
        'The program is asking a question (for example whether to trust this folder). The prompt goes in by itself once it is answered: ' +
        'read the screen, answer with send_input keys (e.g. ["down","enter"]), and do not send the prompt again.',
    late:
        'The prompt was given with the start command, but the agent was not seen taking it within a minute. It may still go in: ' +
        'read the screen before sending it again.',
    ended: 'The prompt was given with the start command, but the agent ended before taking it. It was not typed again.',
    ignored:
        'The agent sits ready without taking the prompt given with its start command (this version may no longer accept it that way). ' +
        'It was not typed again. Read the screen: when it is still empty, send the prompt with send_input.'
}

const sameWords = (text: string): string => text.replace(/\r\n?/g, '\n').trim()

function clampLines(lines?: number): number {
    if (!lines || !Number.isFinite(lines)) return DEFAULT_OUTPUT_LINES
    return Math.min(Math.max(Math.floor(lines), 1), MAX_OUTPUT_LINES)
}

// Claude and Codex can draw a token in place of a long paste.
const PASTE_PLACEHOLDER = /\[Pasted (?:text #\d+[^\]]*|Content \d+ (?:chars|characters))\]/g

function noticeBox(box: ReturnType<TerminalMirror['inputBox']>, text: string, agent: string) {
    if (!box || box.clipped || box.hiddenAbove) return 'unknown'
    if (!box.typed.trim()) return 'empty'
    if (holdsOnly(box, text)) return 'exact'
    const fold = /^\[Pasted Content (\d+) (?:chars|characters)\]$/.exec(box.typed)
    if (agent === 'codex' && fold && Number(fold[1]) === Array.from(text).length) return 'fold'
    if (agent === 'claude' && /^\[Pasted text #\d+(?: \+\d+ lines?)?\]$/.test(box.typed)) return 'fold'
    return 'unknown'
}

function hasExtraWords(box: ReturnType<TerminalMirror['inputBox']>, text: string): boolean {
    if (!box || box.clipped || box.hiddenAbove) return false
    const letters = text.replace(/\s/g, '')
    const shown = box.typed.replace(/\s/g, '')
    if (shown === letters) return false
    const folds = countPastePlaceholders(box.typed)
    if (folds) return folds > 1 || !!box.typed.replace(PASTE_PLACEHOLDER, '').trim()
    if (shown.length <= letters.length) return false
    let at = 0
    for (let i = 0; i < shown.length; i++) if (shown[i] === letters[at]) at++
    return at === letters.length
}

function countPastePlaceholders(typed: string): number {
    return typed.match(PASTE_PLACEHOLDER)?.length ?? 0
}

function submitDelay(length: number): number {
    return Math.min(SUBMIT_DELAY_BASE_MS + length * SUBMIT_DELAY_PER_CHAR_MS, SUBMIT_DELAY_MAX_MS)
}

function resolveKey(key: string): string {
    const named = NAMED_KEYS[key.toLowerCase()]
    if (named !== undefined) return named
    if ([...key].length === 1) return key
    throw new ControlApiError(
        400,
        'bad_key',
        `Unknown key "${key}". Use a single character or one of: ${Object.keys(NAMED_KEYS).join(', ')}.`
    )
}

export interface ApiRemoteHost {
    id: string
    name: string
    target: string
    destination: string | null
    defaultCwd: string | null
    enabled: boolean
    claudeAccount: { mode: 'none' } | { mode: 'aswap' } | { mode: 'fixed'; name: string }
    addedBy: 'api' | 'user'
    /** New sessions there live in its CLI Manager's terminal host (decision 0024), not its tmux */
    runsCliManager: boolean
    /** What a chat's `&<name> …` starts there; null = the person's main agent */
    agent: AgentCli | null
}

function remoteHostInputFrom(body: unknown): RemoteHostInput {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ControlApiError(400, 'bad_request', 'Send a JSON object: { name, target, defaultCwd?, enabled?, claudeAccount?, runsCliManager?, agent? }.')
    }
    const raw = body as Record<string, unknown>
    const input: RemoteHostInput = {}
    if ('runsCliManager' in raw && typeof raw.runsCliManager !== 'boolean') {
        throw new ControlApiError(400, 'bad_request', 'runsCliManager is true or false.')
    }
    for (const key of ['name', 'target', 'defaultCwd', 'enabled', 'claudeAccount', 'runsCliManager', 'agent'] as const) {
        if (key in raw) input[key] = raw[key]
    }
    return input
}

function remoteHostError(error: RemoteHostInputError | 'not_found'): ControlApiError {
    if (error === 'not_found') return new ControlApiError(404, 'unknown_host', 'That host is no longer in the list.')
    const status = error === 'name_taken' || error === 'too_many' ? 409 : 400
    return new ControlApiError(status, error, REMOTE_HOST_ERROR_TEXT[error])
}

const HEARD_WITHIN = 'a Mac is heard within half a minute, or up to 5 minutes while no window of this app is on screen'

/** A Mac by id, by the name My Macs shows, or by another name it has here. `entries`: Remote hosts, to say why one that is registered is not among them. */
function groupMac(ref: string, macs: ReadonlyArray<{ id: string; name: string; otherNames?: readonly string[]; hostIds?: readonly string[] }>, entries: RemoteHost[] = []): { id: string; name: string } {
    const wanted = ref.trim().toLowerCase()
    const byId = macs.find((mac) => mac.id === ref.trim())
    const found = byId ? [byId] : macs.filter((mac) => [mac.name, ...(mac.otherNames ?? [])].some((name) => name.toLowerCase() === wanted))
    if (found.length > 1) throw new ControlApiError(409, 'ambiguous_mac', `More than one Mac is called "${ref}": use its id.`, { ids: found.map((mac) => mac.id) })
    const entry = found.length ? undefined : findRemoteHost(entries, ref.trim())
    if (entry) {
        const listed = macs.find((mac) => mac.hostIds?.includes(entry.id))
        if (listed) return listed
        if (!entry.enabled) throw new ControlApiError(409, 'host_disabled', `"${entry.name}" is registered here, and turned off in Settings › Remote hosts. Turn it on, then try again: ${HEARD_WITHIN}.`)
        if (!entry.runsCliManager) {
            throw new ControlApiError(409, 'not_cli_manager', `"${entry.name}" is registered here, and its entry does not say that CLI Manager runs there. Only if it does (POST /v1/hosts/${encodeURIComponent(entry.id)}/check, MCP check_host, says so), turn runsCliManager on (POST /v1/hosts/${encodeURIComponent(entry.id)} { "runsCliManager": true }, MCP update_host runs_cli_manager) and try again: ${HEARD_WITHIN}. With it on, new sessions there run in that Mac's app instead of tmux, and while there is no group the two share notices, jobs, checklists, loops and the inbox.`)
        }
        throw new ControlApiError(409, 'not_heard_yet', `"${entry.name}" is registered here and has not answered yet. Try again: ${HEARD_WITHIN}. If it stays so, turn it on, with CLI Manager open and its Control API on (Settings › Agents), or update the app there: it may be too old to say who it is.`)
    }
    if (!found.length) throw new ControlApiError(404, 'unknown_mac', `No Mac "${ref}" here: GET /v1/group lists members and candidates.`)
    return found[0]
}

const groupFromElsewhere = (): ControlApiError => new ControlApiError(403, 'forwarded_call', 'The group is changed by a call on the Mac itself, not by one passed on from another Mac.')

const inGroup = (name: string): ControlApiError => new ControlApiError(409, 'in_group', `"${name}" is one of the person's own Macs (Settings › Remote hosts › My Macs). The entry goes when the Mac is taken out of the group, on every member: only if the user asked for that (GET /v1/group/macs/<its id>/removal says what goes).`)

function toApiRemoteHost(host: RemoteHost): ApiRemoteHost {
    return {
        id: host.id,
        name: host.name,
        target: host.target,
        destination: remoteHostDestination(host.target),
        defaultCwd: host.defaultCwd ?? null,
        enabled: host.enabled,
        claudeAccount: host.claudeAccount ?? { mode: 'none' },
        addedBy: host.addedBy === 'api' ? 'api' : 'user',
        runsCliManager: host.runsCliManager === true,
        agent: host.agent ?? null
    }
}

export interface ApiSettingElsewhere {
    name: string
    setting: string
    path: string
    mcp: string
    value: unknown
}

export interface ApiSettingsView {
    settings: Record<string, unknown>
    keys: Record<string, SettingKeyView>
    elsewhere: ApiSettingElsewhere[]
}

export interface ApiRemoteClaudeAccount {
    via: 'aswap' | 'fixed'
    name: string | null
    note: string | null
}

function toApiClaudeAccount(account: RemoteClaudeAccount | undefined): ApiRemoteClaudeAccount | null {
    return account ? { via: account.via, name: account.name ?? null, note: account.note ?? null } : null
}
