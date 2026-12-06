import { normalizeRemoteTarget, REMOTE_CLAUDE_ACCOUNT_NOTE_TEXT, type RemoteClaudeAccount, type RemoteTarget } from '../shared/remoteSession'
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
import type { RemoteHostResult } from './RemoteHostStore'
import { wouldMakeLoop } from '../renderer/src/utils/relatedSessions'
import { templateOpensInChat } from '../shared/agentCommand'
import { applySessionLabels, matchesSessionLabels, parseSessionWorkRole, SESSION_WORK_ROLES, type SessionWorkRole } from '../shared/sessionLabels'
import { AgentConversations, AgentConversationError } from './agentConversations'
import type { LoopTypeResult } from './CronService'
import type { AgentConversationConnectInput, AgentConversationConnectResult, AgentConversationList, ChatForkRequest, ChatForkResult, ConversationSnapshot, ConversationTurn } from '../shared/conversation'
import { appUsageForPhone } from './phone/phoneUsage'
import { maskSecretLines } from './maskSecrets'
import { PLUGIN_LOG_LINES, type PluginFeedbackItem, type PluginFeedbackList, type PluginFeedbackStatus, type PluginSource, type PluginState, type PluginsOverview, type PluginStatus } from '../shared/plugins'
import { PluginFeedbackError } from './plugins/PluginFeedbackStore'
import type { ForkOpenInput, ForkOpenResult } from './ConversationService'
import { existsSync, realpathSync, statSync } from 'fs'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'
import {
    AgentStatusUpdate,
    Checklist,
    InboxRequest,
    LoopState,
    UsageSnapshot,
    ControlApiSessionEvent,
    DEFAULT_CONTROL_API,
    OrchestratorInfo,
    SessionFolder,
    SessionPeek,
    TerminalSession,
    TerminalTemplate,
    UserSettings,
    Workspace,
    WorkspaceFolder
} from '../shared/types'
import { TerminalManager } from './TerminalManager'
import { TerminalMirror } from './TerminalMirror'
import { SessionRelations } from './SessionRelations'
import { SessionFolders, SESSION_FOLDERS_CHANNEL } from './SessionFolders'
import { checkInboxInput, InboxStore } from './InboxStore'
import { isApiMessage } from './ApiInputLog'
import { ChecklistStatus, ChecklistStore, checkChecklistInput, checkItemTexts, cleanText, isComplete } from './ChecklistStore'

/**
 * What the Control API can do, independent of transport. The HTTP routes and
 * the MCP tools are both thin adapters over this class.
 *
 * Access rule: while the API is switched on it reaches every session in the
 * app, including the ones the user opened (decision 0006). `aiControl` is no
 * longer a permission — it is the visible mark that an AI is working in a
 * session. Opening a session sets it, and so does the first read, input, wait
 * or focus on a session that does not carry it. `release` clears the mark
 * (the sidebar's "Disconnect AI" item went 2026-11-28); switching the API off is what ends access.
 */

/** Output-silence that counts as "settled" when nothing else says the agent is busy. */
const DEFAULT_QUIET_MS = 1500

/** How long to wait for the renderer to spawn a new session's pty. */
const PTY_START_TIMEOUT_MS = 15_000

/**
 * Before a first prompt is typed, the start command must be running and done
 * drawing. Output silence alone is not enough: a heavy shell profile can take
 * seconds to print its first prompt, and silence during that time once let a
 * prompt be typed ahead into the shell and land in the program's first dialog.
 */
const STARTUP_MIN_MS = 1_500
const STARTUP_QUIET_MS = 2_000
const STARTUP_TIMEOUT_MS = 60_000

const WAIT_POLL_MS = 200
const MAX_WAIT_MS = 10 * 60 * 1000

/**
 * A poll that comes back this much later than it asked to means the process
 * was not running — the machine slept. That time is taken out of a wait's
 * budget: otherwise every wait in flight times out the instant the lid opens.
 * Measured with the app frozen for 8s: a 5s wait returned timedOut after 8.3s.
 */
const SLEEP_GAP_MS = 5_000

/**
 * Agent TUIs treat a burst of characters as a paste; an Enter inside that
 * burst becomes a newline instead of a submit. Waiting before Enter keeps the
 * two apart. Longer text takes the program longer to ingest.
 */
const SUBMIT_DELAY_BASE_MS = 150
const SUBMIT_DELAY_PER_CHAR_MS = 0.02
const SUBMIT_DELAY_MAX_MS = 1_500
const KEY_GAP_MS = 60

/**
 * A fixed delay before Enter is not always enough: under heavy load (load
 * average ~40, six sessions at once) Claude Code left a long prompt sitting in
 * its input box. When the program draws an input box, the API checks that
 * Enter emptied it and presses Enter again if not. An extra Enter on an empty
 * box does nothing, so a late-but-successful submit is harmless.
 */
const SUBMIT_CONFIRM_MS = 3_000
const SUBMIT_CONFIRM_POLL_MS = 250
const SUBMIT_RETRIES = 2
/** Enough of the prompt to recognise it in the box, short enough not to wrap. */
const SUBMIT_HEAD_CHARS = 16

/**
 * Terminals read ESC followed quickly by a character as Alt+character, so text
 * sent right after an Escape key vanished. Node's readline waits 500ms before
 * deciding a lone ESC is a key press; waiting a little longer is on the safe side.
 */
const ESCAPE_SETTLE_MS = 600
const ESCAPE = '\x1b'

/**
 * An orchestrator (a session that opened others through the API) that has made
 * no API call for this long stops being shown as one. The agent in it has most
 * likely finished; a stale red row would claim otherwise.
 */
export const ORCHESTRATOR_IDLE_MS = 30 * 60 * 1000
const ORCHESTRATOR_SWEEP_MS = 60 * 1000

const MAX_OUTPUT_LINES = 2000
const DEFAULT_OUTPUT_LINES = 60
const MAX_TEXT_LENGTH = 100_000
/** Same cap open_session applies; the sidebar truncates long names anyway. */
const MAX_NAME_LENGTH = 80

/** Named keys an agent may press. Anything else must be a single literal character. */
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
    'ctrl-c': '\x03',
    'ctrl-d': '\x04',
    'ctrl-l': '\x0c',
    'ctrl-u': '\x15'
}

export type SessionState = 'starting' | 'busy' | 'idle' | 'exited'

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
    /** Sidebar folder (group) it sits in, or null at the top level. */
    folder: ApiFolderRef | null
    /** 'ai' when the Control API registered it; only those can be unregistered through the API. */
    registeredBy: 'ai' | 'user'
    /** Client that registered it, or '' for 'user'. */
    registeredByClient: string
    /** Unregisters itself when its last session closes. */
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
    name: string
    workspaceId: string
    workspaceName: string
    cwd: string
    command: string | null
    state: SessionState
    awaitingInput: boolean
    /** Marked in the app as driven by an AI. False for a session no AI has touched (or that was released). */
    aiControlled: boolean
    /** Client that marked it, or '' when not marked. */
    controlledBy: string
    /** ISO time it was marked, or '' when not marked. */
    connectedAt: string
    /**
     * The screen copy started after the terminal was already running (the API
     * was switched on mid-session), so output from before that is missing.
     */
    screenPartial: boolean
    /** The session's memo pad (Cmd+J). Empty when the user wrote none. */
    memo: string
    /**
     * Set while this session is an orchestrator: it sent X-Caller-Session and
     * opened at least one session. Self-reported, so display only.
     */
    orchestrator: { since: string; lastSeen: string; client: string; openedCount: number } | null
    /** Id of the orchestrator session that opened this one, or null. */
    openedBy: string | null
    /** Session folder of the sidebar's All sessions view it sits in, or null. */
    sessionFolder: { id: string; name: string } | null
    /** The machine it runs on over ssh (decision 0018), or null for this Mac. */
    remote: { host: string; cwd: string | null; hostId: string | null; claudeAccount: ApiRemoteClaudeAccount | null } | null
    /**
     * Every page of the memo pad, first page first — always at least one. `memoPages[0]` is `memo`.
     * (The store keeps pages from the second on in `memoPages`; this field counts from the first,
     * like the app's own page list.)
     */
    memoPages: string[]
    /** What the session is for (decision 0015): `lead` · `work` · `talk` · `watch`, or null. */
    role: SessionWorkRole | null
    /** Free words beside the name; `[]` when none. */
    tags: string[]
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
    /** 'outgoing': this session is the `from` of the pair (it opened or first used the other one). */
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
    /**
     * Text the agent shows dimmed in its empty input box as a suggested next
     * prompt. It appears in `lines` too, but nobody typed it. Null when none.
     */
    suggestion: string | null
}

/** One Loop tab project (`GET /v1/loops`). `id` is what an attach cron's `loopProjectId` takes. */
export interface ApiLoop {
    id: string
    name: string
    cwd: string
    /** a loop terminal is alive for this project: an attach cron can type into it now */
    running: boolean
    /** the loop's own status (`running`·`ready`·`stopped`), null when no loop session exists */
    status: string | null
    loopCount: number
    /** ISO time of the last counted iteration, null when none */
    lastLoopAt: string | null
}

export interface ApiUsageWindow {
    usedPercent: number
    /** ISO time the window resets, null when unknown */
    resetsAt: string | null
}

/** The app's own usage reading, as the phone's usage view shows it (no agent-swap accounts). */
export interface ApiUsage {
    claude: { fiveHour?: ApiUsageWindow; sevenDay?: ApiUsageWindow; updatedAt: string } | null
    codex: { weekly?: ApiUsageWindow; updatedAt: string } | null
    /** the newer of the two readings (ISO), null when the app has read neither */
    updatedAt: string | null
}

/** One installed plugin (`GET /v1/plugins`): state and capabilities without the raw log lines. */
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
    mentions: { title: string } | null
    network: string[]
    logCount: number
    /** panel feedback: on for this plugin, and how many are not done yet */
    feedback: { enabled: boolean; open: number }
}

export interface ApiPluginsList {
    enabled: boolean
    plugins: ApiPlugin[]
}

/** One plugin's recent log (`GET /v1/plugins/:id/log`), masked with maskSecrets. */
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

/** What the Control API needs from PluginManager. */
export interface ControlApiPlugins {
    overview(): Promise<PluginsOverview>
    statusById(id: string): Promise<PluginStatus | null>
    feedbackList(id: string): Promise<PluginFeedbackList | null>
    feedbackCapturePath(id: string, feedbackId: string): string | null
    markFeedbackWorking(id: string, feedbackId: string, by: string): PluginFeedbackItem
    markFeedbackDone(id: string, feedbackId: string, by: string, note: unknown): PluginFeedbackItem
}

const iso = (ms: number): string => new Date(ms).toISOString()

const maskWords = (text: string): string => maskSecretLines(text.split('\n'), { joinLines: false }).lines.join('\n')

export const TURNS_DEFAULT_LIMIT = 20
export const TURNS_MAX_LIMIT = 200

/** The last turns of a session's agent conversation (`GET /v1/sessions/:id/turns`). */
export interface ApiTurns {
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
    /** the last `limit` turns, oldest first */
    turns: ConversationTurn[]
}

export interface ApiWaitResult extends ApiOutput {
    timedOut: boolean
    waitedMs: number
    /** Time the machine spent asleep during the wait; not counted against the timeout. */
    sleptMs: number
}

export interface ListSessionsInput {
    /** 'ai' (default): sessions marked as AI-driven. 'all': every session in the app. */
    scope?: 'ai' | 'all'
    /** Case-insensitive substring of the session name, workspace name or folder. */
    query?: string
    /** Only sessions with this role (already checked). */
    role?: SessionWorkRole
    /** Only sessions carrying this tag (case and a leading `#` ignored). */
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
    /**
     * Sidebar folder for a newly registered workspace: an existing folder's id
     * or name, or a new name (created). '' means top level. Omitted means the
     * folder named in Settings. Ignored when the workspace already exists.
     */
    folder?: string
    /** Session folder (id or name; made when no folder has the name) to put the new session in. */
    sessionFolder?: string
    /** Unregister the new workspace when its last session closes. Ignored when it already exists. */
    ephemeral?: boolean
    /** Open it out of the session lists (TerminalSession.hidden) — Autocron's background runs. Not on the HTTP API. */
    hidden?: boolean
    /** Role of the new session (decision 0015) — `lead` · `work` · `talk` · `watch` or its label. */
    role?: unknown
    /** Tags of the new session; normalized like the app's own editor. */
    tags?: unknown
    /**
     * Run it on another machine over ssh (decision 0018): an ssh destination from the person's ssh
     * config. The template or command then runs there, inside tmux when the host has it.
     */
    host?: string
    /** Folder on that host to start in. Default: the home folder there. Needs `host`. */
    remoteCwd?: string
    client: string
    /** Session id from X-Caller-Session: the session asking, if it said so. */
    caller?: string
}

export interface OpenSessionResult {
    session: ApiSession
    workspace: ApiWorkspace
    createdWorkspace: boolean
    /** A sidebar folder was created for the new workspace. */
    createdFolder: boolean
    terminalStarted: boolean
    promptSent: boolean
    note?: string
}

export interface SendInputInput {
    text?: string
    submit?: boolean
    keys?: string[]
    /** Send text even though the screen shows a question. */
    force?: boolean
    /** Who is typing; recorded when this is the first touch of a session. */
    client?: string
    /** X-Caller-Session of the request, if it said who it was. */
    caller?: string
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
    /** The session asking. Falls back to `caller` (X-Caller-Session). */
    sessionId?: string
    client: string
    caller?: string
}

/** An inbox request as the API returns it: the stored record plus where it leads. */
export interface ApiInboxRequest extends Omit<InboxRequest, 'at' | 'createdAt' | 'readAt'> {
    sessionName: string
    workspaceName: string
    read: boolean
    /** ISO times. `at` moves forward when the same unread request is sent again. */
    at: string
    createdAt: string
    readAt: string | null
}

export interface ApiChecklistItem {
    id: string
    /** Position in the checklist, from 1 — what checklist_check accepts as item. */
    n: number
    text: string
    done: boolean
    doneAt: string | null
}

/** A checklist as the API returns it: progress counted, the project and maker named, times in ISO. */
export interface ApiChecklist {
    id: string
    title: string
    workspaceId: string | null
    workspaceName: string | null
    due: string | null
    /** The deadline has passed (local date of this Mac) and items are still unchecked. */
    overdue: boolean
    done: number
    total: number
    /** Every item is checked (an empty checklist is not). */
    complete: boolean
    items: ApiChecklistItem[]
    client: string
    createdBy: string | null
    createdByName: string | null
    createdAt: string
    updatedAt: string
}

export interface CreateChecklistInput {
    title?: unknown
    due?: unknown
    /** Workspace id, name or absolute path. */
    project?: unknown
    items?: unknown
    client: string
    caller?: string
}

/** Today's local calendar date, YYYY-MM-DD — what a checklist's `due` is compared with. */
export function localDateKey(date = new Date()): string {
    const pad = (n: number): string => String(n).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export interface ControlApiDeps {
    /** shell aliases, so a template command like `cld` counts as an agent (open-in-Chat flag) */
    resolveAlias?: (name: string) => string | undefined
    // electron-store has no usable generic type in this codebase (see index.ts)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    store: any
    terminals: TerminalManager
    mirror: TerminalMirror
    broadcast: (channel: string, payload: unknown) => void
    hookStatus: (terminalId: string) => AgentStatusUpdate | null
    /** Persistent "related sessions" — which session opened or first worked in which. */
    relations: SessionRelations
    /** Folders of sessions in the sidebar's All sessions view. */
    sessionFolders: SessionFolders
    /** Requests sessions send for the user's hands (sign in, review, answer). */
    inbox: InboxStore
    /** Header checklists — not tied to any session. */
    checklists: ChecklistStore
    /** Shared desktop/API conversation connection policy. */
    conversations?: () => AgentConversations
    /** A session is gone for good (closed or deleted): drop what was kept for it elsewhere. */
    onSessionForgotten?: (sessionId: string) => void
    /**
     * Watch for the conversation a Codex start in this terminal writes (index.ts startCodexCapture).
     * `codex fork <id>` is not a start the terminal's own detection takes, so a fork asks for it.
     */
    watchCodexStart?: (sessionId: string, baseCommand: string) => void
    /** The Chat's fork (ConversationService.fork) — `fork_session` checks the reply and builds the command there. */
    forkConversation?: (sessionId: string, request: ChatForkRequest, aiClient: string) => Promise<ChatForkResult>
    /**
     * Words the API typed and submitted into a session — not the person's (ApiInputLog, fb-1128 efa3932b). Called once
     * the typing went through (a refusal — a question on screen, an exited shell — leaves no entry to take a later
     * message), with `at` taken before the typing: the agent records the prompt while it is typed.
     * typeForChat (Chat, phone, inbox Reply) never calls it.
     */
    noteApiInput?: (sessionId: string, text: string, origin: { caller?: string; client?: string }, at: number) => void
    /**
     * A remote session (decision 0018) whose connection is not up: why nothing may be typed now, or
     * null. Text typed then would reach the launcher on this Mac, not the host.
     */
    remoteInputRefusal?: (sessionId: string) => string | null
    /** Settings › Remote hosts (decision 0021) — `GET /v1/hosts`, and `host` on open. Absent: an empty list. */
    remoteHosts?: () => RemoteHost[]
    /**
     * Adding, editing and deleting Settings › Remote hosts entries (decision 0021, 2026-12-05) — the same store
     * Settings uses, so it validates and tells every window. Absent: 503.
     */
    remoteHostStore?: {
        add(input: RemoteHostInput, now?: number, addedBy?: 'api'): RemoteHostResult
        update(id: string, input: RemoteHostInput): RemoteHostResult
        remove(id: string): boolean
    }
    /** One Check of a host (ssh, BatchMode) — `POST /v1/hosts/:host/check`. Absent: 503. */
    checkRemoteHost?: (destination: string) => Promise<RemoteHostCheckResult>
    /** The account a new remote session on an entry starts with (decision 0021) — never throws. */
    remoteClaudeAccount?: (choice: RemoteHostClaudeAccount | undefined) => Promise<RemoteClaudeAccount | undefined>
    /** The Loop tab's projects and sessions (LoopManager) — `GET /v1/loops`. Absent: 503. */
    loops?: () => LoopState
    /** The app's own usage reading (UsageTracker) — `GET /v1/usage`. Absent: 503. */
    usage?: () => UsageSnapshot
    /** The Chat's conversation read (ConversationService.getConversation) — `GET /v1/sessions/:id/turns`. Absent: 503. */
    conversationSnapshot?: (sessionId: string, limit: number) => Promise<ConversationSnapshot>
    /** Plugins in main (PluginManager) — `GET /v1/plugins` · `GET /v1/plugins/:id/log`. Absent: 503. */
    plugins?: () => ControlApiPlugins | null
}

export interface ForkSessionInput {
    scope?: unknown
    message?: string
    quote?: boolean
    /** the reply's place among all the turns; absent: the latest reply */
    turnIndex?: number
    client: string
    caller?: string
}

export interface ForkSessionResult {
    session: ApiSession
    scope: 'whole' | 'excerpt'
    messageSent: boolean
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

export class ControlApiService {
    /** When each session last received a lone Escape from the API. */
    private readonly lastEscapeAt = new Map<string, number>()
    /**
     * One typing at a time per terminal. Each send writes its text, waits, then presses Enter — two sends at
     * once wrote text, text, Enter, Enter and the shell ran them as one line (qa-1203 fff10c9f). The next send
     * starts after the previous one is submitted (or failed), and reads the screen it left.
     */
    private readonly typingLanes = new Map<string, Promise<void>>()

    private inTypingLane<T>(terminalId: string, work: () => Promise<T>): Promise<T> {
        const previous = this.typingLanes.get(terminalId) ?? Promise.resolve()
        const run = previous.then(work)
        const tail = run.then(() => undefined, () => undefined)
        this.typingLanes.set(terminalId, tail)
        void tail.then(() => {
            if (this.typingLanes.get(terminalId) === tail) this.typingLanes.delete(terminalId)
        })
        return run
    }

    /**
     * Orchestrators and who opened what. Memory only on purpose: after a
     * restart the agents that made these calls are gone, and a red row
     * restored from disk would point at nothing.
     */
    private readonly masters = new Map<string, Omit<OrchestratorInfo, 'openedCount'>>()
    private readonly openedBy = new Map<string, string>()
    private sweepTimer: NodeJS.Timeout | null = null

    async listAgentConversations(sessionId: string): Promise<AgentConversationList> {
        return this.conversationAction((service) => service.list(sessionId))
    }

    async connectAgentConversation(sessionId: string, input: AgentConversationConnectInput, client?: string, caller?: string): Promise<AgentConversationConnectResult> {
        return this.conversationAction((service) => service.connect(sessionId, input, { beforeWrite: () => { this.connect(sessionId, client) } }))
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
        // The orchestrator's shell exited: whatever drove it is gone.
        deps.terminals.events.on('exited', (id: string) => this.dropOrchestrator(id))
    }

    // ------------------------------------------------------------------
    // Reads
    // ------------------------------------------------------------------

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
            .filter(({ session }) => input.scope === 'all' || session.aiControl)
            .filter(({ session }) => matchesSessionLabels(session, { role: input.role, tag: input.tag }))
            .filter(({ workspace, session }) =>
                !needle ||
                session.name.toLowerCase().includes(needle) ||
                workspace.name.toLowerCase().includes(needle) ||
                (session.cwd ?? '').toLowerCase().includes(needle)
            )
            .map(({ workspace, session }) => this.describe(workspace, session))
    }

    /** Looking a session up does not mark it; only working in it does. */
    getSession(sessionId: string): ApiSession {
        const { workspace, session } = this.requireSession(sessionId)
        return this.describe(workspace, session)
    }

    async readOutput(
        sessionId: string,
        options: { lines?: number; mode?: 'screen' | 'tail'; client?: string; caller?: string } = {}
    ): Promise<ApiOutput> {
        const { workspace, session } = this.connect(sessionId, options.client)
        await this.deps.mirror.flush(sessionId)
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

    /**
     * The last turns of the session's conversation, read the way the phone's Chat reads them
     * (ConversationService.getConversation) — the person's own transcript, as the Chat shows it.
     * Like reading the screen it marks the session as AI-touched but records no relation (decision 0006).
     */
    async readTurns(sessionId: string, options: { limit?: number; client?: string; caller?: string } = {}): Promise<ApiTurns> {
        const read = this.deps.conversationSnapshot
        if (!read) throw new ControlApiError(503, 'unavailable', 'Conversation reading is unavailable.')
        const requested = options.limit === undefined ? TURNS_DEFAULT_LIMIT : options.limit
        if (!Number.isInteger(requested) || requested < 1) throw new ControlApiError(400, 'bad_request', 'limit must be a whole number of at least 1.')
        const { workspace, session } = this.connect(sessionId, options.client)
        const limit = Math.min(requested, TURNS_MAX_LIMIT)
        const snapshot = await read(sessionId, limit)
        if (snapshot.agent === null || snapshot.unavailable === 'no-conversation') {
            throw new ControlApiError(404, 'no_conversation', 'This session has no agent conversation to read (not a Claude/Codex/agy/opencode session, or none linked yet).')
        }
        if (snapshot.unavailable === 'not-found') {
            throw new ControlApiError(404, 'conversation_not_found', 'The agent has not written its conversation file yet — it appears with the first message.')
        }
        if (snapshot.unavailable === 'read-failed') {
            throw new ControlApiError(500, 'read_failed', 'The conversation file could not be read.')
        }
        return {
            session: this.describe(workspace, session),
            agent: snapshot.agent,
            conversationId: session.cliSessionId ?? '',
            total: snapshot.totalTurns,
            truncated: snapshot.truncated,
            working: snapshot.working,
            turns: snapshot.turns
        }
    }

    /** The Loop tab's projects, for an attach cron's `loopProjectId`. Read only. */
    listLoops(): { projects: ApiLoop[] } {
        if (!this.deps.loops) throw new ControlApiError(503, 'unavailable', 'Loops are unavailable.')
        const state = this.deps.loops()
        return {
            projects: state.projects.map((project) => {
                const loop = state.sessions.find((s) => s.loopProjectId === project.id)
                return {
                    id: project.id,
                    name: project.name,
                    cwd: project.path,
                    running: !!loop && this.deps.terminals.hasTerminal(loop.terminalId),
                    status: loop?.status ?? null,
                    loopCount: loop?.loopCount ?? 0,
                    lastLoopAt: loop?.lastLoopAt ? new Date(loop.lastLoopAt).toISOString() : null
                }
            })
        }
    }

    /** The app's own Claude/Codex usage windows (UsageTracker). Never runs agent-swap. */
    getUsage(): ApiUsage {
        if (!this.deps.usage) throw new ControlApiError(503, 'unavailable', 'Usage is unavailable.')
        // the phone's conversion, so both views read the same numbers
        const app = appUsageForPhone(this.deps.usage())
        const claude = app.claude ? { ...app.claude, updatedAt: iso(app.claude.updatedAt) } : null
        const codex = app.codex ? { ...app.codex, updatedAt: iso(app.codex.updatedAt) } : null
        const newest = Math.max(app.claude?.updatedAt ?? 0, app.codex?.updatedAt ?? 0)
        return { claude, codex, updatedAt: newest > 0 ? iso(newest) : null }
    }

    /** Installed plugins and their state (`GET /v1/plugins`). Read only; raw log lines stay on `/log`. */
    async listPlugins(): Promise<ApiPluginsList> {
        const manager = this.deps.plugins?.()
        if (!manager) throw new ControlApiError(503, 'unavailable', 'Plugins are unavailable.')
        const overview = await manager.overview()
        return {
            enabled: overview.enabled,
            plugins: overview.plugins.map(({ log, ...rest }) => ({ ...rest, logCount: log.length }))
        }
    }

    /** One plugin's log (`GET /v1/plugins/:id/log`): server stderr/stdout and `[panel]` errors, masked with maskSecrets. */
    async getPluginLog(id: string, options: { lines?: number } = {}): Promise<ApiPluginLog> {
        const manager = this.deps.plugins?.()
        if (!manager) throw new ControlApiError(503, 'unavailable', 'Plugins are unavailable.')
        if (options.lines !== undefined && (!Number.isInteger(options.lines) || options.lines < 1)) {
            throw new ControlApiError(400, 'bad_request', 'lines must be a whole number of at least 1.')
        }
        const status = await manager.statusById(id)
        if (!status) throw new ControlApiError(404, 'plugin_not_found', `No plugin "${id}".`)
        // mask before slicing so a multi-line private key block stays masked even when the slice cuts inside it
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

    /** A plugin's panel feedback (`GET /v1/plugins/:id/feedback`), newest first; `open` keeps the ones not done yet. */
    async listPluginFeedback(id: string, options: { open?: boolean } = {}): Promise<ApiPluginFeedbackList> {
        const manager = this.pluginManager()
        const status = await manager.statusById(id)
        const list = status ? await manager.feedbackList(id) : null
        if (!status || !list) throw new ControlApiError(404, 'plugin_not_found', `No plugin "${id}".`)
        const items = list.items.filter((item) => !options.open || item.status !== 'done').map((item) => this.describeFeedback(manager, item))
        return { id: status.id, name: status.name, enabled: list.enabled, total: items.length, items }
    }

    /** An agent took a piece of feedback: open or working → working, signed with the asking session's name. */
    async markPluginFeedbackWorking(id: string, feedbackId: string, client: string, caller?: string): Promise<ApiPluginFeedback> {
        return this.changePluginFeedback(id, (manager) => manager.markFeedbackWorking(id, feedbackId, this.feedbackSigner(client, caller)))
    }

    /** An agent finished a piece of feedback, saying what it changed (`note`). */
    async markPluginFeedbackDone(id: string, feedbackId: string, note: unknown, client: string, caller?: string): Promise<ApiPluginFeedback> {
        return this.changePluginFeedback(id, (manager) => manager.markFeedbackDone(id, feedbackId, this.feedbackSigner(client, caller), note))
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

    /** The asking session's name (X-Caller-Session), else the client's name. */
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

    // ------------------------------------------------------------------
    // Session lifecycle
    // ------------------------------------------------------------------

    async openSession(input: OpenSessionInput): Promise<OpenSessionResult> {
        // Checked before anything is made, so a refused call leaves nothing behind.
        const role = input.role === undefined ? undefined : this.checkRole(input.role)
        if (input.tags !== undefined && !Array.isArray(input.tags)) {
            throw new ControlApiError(400, 'bad_request', 'tags must be an array of strings.')
        }
        const command = this.resolveCommand(input.template, input.command)
        let remote: RemoteTarget | undefined
        if (input.host !== undefined) {
            // Settings › Remote hosts (decision 0021): an entry (id, name or target) gives its destination and
            // folder; one that is off opens nothing. A value in no entry is a raw ssh destination, as in v1.43.0.
            let host: unknown = input.host
            let hostId: string | undefined
            let cwd: unknown = input.remoteCwd
            let accountChoice: RemoteHostClaudeAccount | undefined
            if (typeof input.host === 'string') {
                const resolved = resolveNewSessionHost(this.deps.remoteHosts?.() ?? [], { host: input.host })
                if (!resolved.ok) {
                    // `unknown_host` here means an entry that is on but whose target no longer reads as an ssh
                    // destination (a hand-edited config.json): saying "turned off" would send the caller to the wrong fix
                    if (resolved.error === 'unknown_host') throw new ControlApiError(400, 'bad_remote', `${input.host} is in Settings › Remote hosts, but its target is not an ssh destination. Edit the host there.`)
                    throw new ControlApiError(409, 'host_disabled', `${input.host} is turned off in Settings › Remote hosts. Turn it on there to open sessions on it.`)
                }
                host = resolved.host
                hostId = resolved.hostId
                accountChoice = resolved.claudeAccount
                if (cwd === undefined && resolved.defaultCwd) cwd = resolved.defaultCwd
            }
            const target = normalizeRemoteTarget({ host, hostId, cwd, command })
            if (!target) throw new ControlApiError(400, 'bad_remote', 'host must be a host from Settings › Remote hosts (id or name) or an ssh destination (letters, digits, . _ - @, not starting with -), and remoteCwd one line.')
            // an unlisted destination has no entry, so no account; an entry's choice is resolved now, once
            if (accountChoice && this.deps.remoteClaudeAccount) {
                const account = await this.deps.remoteClaudeAccount(accountChoice)
                if (account) target.claudeAccount = account
            }
            remote = target
        } else if (input.remoteCwd !== undefined) {
            throw new ControlApiError(400, 'bad_remote', 'remoteCwd needs host.')
        }
        const { workspace, created } = this.resolveWorkspace(input.workspaceId, input.path)
        const notes: string[] = []
        // an account never stops a session: when «Follow aswap» could not choose one, the caller hears why
        if (remote?.claudeAccount?.note) notes.push(`Started without a Claude account: ${REMOTE_CLAUDE_ACCOUNT_NOTE_TEXT[remote.claudeAccount.note]}.`)

        let newFolder: WorkspaceFolder | undefined
        if (created) {
            workspace.aiRegistration = {
                client: input.client,
                since: Date.now(),
                ...(input.ephemeral ? { ephemeral: true } : {})
            }
            const placement = this.resolveFolder(input.folder)
            if (placement) {
                workspace.folderId = placement.folder.id
                if (placement.created) newFolder = placement.folder
            }
        } else if (input.folder !== undefined || input.ephemeral) {
            // Moving or re-flagging a workspace the user may have arranged is not
            // the API's call; it only places what it registers itself.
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
        const session: TerminalSession = {
            id: uuidv4(),
            name: (input.name?.trim() || template?.name || 'AI Terminal').slice(0, MAX_NAME_LENGTH),
            cwd: workspace.path,
            type: 'regular',
            // A remote session's command runs on the host: the terminal types only the ssh launcher (0018).
            ...(remote ? { remote } : command ? { initialCommand: command } : {}),
            // Remembered so the sidebar row can show the template's logo (report 8062e68c).
            ...(template ? { templateId: template.id } : {}),
            ...(!remote && template && templateOpensInChat(template, this.deps.resolveAlias) ? { openInChat: true } : {}),
            aiControl: { client: input.client, since: Date.now() },
            ...(sessionFolder ? { sessionFolderId: sessionFolder.id } : {}),
            ...(input.hidden ? { hidden: true } : {})
        }
        applySessionLabels(session, { role, tags: input.tags })
        if (madeSessionFolder) this.deps.broadcast(SESSION_FOLDERS_CHANNEL, this.deps.sessionFolders.list())
        const caller = input.caller && this.hasSession(input.caller) ? input.caller : undefined

        // Mirror first so the very first bytes the shell prints are captured.
        this.deps.mirror.attach(session.id)

        const workspaces = this.workspaces()
        if (created) {
            workspaces.push({ ...workspace, sessions: [session] })
        } else {
            const target = workspaces.find((w) => w.id === workspace.id)!
            target.sessions = [...(target.sessions ?? []), session]
        }
        // Folder before workspace: the renderer files the workspace under its folder on arrival.
        if (newFolder) this.deps.store.set('folders', [...this.folders(), newFolder])
        this.deps.store.set('workspaces', workspaces)

        this.emit({
            type: 'opened',
            workspaceId: workspace.id,
            sessionId: session.id,
            session,
            ...(created ? { workspace: { ...workspace, sessions: [session] } } : {}),
            ...(newFolder ? { folder: newFolder } : {}),
            focus: input.focus === true
        })
        if (caller) {
            this.recordOpened(caller, session.id, input.client)
            this.deps.relations.recordOpened(caller, session.id)
        }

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
        const addNote = (note: string): void => {
            result.note = result.note ? `${result.note} ${note}` : note
        }

        if (!terminalStarted) {
            addNote('The session was added but CLI Manager did not start its terminal yet. Is the main window open?')
            return result
        }

        if (input.prompt?.trim()) {
            const ready = await this.waitForStartup(session.id, command !== undefined, remote !== undefined)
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
                const submitted = await this.typeAndSubmit(session.id, { text: input.prompt, submit: true })
                if (submitted) this.deps.noteApiInput?.(session.id, input.prompt, { caller: input.caller, client: input.client }, typedAt)
                result.promptSent = submitted
                if (!submitted) {
                    addNote(
                        'The prompt was typed but is still in the input box after pressing Enter three times. ' +
                        'Read the screen and press enter with send_input keys.'
                    )
                }
            }
            result.session = this.getSession(session.id)
        }

        return result
    }

    /**
     * Chat «Fork into a new session» (ConversationService.fork): the person's action, not an AI's —
     * the new session gets no AI mark and the parent does not become an orchestrator. It goes into the
     * parent's workspace (and session folder), under the parent in Related («Opened»), and opens behind
     * the current screen (no focus). The first message is typed the way `openSession` types its prompt,
     * with the Chat's stricter question test, once the agent is up.
     */
    async openFork(input: ForkOpenInput): Promise<ForkOpenResult> {
        const { workspace, session: parent } = this.requireSession(input.parentId)
        const session: TerminalSession = {
            id: uuidv4(),
            name: input.name.slice(0, MAX_NAME_LENGTH),
            cwd: parent.cwd || workspace.path,
            type: 'regular',
            initialCommand: input.command,
            // a reply thread does the work itself (fb-1204 a71d6af7, decision 0015): set once here, so a role the person picks later stays
            role: 'work',
            ...(input.aiClient ? { aiControl: { client: input.aiClient, since: Date.now() } } : {}),
            // the agent is known before its conversation is: a restart of the new session resumes what
            // ClaudeSessionSync / the Codex watch find, on the person's own start command
            cliToolName: input.agent,
            cliCommand: input.cliCommand,
            ...(parent.sessionFolderId ? { sessionFolderId: parent.sessionFolderId } : {}),
            // a fork runs the parent's agent on the parent's start command, so it wears the same logo
            ...(parent.templateId ? { templateId: parent.templateId } : {})
        }
        this.deps.mirror.attach(session.id)
        const workspaces = this.workspaces()
        const target = workspaces.find((w) => w.id === workspace.id)!
        target.sessions = [...(target.sessions ?? []), session]
        this.deps.store.set('workspaces', workspaces)
        this.emit({ type: 'opened', workspaceId: workspace.id, sessionId: session.id, session, focus: false })
        this.deps.relations.recordOpened(input.parentId, session.id, Date.now(), input.anchor)
        input.onOpened?.(session.id)

        const result: ForkOpenResult = { sessionId: session.id, name: session.name, messageSent: false }
        if (!(await this.waitForPty(session.id, PTY_START_TIMEOUT_MS))) {
            result.note = 'The session was added, but its terminal did not start.'
            return result
        }
        if (input.watchCodex) this.deps.watchCodexStart?.(session.id, input.cliCommand)
        if (!input.prompt.trim()) return result
        if (!(await this.waitForStartup(session.id, true))) {
            result.note = 'The agent did not finish starting within a minute, so the first message was not sent. Send it in the new session.'
            return result
        }
        if (this.deps.mirror.asksQuestion(session.id)) {
            result.note = 'The new session is asking a question, so the first message was not sent. Answer it there, then send the message.'
            return result
        }
        try {
            const typedAt = Date.now()
            result.messageSent = await this.typeAndSubmit(session.id, { text: input.prompt, submit: true }, input.allowed, (id) => this.deps.mirror.asksQuestion(id))
            // an AI's fork_session: its first message is the AI's; the Chat's own fork is the person's
            if (input.aiClient && result.messageSent) this.deps.noteApiInput?.(session.id, input.prompt, { client: input.aiClient }, typedAt)
            if (!result.messageSent) result.note = 'The first message is in the new session\'s input box but was not submitted. Press Enter there.'
        } catch (error) {
            if (error instanceof ControlApiError && error.code === 'revoked') throw error
            result.note = `The first message was not sent: ${error instanceof Error ? error.message : String(error)}`
        }
        return result
    }

    /**
     * `fork_session`: the same fork as the Chat's Fork button, asked by an AI — for when the user says to split
     * the conversation. Reading the session marks it as any read does; the new session is marked AI-driven.
     */
    async forkSession(sessionId: string, input: ForkSessionInput): Promise<ForkSessionResult> {
        const scope = input.scope ?? 'whole'
        if (scope !== 'whole' && scope !== 'excerpt') throw new ControlApiError(400, 'bad_request', 'scope must be "whole" or "excerpt".')
        if (input.turnIndex !== undefined && (!Number.isInteger(input.turnIndex) || input.turnIndex < 0)) {
            throw new ControlApiError(400, 'bad_request', 'turnIndex must be a whole number (0 = the first turn).')
        }
        if (input.message !== undefined && input.message.length > MAX_TEXT_LENGTH) {
            throw new ControlApiError(413, 'too_large', `message is limited to ${MAX_TEXT_LENGTH} characters.`)
        }
        this.connect(sessionId, input.client)
        if (!this.deps.forkConversation) throw new ControlApiError(503, 'unavailable', 'Forking is unavailable.')
        const result = await this.deps.forkConversation(
            sessionId,
            { scope, message: input.message ?? '', quote: input.quote === true, ...(input.turnIndex !== undefined ? { turnIndex: input.turnIndex } : {}) },
            input.client || 'api'
        )
        if (result.status === 'rejected') throw new ControlApiError(FORK_REFUSALS[result.reason] ?? 500, result.reason, result.message)
        return { session: this.getSession(result.sessionId), scope, messageSent: result.messageSent, ...(result.note ? { note: result.note } : {}) }
    }

    /**
     * `submitted: false` (only then): the text is still in the agent's input box after Enter and two more — a long
     * paste Claude Code folded into `[Pasted text #n …]` included (019248e1). It is there: do not send it again.
     */
    async sendInput(sessionId: string, input: SendInputInput): Promise<ApiSession & { submitted?: false }> {
        this.connect(sessionId, input.client)
        const typedAt = Date.now()
        const submitted = await this.typeAndSubmit(sessionId, input)
        // text typed and submitted by an AI: the Chat tells it from the person's (fb-1128 efa3932b) — only once typed
        if (isApiMessage(input, submitted) && input.text) this.deps.noteApiInput?.(sessionId, input.text, { caller: input.caller, client: input.client }, typedAt)
        const { workspace, session } = this.requireSession(sessionId)
        return { ...this.describe(workspace, session), ...(submitted ? {} : { submitted: false as const }) }
    }

    /**
     * The Chat view's send (ConversationService): the API's own typing path —
     * bracketed paste for several lines, Enter retried while the prompt stays in
     * the box, text refused (409 awaiting_input) while a question is on screen —
     * but the person is typing, not an AI, so the session gets no AI mark.
     */
    /**
     * `allowed`: the Chat sender may still type (a phone device can be disconnected while this waits
     * — flush, Escape settle, the submit delay). Asked before the text and before every Enter;
     * false throws `revoked` and nothing more goes (F02).
     */
    async typeForChat(sessionId: string, text: string, allowed?: () => boolean): Promise<boolean> {
        // the person sees the screen: the stricter question test, as ConversationService's own check
        return this.typeAndSubmit(sessionId, { text, submit: true }, allowed, (id) => this.deps.mirror.asksQuestion(id))
    }

    /**
     * Autocron's attach (CronService): one line into a promoted /loop terminal. A loop terminal is
     * not a workspace session, so there is no session lookup and no AI mark, but the typing is the
     * API's own — the Escape settle, a submit delay for the length, Enter pressed again while the
     * prompt stays in the input box (T19). Nothing is typed while the box already holds text a
     * person left there (the Chat's input_busy rule): the draft and the prompt would go out as one.
     * Only typed text counts — the dim next-prompt suggestion does not. The question/menu guard is
     * the caller's (index.ts loopRefusal). `agent`: the loop's cliToolName — Codex has no box, its
     * input is the `›` line (a table's rules read as Claude's box made every Codex loop busy, fb-1117).
     */
    async typeIntoLoop(terminalId: string, text: string, agent?: string): Promise<LoopTypeResult> {
        return this.inTypingLane(terminalId, () => this.typeIntoLoopNow(terminalId, text, agent))
    }

    private async typeIntoLoopNow(terminalId: string, text: string, agent?: string): Promise<LoopTypeResult> {
        const running = (): boolean => this.deps.terminals.hasTerminal(terminalId) && !this.deps.mirror.hasExited(terminalId)
        if (!running()) return 'gone'
        await this.deps.mirror.flush(terminalId)
        const box = agent === 'codex' ? this.deps.mirror.codexInput(terminalId) : this.promptBox(terminalId, agent)
        if (box?.typed.trim()) return 'busy'
        const line = text.replace(/[\r\n]+/g, ' ')
        await this.settleAfterEscape(terminalId)
        const typedAt = Date.now()
        this.write(terminalId, line)
        await sleep(submitDelay(line.length))
        if (!running()) return 'gone'
        this.write(terminalId, '\r')
        if (!(await this.confirmSubmitted(terminalId, line, undefined, 0, agent))) return 'stuck'
        // Autocron's prompt, not the person's: «From Autocron» in that terminal's Chat (review r2 #7)
        this.deps.noteApiInput?.(terminalId, line, { client: 'autocron' }, typedAt)
        return 'submitted'
    }

    /**
     * Returns false only when the text is provably still sitting unsubmitted in the input box.
     * `asks`: what counts as a question that refuses text — the API's showsAwaitingInput unless the Chat says.
     */
    private typeAndSubmit(
        sessionId: string,
        input: SendInputInput,
        allowed?: () => boolean,
        asks: (id: string) => boolean = (id) => this.deps.mirror.showsAwaitingInput(id)
    ): Promise<boolean> {
        // a request that can never be typed fails at once, not after the sends queued ahead of it (review #266)
        this.requireSession(sessionId)
        if (input.text === undefined && (input.keys ?? []).length === 0) {
            return Promise.reject(new ControlApiError(400, 'bad_request', 'Provide text, keys, or both.'))
        }
        if (input.text !== undefined && input.text.length > MAX_TEXT_LENGTH) {
            return Promise.reject(new ControlApiError(413, 'too_large', `text is limited to ${MAX_TEXT_LENGTH} characters.`))
        }
        return this.inTypingLane(sessionId, () => this.typeAndSubmitNow(sessionId, input, allowed, asks))
    }

    private async typeAndSubmitNow(
        sessionId: string,
        input: SendInputInput,
        allowed: (() => boolean) | undefined,
        asks: (id: string) => boolean
    ): Promise<boolean> {
        const stillAllowed = (): void => {
            if (allowed && !allowed()) throw new ControlApiError(401, 'revoked', 'This device was disconnected from the Mac.')
        }
        this.requireSession(sessionId)
        const keys = (input.keys ?? []).map((key) => resolveKey(key))

        if (input.text === undefined && keys.length === 0) {
            throw new ControlApiError(400, 'bad_request', 'Provide text, keys, or both.')
        }
        if (input.text !== undefined && input.text.length > MAX_TEXT_LENGTH) {
            throw new ControlApiError(413, 'too_large', `text is limited to ${MAX_TEXT_LENGTH} characters.`)
        }

        if (!(await this.waitForPty(sessionId, PTY_START_TIMEOUT_MS))) {
            throw new ControlApiError(409, 'not_started', 'The terminal for this session is not running.')
        }
        if (this.deps.mirror.hasExited(sessionId)) {
            throw new ControlApiError(409, 'exited', 'The shell in this session has exited. Close it and open a new one.')
        }
        // keys too: an Esc or Enter while it reconnects would go to the launcher, not the host
        const remoteRefusal = this.deps.remoteInputRefusal?.(sessionId)
        if (remoteRefusal) throw new ControlApiError(409, 'remote_disconnected', remoteRefusal)

        if (input.text !== undefined && !input.force) {
            await this.deps.mirror.flush(sessionId)
            if (asks(sessionId)) {
                throw new ControlApiError(
                    409,
                    'awaiting_input',
                    'The screen shows a question or menu, where Enter would pick the highlighted option. ' +
                        'Read the screen and answer with keys, or pass force: true to type text anyway.'
                )
            }
        }

        let submitted = true
        if (input.text !== undefined) {
            const submit = input.submit !== false
            const text = submit ? input.text.replace(/[\r\n]+$/, '') : input.text
            // the paste placeholders the box holds before this text: one more after Enter is this text, unsent
            const placeholdersBefore = text.length > 0 && submit ? await this.pastePlaceholders(sessionId) : 0
            if (text.length > 0) {
                await this.settleAfterEscape(sessionId)
                stillAllowed()
                this.write(sessionId, this.encodeText(sessionId, text))
            }
            if (submit) {
                await sleep(submitDelay(text.length))
                stillAllowed()
                this.write(sessionId, '\r')
                if (text.length > 0) submitted = await this.confirmSubmitted(sessionId, text, stillAllowed, placeholdersBefore)
            }
        }

        for (const key of keys) {
            await sleep(KEY_GAP_MS)
            // Escape followed by any key would read as Alt+key, not two presses.
            // Escape twice stays fast: Claude Code reads a double Escape as its own gesture.
            if (key !== ESCAPE) await this.settleAfterEscape(sessionId)
            this.write(sessionId, key)
        }

        return submitted
    }

    private write(sessionId: string, data: string): void {
        // asked again before every write, not only at the start: a send waits between its text, its Enter and
        // its keys, and a connection dropped in between would take the rest to this Mac's launcher (review)
        const remoteRefusal = this.deps.remoteInputRefusal?.(sessionId)
        if (remoteRefusal) throw new ControlApiError(409, 'remote_disconnected', remoteRefusal)
        this.deps.terminals.writeInput(sessionId, data)
        if (data === ESCAPE) this.lastEscapeAt.set(sessionId, Date.now())
    }

    private async settleAfterEscape(sessionId: string): Promise<void> {
        const since = Date.now() - (this.lastEscapeAt.get(sessionId) ?? 0)
        if (since < ESCAPE_SETTLE_MS) await sleep(ESCAPE_SETTLE_MS - since)
    }

    /**
     * The program's input box: OpenCode's `┃` composer for an OpenCode session, else Claude Code's
     * rule-line box. Without it an OpenCode send was never checked for submission (code review). By the
     * session's agent, not by what the screen shows: a Claude or Codex answer that quotes OpenCode's
     * composer rows would read as one (Codex review).
     */
    private promptBox(sessionId: string, agent = this.findSession(sessionId)?.session.cliToolName): ReturnType<TerminalMirror['inputBox']> {
        return agent === 'opencode' ? this.deps.mirror.opencodeInput(sessionId) : this.deps.mirror.inputBox(sessionId)
    }

    /** How many `[Pasted text #n …]` placeholders the agent's input box shows now (0 without a box). */
    private async pastePlaceholders(sessionId: string): Promise<number> {
        await this.deps.mirror.flush(sessionId)
        return countPastePlaceholders(this.promptBox(sessionId)?.typed ?? '')
    }

    /**
     * After Enter, the prompt should leave the input box. Only checked when the
     * program draws one; anything else (a shell) is taken as submitted. Still in
     * the box: its first words, or — a long or multi-line text Claude Code folds
     * into `[Pasted text #n +L lines]` — one placeholder more than before it was
     * typed. (019248e1: the placeholder was taken as submitted, so an Enter lost
     * there left a long Chat message in the box while the Chat called it sent.)
     */
    private async confirmSubmitted(sessionId: string, text: string, beforeEnter: () => void = () => undefined, placeholdersBefore = 0, agent?: string): Promise<boolean> {
        const head = text.replace(/\s+/g, ' ').trim().slice(0, SUBMIT_HEAD_CHARS)
        if (!head) return true
        const stillInBox = async (): Promise<boolean> => {
            await this.deps.mirror.flush(sessionId)
            // a loop terminal is no saved session: its agent comes from the caller (Codex review)
            const box = this.promptBox(sessionId, agent ?? this.findSession(sessionId)?.session.cliToolName)
            return box !== null && (box.typed.includes(head) || countPastePlaceholders(box.typed) > placeholdersBefore)
        }

        // «gone» is believed on two reads in a row: a read can land between the clear and the rows of the
        // program's redraw (seen under load with a mock that redraws the whole screen), where no box — or an
        // empty one — is drawn for a moment though the text is still there (019248e1)
        const goneTwice = async (): Promise<boolean> => {
            if (await stillInBox()) return false
            await sleep(SUBMIT_CONFIRM_POLL_MS)
            return !(await stillInBox())
        }
        for (let attempt = 0; attempt <= SUBMIT_RETRIES; attempt++) {
            const deadline = Date.now() + SUBMIT_CONFIRM_MS
            while (Date.now() < deadline) {
                if (await goneTwice()) return true
                await sleep(SUBMIT_CONFIRM_POLL_MS)
            }
            if (attempt === SUBMIT_RETRIES) break
            console.warn(`[control-api] prompt still in the input box of ${sessionId}; pressing Enter again`)
            beforeEnter()
            this.write(sessionId, '\r')
        }
        return goneTwice()
    }

    /**
     * Waits until the session settles: no output for `quietMs`, no
     * "esc to interrupt" on screen, and no hook saying a turn is running.
     * Returns the screen either way, flagged `timedOut` when it never settled.
     */
    async waitForIdle(sessionId: string, input: WaitInput = {}): Promise<ApiWaitResult> {
        this.connect(sessionId, input.client)
        const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 120_000, 0), MAX_WAIT_MS)
        const quietMs = Math.max(input.quietMs ?? DEFAULT_QUIET_MS, 200)
        const started = Date.now()
        let sleptMs = 0
        const elapsed = (): number => Date.now() - started - sleptMs

        let timedOut = false
        for (;;) {
            await this.deps.mirror.flush(sessionId)
            const state = this.stateOf(sessionId, quietMs)
            // At least one quiet window after the call starts, so a wait issued
            // right after send_input cannot return before the agent reacted.
            const settled = (state === 'idle' && elapsed() >= quietMs) || state === 'exited'
            if (settled) break
            if (input.signal?.aborted) break
            if (elapsed() >= timeoutMs) {
                timedOut = true
                break
            }
            const before = Date.now()
            await sleep(WAIT_POLL_MS)
            const gap = Date.now() - before - WAIT_POLL_MS
            if (gap >= SLEEP_GAP_MS) sleptMs += gap
            // The user may close the session, or take it back, while we wait.
            // Stopping here is what makes `release` interrupt the AI.
            if (!this.requireSession(sessionId).session.aiControl) {
                throw new ControlApiError(
                    409,
                    'disconnected',
                    'The user disconnected this session while you were waiting. Stop working in it unless the user asks you to continue.'
                )
            }
        }

        const output = await this.readOutput(sessionId, { lines: input.lines, mode: 'screen', client: input.client, caller: input.caller })
        return { ...output, timedOut, waitedMs: Date.now() - started, sleptMs }
    }

    focusSession(sessionId: string, client?: string, caller?: string, terminal?: { command?: string }): ApiSession {
        const { workspace, session } = this.connect(sessionId, client)
        // shown on purpose: a background session joins the lists before the window moves to it
        this.revealSession(sessionId)
        this.emit({ type: 'focus', workspaceId: workspace.id, sessionId, ...(terminal ? { terminal } : {}) })
        return this.describe(workspace, session)
    }

    /**
     * Clears TerminalSession.hidden: the session joins the sidebar, ⌘[ ] and the phone list. False when
     * it was not hidden (or is gone) — nothing is written then.
     */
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

    /** Sessions carrying TerminalSession.hidden (Autocron's background runs). */
    hiddenSessionIds(): string[] {
        return this.workspaces().flatMap((w) => (w.sessions ?? []).filter((s) => s.hidden).map((s) => s.id))
    }

    /**
     * Renames a session in the sidebar. A label change, not work inside the
     * terminal, so it does not mark the session as AI-driven.
     */
    renameSession(sessionId: string, name: string): ApiSession {
        const trimmed = name.trim().slice(0, MAX_NAME_LENGTH)
        if (!trimmed) throw new ControlApiError(400, 'bad_request', 'name must not be empty.')

        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (!session) continue
            session.name = trimmed
            this.deps.store.set('workspaces', workspaces)
            this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            return this.describe(workspace, session)
        }
        throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
    }

    /**
     * Writes a session's memo pad: page 1 is `memo`, the rest `memoPages` (gone when there are none), as
     * the Mac's own pad stores it. A note, not work in the terminal: no AI mark, no relation. The window
     * hears it with `memoWritten`, so an open pad shows the new pages without a click. False for no such session.
     */
    setSessionMemo(sessionId: string, pages: string[]): boolean {
        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (!session) continue
            session.memo = pages[0] ?? ''
            if (pages.length > 1) session.memoPages = pages.slice(1)
            else delete session.memoPages
            this.deps.store.set('workspaces', workspaces)
            this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session }, memoWritten: true })
            return true
        }
        return false
    }

    /**
     * Pin to Top / Unpin, as the sidebar's menu stores it (`isPinned`, gone when unpinned). Sets rather than
     * toggles, and tells the window (`updated`) so the sidebar moves the row without a click — the phone's
     * row ⋯ (decision 0009 amendment 2026-12-03). A label change: no AI mark, no relation. False for no such session.
     */
    setSessionPinned(sessionId: string, pinned: boolean): boolean {
        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (!session) continue
            if (pinned) session.isPinned = true
            else delete session.isPinned
            this.deps.store.set('workspaces', workspaces)
            this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            return true
        }
        return false
    }

    /**
     * Sets a session's role and/or tags (decision 0015). Omitted keys stay, `role: null` clears,
     * `tags` replaces the list. A label change like a rename: no AI mark, no relation.
     */
    setSessionLabels(sessionId: string, change: { role?: unknown; tags?: unknown }): ApiSession {
        const role = change.role === undefined ? undefined : this.checkRole(change.role)
        if (change.tags !== undefined && !Array.isArray(change.tags)) {
            throw new ControlApiError(400, 'bad_request', 'tags must be an array of strings.')
        }
        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (!session) continue
            if (applySessionLabels(session, { role, tags: change.tags })) {
                this.deps.store.set('workspaces', workspaces)
                this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            }
            return this.describe(workspace, session)
        }
        throw new ControlApiError(404, 'not_found', `No session with id ${sessionId}. It may have been closed.`)
    }

    /** A role from a client, or `400 bad_role` — storing nothing would hide the typo. */
    checkRole(value: unknown): SessionWorkRole | null {
        const role = parseSessionWorkRole(value)
        if (role === 'invalid') {
            throw new ControlApiError(400, 'bad_role', `role must be one of ${SESSION_WORK_ROLES.join(', ')}, or null to clear it.`)
        }
        return role
    }

    /** Hands the session to the user: it keeps running and loses its AI mark. */
    releaseSession(sessionId: string): void {
        this.requireSession(sessionId)
        this.clearAiControl(sessionId)
    }

    /** Works on any session, including ones the user opened. */
    closeSession(sessionId: string, handTo?: string): { handedOver: number } {
        const { workspace } = this.requireSession(sessionId)
        // Check the heir before anything is killed: a refused call must leave the session running.
        if (handTo !== undefined) {
            if (handTo === sessionId) throw new ControlApiError(400, 'bad_request', 'handTo must be a different session.')
            this.requireSession(handTo)
        }
        const handedOver = handTo !== undefined ? this.deps.relations.inherit(sessionId, handTo) : 0
        this.deps.terminals.killTerminal(sessionId)
        this.deps.mirror.detach(sessionId)
        this.deps.onSessionForgotten?.(sessionId)
        this.lastEscapeAt.delete(sessionId)
        this.forgetOrchestration(sessionId)
        this.deps.relations.forget(sessionId)

        const workspaces = this.workspaces()
        const target = workspaces.find((w) => w.id === workspace.id)
        if (target) target.sessions = target.sessions.filter((s) => s.id !== sessionId)
        this.deps.store.set('workspaces', workspaces)

        this.emit({ type: 'closed', workspaceId: workspace.id, sessionId })
        this.removeIfSpentEphemeral(workspace.id)
        return { handedOver }
    }

    // ------------------------------------------------------------------
    // Session folders and relations
    // ------------------------------------------------------------------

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

    /** The same name twice gives back the folder that exists, so an agent repeating the call adds none. */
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

    /** Removes the folder only; its sessions stay open and go back to "No folder". */
    deleteSessionFolder(ref: string): { removed: true; releasedSessions: number } {
        const folder = this.requireSessionFolder(ref)
        const members = this.deps.sessionFolders.sessionIdsIn(folder.id)
        this.deps.sessionFolders.remove(folder.id)
        this.broadcastFolders()
        for (const id of members) this.emitUpdated(id)
        return { removed: true, releasedSessions: members.length }
    }

    /** `null` takes the session out of its folder. A label change, so no AI mark and no relation. */
    moveSessionToFolder(sessionId: string, ref: string | null): ApiSession {
        const { workspace, session } = this.requireSession(sessionId)
        const folder = ref === null ? null : this.requireSessionFolder(ref)
        this.deps.sessionFolders.moveSession(sessionId, folder ? folder.id : null)
        this.emitUpdated(sessionId)
        return this.describe(workspace, this.requireSession(sessionId).session)
    }

    /** Pairs shown in the session's Related dialog; the ones the user removed are left out. */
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

    /**
     * `parentId` takes `childId` under it (decision 0020) — the way an agent says it now leads a session
     * that already existed, since typing into one no longer does. Stored as a hand-added pair, so it beats
     * the session's opener in the tree like a drag does. No AI mark: an edit, not a touch.
     * 200 `added: false` for a pair already shown (either direction); 409 for a loop or a pair the person removed.
     */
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

    /**
     * Takes apart a pair the API made, either direction; no marker is left, unlike the person's removal.
     * `removed: false` when there was none. A pair the person dragged in (`409 added_by_user`) or a reply
     * thread (`409 reply_thread`) is theirs to take apart — the rule of decision 0007, applied in 0020.
     */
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

    /**
     * Unregisters a workspace the API registered. The folder on disk is never
     * touched — this only takes it off the sidebar. Refused for anything the
     * user added, and while sessions or worktrees still hang off it.
     */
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

    // ------------------------------------------------------------------
    // Inbox — a session asks for the user's hands
    // ------------------------------------------------------------------

    /**
     * Puts a request in the app's inbox. The session is the one named in the
     * body, else the caller's own (X-Caller-Session) — a request has to lead
     * somewhere, so one without an open session is refused. Sending does not
     * mark the session as AI-driven: the sender is the session itself.
     */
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

    // ------------------------------------------------------------------
    // Remote hosts (decision 0021) — read, Check, and (2026-12-05) add · edit · delete. The API edits and
    // deletes only the entries it added; the person's own entries answer 403 `added_by_user`.
    // ------------------------------------------------------------------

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
        const entry = this.apiOwnedHost(ref)
        const result = store.update(entry.id, remoteHostInputFrom(body))
        if (!result.ok) throw remoteHostError(result.error)
        return { host: toApiRemoteHost(result.host) }
    }

    /** Sessions already open on it keep running (decision 0021) — this only takes it off the list. */
    removeRemoteHost(ref: string): { removed: boolean; host: ApiRemoteHost } {
        const store = this.hostStore()
        const entry = this.apiOwnedHost(ref)
        return { removed: store.remove(entry.id), host: toApiRemoteHost(entry) }
    }

    private hostStore(): NonNullable<ControlApiDeps['remoteHostStore']> {
        if (!this.deps.remoteHostStore) throw new ControlApiError(503, 'unavailable', 'Editing hosts is not available in this build.')
        return this.deps.remoteHostStore
    }

    private apiOwnedHost(ref: string): RemoteHost {
        const entry = findRemoteHost(this.deps.remoteHosts?.() ?? [], ref)
        if (!entry) throw new ControlApiError(404, 'unknown_host', `No host "${ref}" in Settings › Remote hosts.`)
        if (entry.addedBy !== 'api') {
            throw new ControlApiError(403, 'added_by_user', `"${entry.name}" was added in Settings — only the user edits or deletes it there.`)
        }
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

    listInbox(options: { unreadOnly?: boolean } = {}): { unreadCount: number; requests: ApiInboxRequest[] } {
        return {
            unreadCount: this.deps.inbox.unreadCount(),
            requests: this.deps.inbox.list(options).map((r) => this.describeInbox(r))
        }
    }

    /** The sender resolved it itself (the login finished, the question was answered elsewhere). */
    readInbox(requestId: string): ApiInboxRequest {
        const request = this.deps.inbox.markRead(requestId)
        if (!request) throw new ControlApiError(404, 'not_found', `No inbox request with id ${requestId}.`)
        return this.describeInbox(request)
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

    // ------------------------------------------------------------------
    // Checklists — header lists that belong to no session
    // ------------------------------------------------------------------

    /**
     * Open checklists by default, in the header's order (nearest deadline first).
     * Reading or editing a checklist never marks a session as AI-driven: it is not a terminal.
     */
    listChecklists(options: { status?: ChecklistStatus; project?: string } = {}): { checklists: ApiChecklist[] } {
        const workspaceId = options.project ? this.requireProject(options.project).id : undefined
        const names = this.nameIndex()
        return {
            checklists: this.deps.checklists
                .list({ status: options.status ?? 'open', workspaceId })
                .map((c) => this.describeChecklist(c, names))
        }
    }

    getChecklist(ref: string): ApiChecklist {
        return this.describeChecklist(this.requireChecklist(ref))
    }

    /**
     * Makes a checklist, items included. An open checklist with the same title is reused
     * (created: false) — the items it lacks are added — so a repeated call does not stack copies.
     */
    createChecklist(input: CreateChecklistInput): { checklist: ApiChecklist; created: boolean } {
        const check = checkChecklistInput(input, { requireTitle: true })
        if (!check.ok) throw new ControlApiError(400, 'bad_request', check.message)
        const items = input.items === undefined ? { ok: true as const, texts: [] } : checkItemTexts(input.items)
        if (!items.ok) throw new ControlApiError(400, 'bad_request', items.message)
        const workspaceId = this.projectOf(input.project)
        const result = this.deps.checklists.create({
            title: check.title!,
            ...(check.due ? { due: check.due } : {}),
            ...(workspaceId ? { workspaceId } : {}),
            items: items.texts,
            client: input.client,
            ...(input.caller && this.hasSession(input.caller) ? { createdBy: input.caller } : {})
        })
        if (!result) throw this.tooMany()
        return { checklist: this.describeChecklist(result.checklist), created: result.created }
    }

    /** Title, due (null clears) and project (null clears). */
    updateChecklist(ref: string, input: { title?: unknown; due?: unknown; project?: unknown }): ApiChecklist {
        const check = checkChecklistInput(input, { requireTitle: false })
        if (!check.ok) throw new ControlApiError(400, 'bad_request', check.message)
        const { ok: _ok, ...patch } = check
        const project = input.project === undefined ? undefined : input.project === null || input.project === '' ? null : this.projectOf(input.project)
        if (Object.keys(patch).length === 0 && project === undefined) {
            throw new ControlApiError(400, 'bad_request', 'Send at least one of title, due, project.')
        }
        const target = this.requireChecklist(ref)
        const updated = this.deps.checklists.update(target.id, { ...patch, ...(project !== undefined ? { workspaceId: project } : {}) })
        return this.describeChecklist(updated ?? target)
    }

    removeChecklist(ref: string): void {
        this.deps.checklists.remove(this.requireChecklist(ref).id)
    }

    /** Adds items at the end; text the checklist already has is skipped. */
    addChecklistItems(ref: string, itemsInput: unknown): { checklist: ApiChecklist; added: number } {
        const items = checkItemTexts(itemsInput)
        if (!items.ok) throw new ControlApiError(400, 'bad_request', items.message)
        if (items.texts.length === 0) throw new ControlApiError(400, 'bad_request', 'items is empty')
        const target = this.requireChecklist(ref)
        const result = this.deps.checklists.addItems(target.id, items.texts)
        if (!result) throw this.tooMany()
        return { checklist: this.describeChecklist(result.checklist), added: result.added }
    }

    /** Checks or unchecks an item (done), or renames it (text). item is its number from 1, or its id. */
    updateChecklistItem(ref: string, itemRef: unknown, input: { text?: unknown; done?: unknown }): ApiChecklist {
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
        if (Object.keys(patch).length === 0) throw new ControlApiError(400, 'bad_request', 'Send text or done.')
        return this.describeChecklist(this.deps.checklists.updateItem(target.id, itemId, patch) ?? target)
    }

    removeChecklistItem(ref: string, itemRef: unknown): ApiChecklist {
        const target = this.requireChecklist(ref)
        const itemId = this.requireItem(target, itemRef)
        return this.describeChecklist(this.deps.checklists.removeItem(target.id, itemId) ?? target)
    }

    private requireChecklist(ref: string): Checklist {
        const found = this.deps.checklists.resolve(ref)
        if (found === 'ambiguous') {
            throw new ControlApiError(409, 'ambiguous_checklist', `More than one checklist is titled "${ref}". Use its id (checklist_list).`)
        }
        if (!found) throw new ControlApiError(404, 'checklist_not_found', `No checklist "${ref}".`)
        return found
    }

    /** An item by its number from 1 (a number or a numeric string), else by id. */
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

    /** A project given as workspace id, name (case ignored) or absolute path; undefined when none was given. */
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

    /** Workspace and session names by id, for naming a checklist's project and maker. */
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
        const complete = isComplete(checklist)
        const workspaceName = checklist.workspaceId ? names.workspaces.get(checklist.workspaceId) ?? null : null
        return {
            id: checklist.id,
            title: checklist.title,
            workspaceId: workspaceName !== null ? checklist.workspaceId! : null,
            workspaceName,
            due: checklist.due ?? null,
            overdue: !complete && checklist.due !== undefined && checklist.due < localDateKey(),
            done,
            total: checklist.items.length,
            complete,
            items: checklist.items.map((item, index) => ({
                id: item.id,
                n: index + 1,
                text: item.text,
                done: item.doneAt !== undefined,
                doneAt: item.doneAt !== undefined ? new Date(item.doneAt).toISOString() : null
            })),
            client: checklist.client,
            createdBy: checklist.createdBy ?? null,
            createdByName: checklist.createdBy ? names.sessions.get(checklist.createdBy) ?? null : null,
            createdAt: new Date(checklist.createdAt).toISOString(),
            updatedAt: new Date(checklist.updatedAt).toISOString()
        }
    }

    // ------------------------------------------------------------------
    // Hooks for the rest of the app
    // ------------------------------------------------------------------

    /** `release`, and the unused `control-api-release-session` IPC. Returns false when the session was not under AI control. */
    clearAiControl(sessionId: string): boolean {
        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions?.find((s) => s.id === sessionId)
            if (!session?.aiControl) continue
            delete session.aiControl
            this.deps.store.set('workspaces', workspaces)
            // The mirror stays: the API can still read this session later, and a
            // mirror attached then would have missed everything printed until then.
            this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            return true
        }
        return false
    }

    /** The user deleted a session or workspace; drop what we held for it. */
    forgetSession(sessionId: string): void {
        this.deps.mirror.detach(sessionId)
        this.deps.onSessionForgotten?.(sessionId)
        this.lastEscapeAt.delete(sessionId)
        this.forgetOrchestration(sessionId)
        this.deps.relations.forget(sessionId)
    }

    /**
     * State and last line of each session, for the Related sessions dialog.
     * Read only: unlike the API's reads it does not mark anything as AI-driven.
     * Unknown ids are skipped.
     */
    async peekSessions(sessionIds: string[]): Promise<SessionPeek[]> {
        const peeks: SessionPeek[] = []
        for (const sessionId of sessionIds) {
            if (!this.hasSession(sessionId)) continue
            await this.deps.mirror.flush(sessionId)
            const hook = this.deps.hookStatus(sessionId)
            const summary = this.deps.mirror.summary(sessionId)
            peeks.push({
                sessionId,
                state: this.stateOf(sessionId, DEFAULT_QUIET_MS),
                awaitingInput: this.deps.mirror.showsAwaitingInput(sessionId) || hook?.awaitingInput === true,
                lastLine: summary.text,
                lastLineIsRecap: summary.isRecap,
                lastOutputAt: this.deps.mirror.lastOutputAt(sessionId)
            })
        }
        return peeks
    }

    // ------------------------------------------------------------------
    // Orchestrators — only the API's deprecated `orchestrator` field and `openedBy` read these now;
    // the sidebar and the phone stopped drawing a crown (decision 0020). Remove with the field.
    // ------------------------------------------------------------------

    /** Every API call carrying X-Caller-Session. Unknown ids are ignored. */
    noteCaller(callerId: string): void {
        const master = this.masters.get(callerId)
        if (master) master.lastSeen = Date.now()
    }

    /** The API was switched off: nothing can be orchestrating through it any more. */
    clearOrchestrators(): void {
        if (this.masters.size === 0 && this.openedBy.size === 0) return
        this.masters.clear()
        this.openedBy.clear()
        this.stopSweep()
    }

    private recordOpened(callerId: string, openedId: string, client: string): void {
        if (callerId === openedId) return
        const now = Date.now()
        const master = this.masters.get(callerId)
        if (master) master.lastSeen = now
        else this.masters.set(callerId, { since: now, lastSeen: now, client })
        this.openedBy.set(openedId, callerId)
        this.startSweep()
    }

    private dropOrchestrator(sessionId: string): void {
        if (!this.masters.delete(sessionId)) return
        if (this.masters.size === 0) this.stopSweep()
    }

    /** A session went away, as an orchestrator, as one it opened, or both. */
    private forgetOrchestration(sessionId: string): void {
        const wasMaster = this.masters.delete(sessionId)
        const wasOpened = this.openedBy.delete(sessionId)
        if (!wasMaster && !wasOpened) return
        if (this.masters.size === 0) this.stopSweep()
    }

    private openedCount(masterId: string): number {
        let count = 0
        for (const owner of this.openedBy.values()) if (owner === masterId) count++
        return count
    }

    private startSweep(): void {
        if (this.sweepTimer) return
        this.sweepTimer = setInterval(() => this.sweepIdleOrchestrators(), ORCHESTRATOR_SWEEP_MS)
        this.sweepTimer.unref?.()
    }

    private stopSweep(): void {
        if (this.sweepTimer) clearInterval(this.sweepTimer)
        this.sweepTimer = null
    }

    private sweepIdleOrchestrators(): void {
        const cutoff = Date.now() - ORCHESTRATOR_IDLE_MS
        for (const [id, info] of this.masters) {
            if (info.lastSeen < cutoff) this.masters.delete(id)
        }
        if (this.masters.size === 0) this.stopSweep()
    }

    /**
     * A session was removed from this workspace (by the user or the API). An
     * ephemeral workspace goes with its last session. Returns true when it did.
     */
    removeIfSpentEphemeral(workspaceId: string): boolean {
        const workspace = this.workspaces().find((w) => w.id === workspaceId)
        if (!workspace?.aiRegistration?.ephemeral || workspace.sessions.length > 0) return false
        if (this.workspaces().some((w) => w.parentWorkspaceId === workspaceId)) return false
        this.removeWorkspace(workspaceId)
        return true
    }

    /**
     * Startup sweep: an ephemeral workspace left without sessions (the app quit
     * between the last close and the cleanup) would otherwise stay forever.
     */
    pruneSpentEphemeral(): void {
        for (const workspace of this.workspaces()) this.removeIfSpentEphemeral(workspace.id)
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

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

    /** Tells the windows the session changed (a replace, so a dropped field disappears). */
    private emitUpdated(sessionId: string): void {
        const found = this.findSession(sessionId)
        if (found) this.emit({ type: 'updated', workspaceId: found.workspace.id, sessionId, session: { ...found.session } })
    }

    private folders(): WorkspaceFolder[] {
        return (this.deps.store.get('folders') as WorkspaceFolder[] | undefined) ?? []
    }

    private removeWorkspace(workspaceId: string): void {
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
            aiSessionCount: (w.sessions ?? []).filter((s) => s.aiControl).length,
            folder: folder ? { id: folder.id, name: folder.name } : null,
            registeredBy: w.aiRegistration ? 'ai' : 'user',
            registeredByClient: w.aiRegistration?.client ?? '',
            ephemeral: w.aiRegistration?.ephemeral === true
        }
    }

    /**
     * Where a newly registered workspace goes. An id or a name (case-insensitive)
     * of an existing folder wins; any other name creates that folder. '' is the
     * top level, and omitted falls back to the folder named in Settings.
     * The new folder is returned unsaved — the caller stores it with the workspace.
     */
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

    /**
     * Marks a session as AI-driven the first time the API works in it, so the
     * user sees which of their terminals something else may type into. A
     * session that already carries the mark keeps its original client and time.
     * Reaching a session is not a relation (decision 0020): no read, wait, focus,
     * input or conversation link relates the caller to it — before 0020 the first
     * input did (`connected`), so a chief that only typed into a lead became its
     * parent. Relations come from opening, forking, handing over, the person's hand
     * and the relation API (`addRelation` / `removeRelation`).
     */
    private connect(sessionId: string, client: string | undefined): { workspace: Workspace; session: TerminalSession } {
        const workspaces = this.workspaces()
        for (const workspace of workspaces) {
            const session = workspace.sessions.find((s) => s.id === sessionId)
            if (!session) continue
            if (!session.aiControl) {
                session.aiControl = { client: client || 'api', since: Date.now() }
                this.deps.store.set('workspaces', workspaces)
                this.emit({ type: 'updated', workspaceId: workspace.id, sessionId, session: { ...session } })
            }
            // Covers a session whose terminal has not started yet.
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

    private stateOf(sessionId: string, quietMs: number): SessionState {
        // A shell that exits on its own stays registered in TerminalManager, so
        // the exit event is the only reliable signal.
        if (this.deps.mirror.hasExited(sessionId)) return 'exited'
        if (!this.deps.terminals.hasTerminal(sessionId)) return 'starting'
        const hook = this.deps.hookStatus(sessionId)
        const recentOutput = Date.now() - this.deps.mirror.lastOutputAt(sessionId) < quietMs
        if (recentOutput || this.deps.mirror.showsBusy(sessionId) || (hook?.source === 'hook' && hook.status === 'running')) {
            return 'busy'
        }
        return 'idle'
    }

    private describe(workspace: Workspace, session: TerminalSession): ApiSession {
        const hook = this.deps.hookStatus(session.id)
        return {
            id: session.id,
            name: session.name,
            workspaceId: workspace.id,
            workspaceName: workspace.name,
            cwd: session.cwd,
            command: session.remote ? session.remote.command ?? null : session.initialCommand ?? null,
            state: this.stateOf(session.id, DEFAULT_QUIET_MS),
            awaitingInput: this.deps.mirror.showsAwaitingInput(session.id) || hook?.awaitingInput === true,
            aiControlled: session.aiControl !== undefined,
            controlledBy: session.aiControl?.client ?? '',
            connectedAt: session.aiControl ? new Date(session.aiControl.since).toISOString() : '',
            screenPartial: this.deps.mirror.isPartial(session.id),
            memo: session.memo ?? '',
            orchestrator: this.describeOrchestrator(session.id),
            openedBy: this.openedBy.get(session.id) ?? null,
            sessionFolder: this.sessionFolderOf(session),
            remote: session.remote
                ? { host: session.remote.host, cwd: session.remote.cwd ?? null, hostId: session.remote.hostId ?? null, claudeAccount: toApiClaudeAccount(session.remote.claudeAccount) }
                : null,
            memoPages: [session.memo ?? '', ...(session.memoPages ?? [])],
            role: session.role ?? null,
            tags: session.tags ?? []
        }
    }

    private sessionFolderOf(session: TerminalSession): ApiSession['sessionFolder'] {
        if (!session.sessionFolderId) return null
        const folder = this.deps.sessionFolders.list().find((f) => f.id === session.sessionFolderId)
        return folder ? { id: folder.id, name: folder.name } : null
    }

    private describeOrchestrator(sessionId: string): ApiSession['orchestrator'] {
        const info = this.masters.get(sessionId)
        if (!info) return null
        return {
            since: new Date(info.since).toISOString(),
            lastSeen: new Date(info.lastSeen).toISOString(),
            client: info.client,
            openedCount: this.openedCount(sessionId)
        }
    }

    private encodeText(sessionId: string, text: string): string {
        if (!/[\r\n]/.test(text)) return text
        // Multi-line text: a program that asked for bracketed paste receives it
        // as one paste (Claude Code keeps it as a single prompt). Anything else
        // gets carriage returns, which is what pressing Enter per line sends.
        if (this.deps.mirror.bracketedPaste(sessionId)) {
            return `\x1b[200~${text.replace(/\r\n?/g, '\n')}\x1b[201~`
        }
        return text.replace(/\r?\n/g, '\r')
    }

    private waitForPty(sessionId: string, timeoutMs: number): Promise<boolean> {
        if (this.deps.terminals.hasTerminal(sessionId)) return Promise.resolve(true)
        return new Promise((resolve) => {
            const onCreated = (id: string): void => {
                if (id !== sessionId) return
                cleanup()
                resolve(true)
            }
            const timer = setTimeout(() => {
                cleanup()
                resolve(this.deps.terminals.hasTerminal(sessionId))
            }, timeoutMs)
            const cleanup = (): void => {
                clearTimeout(timer)
                this.deps.terminals.events.off('created', onCreated)
            }
            this.deps.terminals.events.on('created', onCreated)
        })
    }

    /**
     * Lets the start command launch and draw before anything is typed into it.
     * With a command, "started" means the shell has a child process; the quiet
     * window is then measured from that moment, never from before it.
     */
    private async waitForStartup(sessionId: string, expectCommand: boolean, remote = false): Promise<boolean> {
        await sleep(STARTUP_MIN_MS)
        const started = Date.now()
        let programSeenAt = 0
        while (Date.now() - started < STARTUP_TIMEOUT_MS) {
            if (remote) {
                // A remote session (decision 0018): the local child is ssh from the first moment, and the host
                // can be silent for seconds (connecting, its login profile, tmux, the agent starting) — the quiet
                // rule would type into that silence, where an early Enter answers whatever comes up first. Wait
                // for what the agent draws instead: its input box, or a question (which the caller then reports).
                // Not before the host's script reported the connection: a box in the restored scrollback is old.
                if (this.deps.remoteInputRefusal?.(sessionId)) {
                    await sleep(WAIT_POLL_MS)
                    continue
                }
                await this.deps.mirror.flush(sessionId)
                if (this.deps.mirror.showsAwaitingInput(sessionId)) return true
                const composer = this.deps.mirror.inputBox(sessionId) ?? this.deps.mirror.codexInput(sessionId) ?? this.deps.mirror.opencodeInput(sessionId)
                if (composer && Date.now() - this.deps.mirror.lastOutputAt(sessionId) >= STARTUP_QUIET_MS && !this.deps.mirror.showsBusy(sessionId)) return true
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
            await this.deps.mirror.flush(sessionId)
            const quietSince = Math.max(this.deps.mirror.lastOutputAt(sessionId), programSeenAt)
            if (Date.now() - quietSince >= STARTUP_QUIET_MS && !this.deps.mirror.showsBusy(sessionId)) return true
            await sleep(WAIT_POLL_MS)
        }
        return false
    }

    private emit(event: ControlApiSessionEvent): void {
        this.deps.broadcast(CONTROL_API_SESSION_CHANNEL, event)
    }
}

function clampLines(lines?: number): number {
    if (!lines || !Number.isFinite(lines)) return DEFAULT_OUTPUT_LINES
    return Math.min(Math.max(Math.floor(lines), 1), MAX_OUTPUT_LINES)
}

/** Claude Code's stand-in for a pasted block in its input box: `[Pasted text #1 +20 lines]`. */
const PASTE_PLACEHOLDER = /\[Pasted text #\d+[^\]]*\]/g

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

/** A Settings › Remote hosts entry as the API shows it (decision 0021). `destination` is what ssh is given. */
export interface ApiRemoteHost {
    id: string
    name: string
    target: string
    destination: string | null
    defaultCwd: string | null
    enabled: boolean
    /** Which Claude account new sessions there use — the choice only; tokens stay on the host. */
    claudeAccount: { mode: 'none' } | { mode: 'aswap' } | { mode: 'fixed'; name: string }
    /** `api`: the Control API added it and may edit or delete it; `user`: added in Settings, the person's. */
    addedBy: 'api' | 'user'
}

/** The fields a host body may set — anything else is ignored; `checkRemoteHostInput` judges the values. */
function remoteHostInputFrom(body: unknown): RemoteHostInput {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ControlApiError(400, 'bad_request', 'Send a JSON object: { name, target, defaultCwd?, enabled?, claudeAccount? }.')
    }
    const raw = body as Record<string, unknown>
    const input: RemoteHostInput = {}
    for (const key of ['name', 'target', 'defaultCwd', 'enabled', 'claudeAccount'] as const) {
        if (key in raw) input[key] = raw[key]
    }
    return input
}

function remoteHostError(error: RemoteHostInputError | 'not_found'): ControlApiError {
    if (error === 'not_found') return new ControlApiError(404, 'unknown_host', 'That host is no longer in the list.')
    const status = error === 'name_taken' || error === 'too_many' ? 409 : 400
    return new ControlApiError(status, error, REMOTE_HOST_ERROR_TEXT[error])
}

function toApiRemoteHost(host: RemoteHost): ApiRemoteHost {
    return {
        id: host.id,
        name: host.name,
        target: host.target,
        destination: remoteHostDestination(host.target),
        defaultCwd: host.defaultCwd ?? null,
        enabled: host.enabled,
        claudeAccount: host.claudeAccount ?? { mode: 'none' },
        addedBy: host.addedBy === 'api' ? 'api' : 'user'
    }
}

/** The account a remote session started with: its name and how it was chosen, or why it has none. */
export interface ApiRemoteClaudeAccount {
    via: 'aswap' | 'fixed'
    name: string | null
    note: string | null
}

function toApiClaudeAccount(account: RemoteClaudeAccount | undefined): ApiRemoteClaudeAccount | null {
    return account ? { via: account.via, name: account.name ?? null, note: account.note ?? null } : null
}
